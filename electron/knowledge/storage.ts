import { existsSync, mkdirSync } from 'node:fs'
import { join, toNamespacedPath } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync, SupportedValueType } from 'node:sqlite'
import type { KnowledgeSource } from '../../src/shared/contracts/knowledge'
import { knowledgeSourceGroup } from '../../src/shared/knowledge/source-group'

// 锁定的 Node 22 类型早于 Electron 当前运行时的 SQLite 自定义函数接口。
declare module 'node:sqlite' {
  interface DatabaseSyncOptions {
    readOnly?: boolean
    open?: boolean
  }
  interface DatabaseSync {
    function(
      name: string,
      options: { deterministic: boolean },
      callback: (value: SupportedValueType) => SupportedValueType,
    ): void
  }
}

export const knowledgeDatabaseFiles = [
  'knowledge.sqlite',
  'knowledge-materials.sqlite',
  'knowledge-history.sqlite',
] as const
const identityKey = 'source-storage-v1'
const partitions = [
  { schema: 'main', table: 'current_sources', group: 'current' },
  { schema: 'materials', table: 'material_sources', group: 'materials' },
  { schema: 'history', table: 'archived_sources', group: 'history' },
] as const
const sourceColumns =
  'id TEXT PRIMARY KEY,store_id TEXT NOT NULL,binding_id TEXT,body TEXT NOT NULL'
export const legacySourceSchema = `
  CREATE TABLE IF NOT EXISTS sources(${sourceColumns},FOREIGN KEY(binding_id) REFERENCES bindings(id)) STRICT;
  CREATE INDEX IF NOT EXISTS source_binding ON sources(binding_id);
  CREATE TABLE IF NOT EXISTS source_versions(id TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(id,revision)) STRICT;`

export function knowledgeStorageIdentity(db: DatabaseSync): string | null {
  const row = db.prepare('SELECT value FROM main.metadata WHERE key=?').get(identityKey) as
    | { value: string }
    | undefined
  return row ? String(row.value) : null
}

function attach(db: DatabaseSync, directory: string) {
  for (const [index, schema] of ['materials', 'history'].entries())
    db.prepare(`ATTACH DATABASE ? AS ${schema}`).run(
      toNamespacedPath(join(directory, knowledgeDatabaseFiles[index + 1]!)),
    )
}

function views(db: DatabaseSync, writable: boolean) {
  db.exec(
    `CREATE TEMP VIEW sources AS ${partitions
      .map(
        ({ schema, table }) =>
          `SELECT id,store_id,binding_id,body,source_order AS rowid FROM ${schema}.${table}`,
      )
      .join(' UNION ALL ')};`,
  )
  if (!writable) return
  db.function('knowledge_source_group', { deterministic: true }, (body) =>
    knowledgeSourceGroup(JSON.parse(String(body)) as KnowledgeSource),
  )
  // 使用唯一物理表名，TEMP 触发器可访问三个已附加数据库；顺序沿用迁移前的 rowid。
  const inserts = partitions
    .map(
      ({ table, group }) => `
    INSERT OR REPLACE INTO ${table}(id,store_id,binding_id,body,source_order)
      SELECT NEW.id,NEW.store_id,NEW.binding_id,NEW.body,
        COALESCE((SELECT rowid FROM sources WHERE id=NEW.id),COALESCE((SELECT MAX(rowid) FROM sources),0)+1)
      WHERE knowledge_source_group(NEW.body)='${group}';
  `,
    )
    .join('\n')
  const removes = partitions
    .map(
      ({ table, group }) =>
        `DELETE FROM ${table} WHERE id=NEW.id AND knowledge_source_group(NEW.body)<>'${group}';`,
    )
    .join('\n')
  const route =
    `SELECT CASE WHEN NEW.binding_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM bindings WHERE id=NEW.binding_id)
    THEN RAISE(ABORT,'FOREIGN KEY constraint failed') END;` +
    inserts +
    removes
  db.exec(`
    CREATE TEMP TRIGGER sources_insert INSTEAD OF INSERT ON sources BEGIN ${route} END;
    CREATE TEMP TRIGGER sources_update INSTEAD OF UPDATE ON sources BEGIN ${route} END;
    CREATE TEMP TRIGGER sources_delete INSTEAD OF DELETE ON sources BEGIN
      ${partitions.map(({ table }) => `DELETE FROM ${table} WHERE id=OLD.id;`).join('\n')}
    END;
    CREATE TEMP TRIGGER binding_sources_delete BEFORE DELETE ON main.bindings
      WHEN EXISTS(SELECT 1 FROM sources WHERE binding_id=OLD.id)
      BEGIN SELECT RAISE(ABORT,'FOREIGN KEY constraint failed'); END;`)
}

/** 只读维护连接同样装配来源视图，便于恢复预览核对完整证据范围。 */
export function attachKnowledgeStorage(db: DatabaseSync, directory: string, writable = false) {
  const identity = knowledgeStorageIdentity(db)
  if (!identity) return
  for (const name of knowledgeDatabaseFiles.slice(1))
    if (!existsSync(join(directory, name)))
      throw Error(`知识库分库文件缺失：${name}，请从完整备份恢复`)
  attach(db, directory)
  for (const schema of ['materials', 'history']) {
    const stored = db.prepare(`SELECT identity FROM ${schema}.storage_identity`).get() as
      | { identity: string }
      | undefined
    if (stored?.identity !== identity) throw Error('知识库分库身份不一致，请从完整备份恢复')
  }
  if (writable)
    for (const schema of ['main', 'materials', 'history'])
      db.exec(`PRAGMA ${schema}.journal_mode=DELETE; PRAGMA ${schema}.synchronous=FULL;`)
  views(db, writable)
}

/** 单库升级和三个来源区的移动共用 SQLite 回滚日志事务，保证重启后的分库状态一致。 */
export function initializeKnowledgeStorage(db: DatabaseSync, directory: string) {
  if (knowledgeStorageIdentity(db)) {
    attachKnowledgeStorage(db, directory, true)
    return
  }
  if (
    db.prepare('SELECT 1 FROM sources LIMIT 1').get() ||
    db.prepare('SELECT 1 FROM bindings LIMIT 1').get()
  ) {
    const backupDirectory = join(directory, 'knowledge-migrations')
    mkdirSync(backupDirectory, { recursive: true })
    db.prepare('VACUUM INTO ?').run(
      toNamespacedPath(join(backupDirectory, `before-split-${randomUUID()}.sqlite`)),
    )
  }
  attach(db, directory)
  for (const schema of ['main', 'materials', 'history'])
    db.exec(`PRAGMA ${schema}.journal_mode=DELETE; PRAGMA ${schema}.synchronous=FULL;`)
  db.function('knowledge_source_group', { deterministic: true }, (body) =>
    knowledgeSourceGroup(JSON.parse(String(body)) as KnowledgeSource),
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const { schema, table, group } of partitions) {
      const foreignKey = schema === 'main' ? ',FOREIGN KEY(binding_id) REFERENCES bindings(id)' : ''
      db.exec(`CREATE TABLE ${schema}.${table}(${sourceColumns},source_order INTEGER NOT NULL UNIQUE${foreignKey}) STRICT;
        CREATE INDEX ${schema}.${table}_binding ON ${table}(binding_id);
        CREATE INDEX ${schema}.${table}_store ON ${table}(store_id);
        INSERT INTO ${schema}.${table} SELECT id,store_id,binding_id,body,rowid FROM main.sources WHERE knowledge_source_group(body)='${group}';`)
    }
    const identity = randomUUID()
    for (const schema of ['materials', 'history']) {
      db.exec(`CREATE TABLE ${schema}.storage_identity(identity TEXT NOT NULL) STRICT;`)
      db.prepare(`INSERT INTO ${schema}.storage_identity VALUES(?)`).run(identity)
    }
    db.exec(`CREATE TABLE history.source_versions(id TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(id,revision)) STRICT;
      INSERT INTO history.source_versions SELECT * FROM main.source_versions;
      DROP TABLE main.source_versions;
      DROP TABLE main.sources;`)
    db.prepare('INSERT INTO main.metadata(key,value) VALUES(?,?)').run(identityKey, identity)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  // 迁移完成后使用与正常重启相同的查询和写入入口。
  views(db, true)
}

/** 在一致事务内生成旧备份格式的逻辑快照，保持既有范围恢复和校验器可读。 */
export function createKnowledgeSnapshot(db: DatabaseSync, destination: string) {
  if (!knowledgeStorageIdentity(db)) {
    db.prepare('VACUUM INTO ?').run(toNamespacedPath(destination))
    return
  }
  db.prepare('ATTACH DATABASE ? AS snapshot').run(toNamespacedPath(destination))
  db.exec('BEGIN IMMEDIATE')
  try {
    const tables = db
      .prepare(
        "SELECT name,sql FROM main.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      )
      .all() as { name: string; sql: string }[]
    for (const row of tables) {
      const name = String(row.name)
      if (['current_sources', 'sources', 'source_versions'].includes(name)) continue
      const definition = String(row.sql).replace(
        /^CREATE TABLE\s+(?:"[^"]+"|[^\s(]+)/iu,
        `CREATE TABLE snapshot."${name}"`,
      )
      db.exec(definition)
      db.exec(`INSERT INTO snapshot."${name}" SELECT * FROM main."${name}"`)
    }
    db.exec(`CREATE TABLE snapshot.sources(${sourceColumns},FOREIGN KEY(binding_id) REFERENCES bindings(id)) STRICT;
      INSERT INTO snapshot.sources SELECT id,store_id,binding_id,body FROM temp.sources ORDER BY rowid;
      CREATE INDEX snapshot.source_binding ON sources(binding_id);
      CREATE TABLE snapshot.source_versions(id TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(id,revision)) STRICT;
      INSERT INTO snapshot.source_versions SELECT * FROM history.source_versions;`)
    // 部分旧客户端在分库后仍向主库写入来源版本。仅在快照中合并，相同主键内容冲突时中止备份。
    for (const name of ['sources', 'source_versions']) {
      if (tables.some((table) => table.name === name))
        db.exec(`INSERT INTO snapshot.${name} SELECT * FROM main.${name}
          EXCEPT SELECT * FROM snapshot.${name}`)
    }
    const indexes = db
      .prepare(
        "SELECT sql FROM main.sqlite_master WHERE type='index' AND sql IS NOT NULL AND tbl_name NOT IN ('current_sources','sources','source_versions')",
      )
      .all() as { sql: string }[]
    for (const row of indexes)
      db.exec(
        String(row.sql).replace(
          /^CREATE INDEX\s+(?:"([^"]+)"|([^\s]+))/iu,
          (_match, quoted: string | undefined, plain: string | undefined) =>
            `CREATE INDEX snapshot."${quoted ?? plain}"`,
        ),
      )
    db.prepare('DELETE FROM snapshot.metadata WHERE key=?').run(identityKey)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  } finally {
    db.exec('DETACH DATABASE snapshot')
  }
}
