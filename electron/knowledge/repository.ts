import { isRecoverableKnowledgeJob } from '../../src/shared/knowledge-progress'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  openSync,
  closeSync,
  fsyncSync,
  linkSync,
  unlinkSync,
} from 'node:fs'
import { basename, join, dirname, toNamespacedPath } from 'node:path'
import { z } from 'zod'
import {
  isShopPolicyEntry,
  knowledgeDraftSchema,
  knowledgeScopeSchema,
  knowledgeSourceInputSchema,
  knowledgeSettingsSchema,
  knowledgePageSchema,
  knowledgePublishSchema,
  canonicalProductInputSchema,
  productBindingInputSchema,
  knowledgeCommandSchema,
  knowledgeQuerySchema,
  knowledgeResolveSchema,
  type CanonicalProduct,
  type ProductBinding,
  type KnowledgeDraftInput,
  type KnowledgeVersion,
  type KnowledgeEntry,
  type KnowledgeSourceInput,
  type KnowledgeSourceRef,
  type KnowledgeSource,
  type KnowledgeAsset,
  type KnowledgePublishInput,
  type KnowledgeResolveInput,
  type KnowledgeCitation,
  type KnowledgeSettings,
  type KnowledgePageInput,
  type KnowledgePage,
  type KnowledgeMissPageInput,
  type KnowledgeJob,
  type KnowledgeMiss,
  type KnowledgeBackupManifest,
  type KnowledgeMigrationState,
  type KnowledgeCommand,
  type KnowledgeQuery,
  type KnowledgeProductCard,
} from '../../src/shared/contracts/knowledge'
import { KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL } from '../../src/shared/contracts/knowledge-product-profile'
import { eligibleKnowledge, resolveKnowledgeRows } from './resolver'
import { migrateLegacyKnowledge } from './migration'
import { createLegacyPorts } from './legacy'
import {
  assertKnowledgeWriterStopped,
  registerKnowledgeWriter,
  unregisterKnowledgeWriter,
} from './lifecycle'
import { knowledgeRequire } from './node-loader'
import { pruneToFamily } from './backup-scope'
import { pruneToStore } from './backup-store-scope'
import { questionConflictKey, repairAutomaticConflictKeys } from './conflict-keys'
import { assertNoInterruptedKnowledgeRestore } from './restore-intent'
import { clearKnowledgeCopy } from './clear'
import { isStorePurged, purgeStoreKnowledge } from './purge'
import { inspectKnowledgeBackup } from './backup'
import { collectorMaterialLabels } from './collector-materials'
import {
  initializeKnowledgeStorage,
  attachKnowledgeStorage,
  knowledgeStorageIdentity,
  legacySourceSchema,
  createKnowledgeSnapshot,
} from './storage'
import type { KnowledgeClearScope } from '../../src/shared/contracts/knowledge-client'
import {
  createProductPackRepository,
  productPackageTablesSql,
  productPackageBackupVersion,
} from './product-pack'
const { DatabaseSync } = knowledgeRequire('node:sqlite') as typeof import('node:sqlite')
type Table =
  | 'canonical'
  | 'bindings'
  | 'sources'
  | 'entries'
  | 'jobs'
  | 'misses'
  | 'assets'
  | 'legacy_products'
  | 'legacy_intents'
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

/** 缺失文件仅能用同SHA真实字节补回；临时文件完整落盘后独占链接，不覆盖任何已有资产。 */
function ensureKnowledgeAssetFile(path: string, bytes: Uint8Array, sha256: string) {
  const assertExisting = () => {
    if (hash(readFileSync(path)) !== sha256) throw Error('附件校验失败，未覆盖现有文件')
  }
  if (existsSync(path)) {
    assertExisting()
    return
  }
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 })
    const descriptor = openSync(temporary, 'r+')
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    try {
      // link独占安装同目录文件，另一写者抢先放入文件时必须重新核验，不能rename覆盖。
      linkSync(temporary, path)
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
      assertExisting()
    }
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
  }
}
export interface KnowledgeRepositoryOptions {
  directory: string
  workspaceId: string
  now?: () => number
}
export function createKnowledgeRepository(options: KnowledgeRepositoryOptions) {
  return new KnowledgeRepository(options)
}
export class KnowledgeRepository {
  private readonly db: import('node:sqlite').DatabaseSync
  private readonly now: () => number
  private depth = 0
  private closed = false
  private migration: KnowledgeMigrationState = {
    status: 'not-needed',
    error: '',
    backupDirectory: null,
    inputHashes: {},
    idMap: {},
  }
  readonly products: ReturnType<typeof createLegacyPorts>['products']
  readonly intents: ReturnType<typeof createLegacyPorts>['intents']
  readonly productPacks: ReturnType<typeof createProductPackRepository>
  constructor(private readonly options: KnowledgeRepositoryOptions) {
    const existingDatabase = existsSync(join(options.directory, 'knowledge.sqlite'))
    mkdirSync(options.directory, { recursive: true })
    assertKnowledgeWriterStopped(options.directory)
    assertNoInterruptedKnowledgeRestore(options.directory)
    this.now = options.now ?? Date.now
    // Preserve account directories; SQLite needs an explicit Windows namespace for deep paths.
    this.db = new DatabaseSync(toNamespacedPath(join(options.directory, 'knowledge.sqlite')))
    try {
      this.db
        .exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
      INSERT OR IGNORE INTO metadata VALUES('revision','0');
      CREATE TABLE IF NOT EXISTS canonical(id TEXT PRIMARY KEY,body TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY,canonical_id TEXT NOT NULL REFERENCES canonical(id),store_id TEXT NOT NULL,product_id TEXT NOT NULL,sku_id TEXT NOT NULL,active INTEGER NOT NULL,body TEXT NOT NULL,UNIQUE(store_id,product_id,sku_id)) STRICT;
      CREATE INDEX IF NOT EXISTS binding_store ON bindings(store_id,active,product_id);
      CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY,body TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS entry_approved_canonical ON entries(json_extract(body,'$.approved.scope.canonicalId'));
      CREATE INDEX IF NOT EXISTS entry_approved_binding ON entries(json_extract(body,'$.approved.scope.bindingId'));
      CREATE TABLE IF NOT EXISTS entry_versions(id TEXT NOT NULL,revision INTEGER NOT NULL,reviewed INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(id,revision)) STRICT;
      CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY,entry_id TEXT NOT NULL,revision INTEGER NOT NULL,at INTEGER NOT NULL,reason TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,body TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS misses(id TEXT PRIMARY KEY,body TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,body TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS legacy_products(id TEXT PRIMARY KEY,body TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS legacy_intents(id TEXT PRIMARY KEY,body TEXT NOT NULL) STRICT;`)
      if (knowledgeStorageIdentity(this.db))
        attachKnowledgeStorage(this.db, options.directory, true)
      else this.db.exec(legacySourceSchema)
      const ports = createLegacyPorts(this)
      this.products = ports.products
      this.intents = ports.intents
      this.migration = migrateLegacyKnowledge(this, options.directory)
      if (!knowledgeStorageIdentity(this.db)) initializeKnowledgeStorage(this.db, options.directory)
      // 包与像素理解结果仍由同一写者管理，不增加独立数据库连接或检索服务。
      if (
        this.migration.status !== 'failed' &&
        this.getMetadata('product-pack-storage-v1') !== '1'
      ) {
        const existing = this.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('image_learning_results','product_knowledge_versions')",
          )
          .all()
        if (existing.length === 1) throw Error('商品知识包存储结构不完整，请从迁移前备份恢复')
        if (!existing.length && existingDatabase) {
          // 自动打开旧业务库前先生成含三库原料及全部附件的完整备份，并用恢复校验器验证。
          const backup = this.createBackup(
            join(options.directory, 'knowledge-migrations', 'before-product-pack'),
          )
          inspectKnowledgeBackup(backup.directory)
        }
        this.transaction(() => {
          this.db.exec(productPackageTablesSql)
          this.setMetadata('product-pack-storage-v1', '1')
        })
      } else if (this.migration.status !== 'failed') {
        const tables = this.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('image_learning_results','product_knowledge_versions')",
          )
          .all()
        if (tables.length !== 2) throw Error('商品知识包表缺失，请从完整备份恢复')
      }
      this.productPacks = createProductPackRepository(this, this.db, this.now)
      if (this.migration.status !== 'failed')
        this.transaction(() => {
          repairAutomaticConflictKeys(this.db)
          for (const job of this.rows<KnowledgeJob>('jobs'))
            if (
              job.status === 'running' ||
              (['learn', 'collect', 'import', 'daily-check'].includes(job.kind) &&
                job.status === 'queued')
            )
              this.put('jobs', {
                ...job,
                status:
                  job.kind === 'learn' && job.checkpoint.state === 'submitted'
                    ? 'needs-confirmation'
                    : 'paused',
                revision: job.revision + 1,
                error: '应用已退出；请确认后继续，未自动重试模型调用',
                updatedAt: this.now(),
              })
        })
      registerKnowledgeWriter(options.directory)
    } catch (error) {
      this.db.close()
      throw error
    }
  }
  get revision() {
    return Number(this.getMetadata('revision') ?? '0')
  }
  get readOnly() {
    return this.migration.status === 'failed'
  }
  get directory() {
    return this.options.directory
  }
  getMigrationState(): KnowledgeMigrationState {
    return structuredClone(this.migration)
  }
  getMetadata(key: string): string | null {
    this.assertOpen()
    const row = this.db.prepare('SELECT value FROM metadata WHERE key=?').get(key) as
      | { value: string }
      | undefined
    return row?.value ?? null
  }
  setMetadata(key: string, value: string) {
    this.assertWritable()
    this.db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run(key, value)
  }
  private assertOpen() {
    if (this.closed) throw Error('知识仓储已关闭')
  }
  assertWritable() {
    this.assertOpen()
    if (this.readOnly) throw Error('知识迁移失败，旧数据只读，请恢复备份后重试')
  }
  /** Late workers must fail closed after the store's data has been purged. */
  private assertStoreWritable(storeId: string) {
    if (isStorePurged(this.db, storeId)) throw Error('店铺已彻底移除，晚到数据未写入')
  }
  private assertScopeWritable(scope: {
    kind: string
    storeId?: string
    bindingId?: string
    storeIds?: string[]
  }) {
    if (scope.kind === 'store' && scope.storeId) this.assertStoreWritable(scope.storeId)
    if (scope.kind === 'binding' && scope.bindingId) {
      const binding = this.getBinding(scope.bindingId)
      if (binding) this.assertStoreWritable(binding.storeId)
    }
    if (scope.kind === 'template')
      for (const storeId of scope.storeIds ?? []) this.assertStoreWritable(storeId)
  }
  transaction<T>(run: () => T): T {
    this.assertWritable()
    if (this.depth) return run()
    this.db.exec('BEGIN IMMEDIATE')
    this.depth++
    try {
      const result = run()
      this.db
        .prepare("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'")
        .run()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.depth--
    }
  }
  rows<T>(table: Table): T[] {
    this.assertOpen()
    return this.db
      .prepare(`SELECT body FROM ${table} ORDER BY rowid`)
      .all()
      .map((row) => JSON.parse((row as { body: string }).body) as T)
  }
  row<T>(table: Table, id: string): T | null {
    this.assertOpen()
    const row = this.db.prepare(`SELECT body FROM ${table} WHERE id=?`).get(id) as
      | { body: string }
      | undefined
    return row ? (JSON.parse(row.body) as T) : null
  }
  put<T extends { id: string }>(table: Exclude<Table, 'bindings' | 'sources'>, value: T) {
    this.assertWritable()
    this.db
      .prepare(`INSERT OR REPLACE INTO ${table}(id,body) VALUES(?,?)`)
      .run(value.id, JSON.stringify(value))
    return value
  }
  deleteRow(table: Table, id: string) {
    this.assertWritable()
    this.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id)
  }
  private expectRevision(
    old: { revision: number } | null,
    expected: number | undefined,
    id?: string,
  ) {
    if (id && !old) throw Error('资料不存在')
    if (old && old.revision !== expected) throw Error('revision conflict：资料已更新，请刷新')
  }
  saveCanonical(input: z.input<typeof canonicalProductInputSchema>): CanonicalProduct {
    const value = canonicalProductInputSchema.parse(input)
    if (value.id && this.getMetadata(`removed-canonical:${value.id}`) === '1')
      throw Error('商品已从全库移除，请从备份恢复')
    return this.transaction(() => {
      const old = value.id ? this.getCanonical(value.id) : null
      this.expectRevision(old, value.expectedRevision, value.id)
      return this.put('canonical', {
        id: old?.id ?? randomUUID(),
        title: value.title,
        code: value.code,
        revision: (old?.revision ?? 0) + 1,
        updatedAt: this.now(),
      })
    })
  }
  getCanonical(id: string) {
    return this.row<CanonicalProduct>('canonical', id)
  }
  /** recollect 仅由平台原料重采传入，允许复用停用身份；跨家族前撤回旧绑定事实，不向IPC开放该选项。 */
  bindProduct(
    input: z.input<typeof productBindingInputSchema>,
    options: { recollect?: boolean } = {},
  ): ProductBinding {
    const value = productBindingInputSchema.parse(input)
    this.assertStoreWritable(value.storeId)
    return this.transaction(() => {
      if (!this.getCanonical(value.canonicalId)) throw Error('共享商品不存在')
      if (this.getMetadata(`removed-canonical:${value.canonicalId}`) === '1')
        throw Error('共享商品已从全库移除')
      const cleared = !value.id
        ? this.rows<ProductBinding>('bindings').find(
            (b) =>
              !b.active &&
              b.storeId === value.storeId &&
              b.productId === value.productId &&
              b.skuId === value.skuId &&
              (this.getMetadata(`cleared-binding:${b.id}`) === '1' ||
                this.getMetadata(`removed-canonical:${b.canonicalId}`) === '1' ||
                options.recollect === true),
          )
        : undefined
      const old = value.id ? this.getBinding(value.id) : (cleared ?? null)
      if (!cleared) this.expectRevision(old, value.expectedRevision, value.id)
      // Recollection reuses the physical identity, but never revives a removed family's facts.
      // Tombstone retained sources before moving this identity into the fresh family.
      if (
        cleared &&
        this.getMetadata(`cleared-binding:${cleared.id}`) !== '1' &&
        (this.getMetadata(`removed-canonical:${cleared.canonicalId}`) === '1' ||
          (options.recollect === true && cleared.canonicalId !== value.canonicalId))
      ) {
        for (const entry of this.rows<KnowledgeEntry>('entries')) {
          if (
            entry.status !== 'withdrawn' &&
            [entry.draft.scope, ...(entry.approved ? [entry.approved.scope] : [])].some(
              (scope) => scope.kind === 'binding' && scope.bindingId === cleared.id,
            )
          )
            this.withdraw(entry.id, entry.revision)
        }
        for (const source of this.listSources({ bindingId: cleared.id })) {
          if (!source.removed)
            this.saveSource({
              id: source.id,
              expectedRevision: source.revision,
              kind: source.kind,
              storeId: source.storeId,
              bindingId: source.bindingId,
              label: source.label,
              text: source.text,
              locator: source.locator,
              assetIds: source.assetIds,
              removed: true,
            })
          this.setMetadata(`cleared-source:${source.id}`, '1')
        }
      }
      if (
        old &&
        (old.storeId !== value.storeId ||
          old.productId !== value.productId ||
          old.skuId !== value.skuId)
      )
        throw Error('商品绑定身份（店铺、商品编号、SKU）不能直接修改，请新建绑定并重新审核')
      const next: ProductBinding = {
        id: old?.id ?? randomUUID(),
        canonicalId: value.canonicalId,
        storeId: value.storeId,
        productId: value.productId,
        skuId: value.skuId,
        title: value.title,
        active: true,
        revision: (old?.revision ?? 0) + 1,
        updatedAt: this.now(),
      }
      this.db
        .prepare(
          'INSERT INTO bindings(id,canonical_id,store_id,product_id,sku_id,active,body) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET canonical_id=excluded.canonical_id,store_id=excluded.store_id,product_id=excluded.product_id,sku_id=excluded.sku_id,active=excluded.active,body=excluded.body',
        )
        .run(
          next.id,
          next.canonicalId,
          next.storeId,
          next.productId,
          next.skuId,
          1,
          JSON.stringify(next),
        )
      this.db.prepare('DELETE FROM metadata WHERE key=?').run(`cleared-binding:${next.id}`)
      return next
    })
  }
  getBinding(id: string) {
    return this.row<ProductBinding>('bindings', id)
  }
  listBindings(canonicalId?: string) {
    return this.rows<ProductBinding>('bindings').filter(
      (binding) => binding.active && (!canonicalId || binding.canonicalId === canonicalId),
    )
  }
  unlinkBinding(id: string, expectedRevision: number) {
    return this.transaction(() => {
      const old = this.getBinding(id)
      this.expectRevision(old, expectedRevision, id)
      this.assertStoreWritable(old!.storeId)
      const targets = old!.skuId
        ? [old!]
        : [
            old!,
            ...this.listBindings().filter(
              (binding) =>
                binding.id !== id &&
                binding.storeId === old!.storeId &&
                binding.productId === old!.productId,
            ),
          ]
      let result = old!
      for (const target of targets) {
        this.db.prepare('DELETE FROM metadata WHERE key=?').run(`product-stage-cache:${target.id}`)
        if (target.skuId) {
          const root = this.db
            .prepare("SELECT id FROM bindings WHERE store_id=? AND product_id=? AND sku_id=''")
            .get(target.storeId, target.productId) as { id: string } | undefined
          if (root)
            this.db
              .prepare('DELETE FROM metadata WHERE key=?')
              .run(`product-stage-cache:${root.id}`)
        }
        if (!target.skuId && this.productPacks) {
          const state = this.productPacks.getState(target.id)
          if (state.authoritative || state.draftVersionId || state.publishedVersionId)
            this.productPacks.withdraw(target.id, state.revision)
        }
        const next = {
          ...target,
          active: false,
          revision: target.revision + 1,
          updatedAt: this.now(),
        }
        this.db
          .prepare('UPDATE bindings SET active=0,body=? WHERE id=?')
          .run(JSON.stringify(next), target.id)
        if (target.id === id) result = next
      }
      return result
    })
  }
  purgeStore(storeId: string) {
    const result = this.transaction(() =>
      purgeStoreKnowledge(this.db, this.options.directory, storeId, this.now()),
    )
    const errors: unknown[] = []
    for (const file of result.assetFiles) {
      const sha256 = basename(file)
      try {
        if (existsSync(file)) unlinkSync(file)
        // The digest tombstone is removed only after the file is gone, so a failed
        // unlink is retried without touching other stores' unreferenced uploads.
        this.db.prepare('DELETE FROM metadata WHERE key=?').run(`purged-asset:${storeId}:${sha256}`)
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length)
      throw new AggregateError(errors, '知识库数据已从索引删除，但部分附件文件未能删除')
    const { assetFiles: _assetFiles, ...summary } = result
    void _assetFiles
    return summary
  }
  removeStore(storeId: string) {
    return this.transaction(() => {
      // Store removal revokes applications without modifying the shared approved version.
      this.setMetadata(`removed-store:${storeId}`, '1')
      for (const binding of this.listBindings().filter((b) => b.storeId === storeId)) {
        const current = this.getBinding(binding.id)
        if (current?.active) this.unlinkBinding(current.id, current.revision)
      }
      for (const job of this.rows<KnowledgeJob>('jobs').filter(
        (job) =>
          job.storeId === storeId && !['succeeded', 'failed', 'cancelled'].includes(job.status),
      ))
        this.updateJob(job.id, { expectedRevision: job.revision, status: 'cancelled' })
      for (const entry of this.rows<KnowledgeEntry>('entries')) {
        const scope = entry.draft.scope
        if (scope.kind === 'store' && scope.storeId === storeId)
          this.withdraw(entry.id, entry.revision)
      }
    })
  }
  removeCanonical(canonicalId: string) {
    return this.transaction(() => {
      const bindings = this.listBindings(canonicalId),
        ids = new Set(bindings.map((b) => b.id))
      for (const b of bindings)
        if (this.getBinding(b.id)?.active) this.unlinkBinding(b.id, this.getBinding(b.id)!.revision)
      for (const e of this.rows<KnowledgeEntry>('entries')) {
        const scopes = [e.draft.scope, ...(e.approved ? [e.approved.scope] : [])]
        if (
          scopes.some((s) =>
            s.kind === 'canonical'
              ? s.canonicalId === canonicalId
              : s.kind === 'binding' && ids.has(s.bindingId),
          )
        )
          this.withdraw(e.id, e.revision)
      }
      for (const job of this.rows<KnowledgeJob>('jobs'))
        if (
          !['succeeded', 'cancelled'].includes(job.status) &&
          [...ids].some((id) => JSON.stringify(job.payload).includes(JSON.stringify(id)))
        )
          this.updateJob(job.id, {
            expectedRevision: job.revision,
            status: 'cancelled',
            error: '所属同款已从全库移除',
          })
      this.setMetadata(`removed-canonical:${canonicalId}`, '1')
    })
  }
  saveSource(input: KnowledgeSourceInput): KnowledgeSource {
    const value = knowledgeSourceInputSchema.parse(input)
    this.assertStoreWritable(value.storeId)
    return this.transaction(() => {
      const old = value.id ? this.getSource(value.id) : null
      this.expectRevision(old, value.expectedRevision, value.id)
      if (value.bindingId && this.getBinding(value.bindingId)?.storeId !== value.storeId)
        throw Error('来源店铺与绑定不符')
      for (const assetId of value.assetIds)
        if (!this.row<KnowledgeAsset>('assets', assetId)) throw Error('附件不存在')
      const digest = hash(
        JSON.stringify({
          text: value.text,
          locator: value.locator,
          assetIds: value.assetIds,
          ...(value.removed ? { removed: true } : {}),
        }),
      )
      if (old?.hash === digest) return old
      const next: KnowledgeSource = {
        id: old?.id ?? randomUUID(),
        kind: value.kind,
        storeId: value.storeId,
        ...(value.bindingId ? { bindingId: value.bindingId } : {}),
        label: value.label,
        removed: value.removed ?? false,
        text: value.text,
        locator: value.locator,
        assetIds: value.assetIds,
        revision: (old?.revision ?? 0) + 1,
        hash: digest,
        updatedAt: this.now(),
      }
      this.db
        .prepare('INSERT OR REPLACE INTO sources(id,store_id,binding_id,body) VALUES(?,?,?,?)')
        .run(next.id, next.storeId, next.bindingId ?? null, JSON.stringify(next))
      this.db
        .prepare('INSERT INTO source_versions VALUES(?,?,?)')
        .run(next.id, next.revision, JSON.stringify(next))
      if (old)
        for (const entry of this.rows<KnowledgeEntry>('entries'))
          if (
            entry.approved?.sourceRefs.some(
              (ref) => ref.sourceId === next.id && ref.revision !== next.revision,
            )
          )
            this.put('entries', { ...entry, status: 'stale', approved: null })
      return next
    })
  }
  getSource(id: string) {
    return this.row<KnowledgeSource>('sources', id)
  }
  learningCallsByProduct(storeId: string, sourceIds: string[]) {
    return this.db
      .prepare(
        `
      WITH requested AS (SELECT value AS id, COUNT(*) AS n FROM json_each(?) GROUP BY value)
      SELECT b.product_id AS productId, SUM(r.n) AS count
      FROM requested r JOIN sources s ON s.id=r.id JOIN bindings b ON b.id=s.binding_id
      WHERE b.store_id=? AND b.active=1 GROUP BY b.product_id
    `,
      )
      .all(JSON.stringify(sourceIds), storeId) as { productId: string; count: number }[]
  }
  sourceRevisionsMatch(refs: readonly KnowledgeSourceRef[]) {
    if (!refs.length) return true
    // Use the partitioned sources view so this also sees rows moved to the archive.
    // Bind one JSON array to keep even large plans below SQLite's parameter limit.
    const rows = this.db
      .prepare(
        `SELECT id, json_extract(body, '$.revision') AS revision FROM sources
       WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(refs.map((ref) => ref.sourceId))) as { id: string; revision: number }[]
    const revisions = new Map(rows.map((row) => [row.id, row.revision]))
    return refs.every((ref) => revisions.get(ref.sourceId) === ref.revision)
  }
  listSources(filter: { storeId?: string; bindingId?: string } = {}) {
    const rows = this.db
      .prepare(
        "SELECT body FROM sources WHERE (?='' OR store_id=?) AND (?='' OR binding_id=?) ORDER BY rowid",
      )
      .all(
        filter.storeId ?? '',
        filter.storeId ?? '',
        filter.bindingId ?? '',
        filter.bindingId ?? '',
      ) as { body: string }[]
    return rows.map((row) => JSON.parse(row.body) as KnowledgeSource)
  }
  productContextSources(bindingId: string) {
    return this.db
      .prepare(
        `
      SELECT body FROM sources WHERE binding_id=?
      AND (json_extract(body,'$.label') IN (?,?,?) OR
           (json_extract(body,'$.kind')='platform' AND CASE WHEN json_valid(json_extract(body,'$.text'))
             THEN json_extract(json_extract(body,'$.text'),'$.sourceUrl') IS NOT NULL ELSE 0 END))
      AND COALESCE(json_extract(body,'$.removed'),0)=0
      AND NOT EXISTS (SELECT 1 FROM metadata WHERE key='cleared-source:'||sources.id AND value='1')
      ORDER BY rowid
    `,
      )
      .all(bindingId, KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL, '平台静态资料', '平台目录快照')
      .map((row) => JSON.parse((row as { body: string }).body) as KnowledgeSource)
  }
  sourceVersions(id: string) {
    return this.db
      .prepare('SELECT body FROM source_versions WHERE id=? ORDER BY revision DESC')
      .all(id)
      .map((row) => JSON.parse((row as { body: string }).body) as KnowledgeSource)
  }
  addAsset(
    bytes: Uint8Array,
    input: { name: string; mimeType: string },
    storeId?: string,
  ): KnowledgeAsset {
    z.string().max(1000).parse(input.name)
    z.string().max(200).parse(input.mimeType)
    if (storeId) this.assertStoreWritable(storeId)
    if (bytes.byteLength > 100 * 1024 * 1024) throw Error('附件超出100MB')
    return this.transaction(() => {
      const digest = hash(bytes)
      const existing = this.row<KnowledgeAsset>('assets', digest)
      if (existing) {
        if (existing.sha256 !== digest || existing.size !== bytes.byteLength)
          throw Error('附件索引与内容指纹不一致，未覆盖现有文件')
        ensureKnowledgeAssetFile(join(this.options.directory, 'assets', digest), bytes, digest)
        return existing
      }
      const asset: KnowledgeAsset = { id: digest, sha256: digest, size: bytes.byteLength, ...input }
      const path = join(this.options.directory, 'assets', digest)
      mkdirSync(dirname(path), { recursive: true })
      if (!existsSync(path)) writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 })
      else if (hash(readFileSync(path)) !== digest) throw Error('附件校验失败，未覆盖现有文件')
      return this.put('assets', asset)
    })
  }
  readAsset(id: string): Uint8Array {
    const asset = this.row<KnowledgeAsset>('assets', id)
    if (!asset) throw Error('附件不存在')
    const bytes = readFileSync(join(this.options.directory, 'assets', asset.sha256))
    if (hash(bytes) !== asset.sha256) throw Error('附件校验失败')
    return bytes
  }
  saveDraft(input: KnowledgeDraftInput): KnowledgeVersion {
    // Accept only editable properties; saved version metadata is deliberately not trusted.
    const parsed = knowledgeDraftSchema.parse(input)
    return this.transaction(() => {
      const old = parsed.id ? this.getEntry(parsed.id) : null
      this.expectRevision(old, parsed.expectedRevision, parsed.id)
      const scope = knowledgeScopeSchema.parse(parsed.scope)
      this.assertScopeWritable(scope)
      if (scope.kind === 'canonical' && !this.getCanonical(scope.canonicalId))
        throw Error('共享商品不存在')
      if (
        scope.kind === 'canonical' &&
        this.getMetadata(`removed-canonical:${scope.canonicalId}`) === '1'
      )
        throw Error('共享商品已删除')
      if (scope.kind === 'binding' && !this.getBinding(scope.bindingId)?.active)
        throw Error('商品绑定不存在')
      if (parsed.field !== 'fact' && scope.kind !== 'binding' && scope.kind !== 'store')
        throw Error('共享商品不得保存dynamic价格、库存或活动')
      for (const ref of parsed.sourceRefs)
        if (
          this.getSource(ref.sourceId)?.removed ||
          this.getSource(ref.sourceId)?.revision !== ref.revision
        )
          throw Error('source来源已变化或移除')
      const category = parsed.category ?? old?.draft.category
      const matchEnabled = parsed.matchEnabled ?? old?.draft.matchEnabled
      const answerImageIds = parsed.answerImageIds ?? old?.draft.answerImageIds
      for (const imageId of answerImageIds ?? []) {
        const asset = this.row<KnowledgeAsset>('assets', imageId)
        if (!asset?.mimeType.startsWith('image/')) throw Error('回答图片不存在，请重新选择')
      }
      const next: KnowledgeVersion = {
        id: old?.id ?? randomUUID(),
        revision: (old?.revision ?? 0) + 1,
        scope,
        question: parsed.question,
        answer: parsed.answer,
        keywords: parsed.keywords,
        ...(category !== undefined ? { category } : {}),
        ...(matchEnabled !== undefined ? { matchEnabled } : {}),
        ...(answerImageIds !== undefined ? { answerImageIds: [...new Set(answerImageIds)] } : {}),
        field: parsed.field,
        conflictKey: parsed.conflictKey || questionConflictKey(parsed.question),
        origin: parsed.origin,
        sourceRefs: parsed.sourceRefs,
        ...(parsed.modelEvidence ? { modelEvidence: parsed.modelEvidence } : {}),
        expiresAt:
          parsed.expiresAt ??
          (parsed.field === 'fact'
            ? null
            : this.now() + this.getSettings().dynamicTtlMinutes * 60000),
        updatedAt: this.now(),
      }
      this.put('entries', {
        id: next.id,
        revision: next.revision,
        status: 'draft',
        draft: next,
        approved: old?.approved ?? null,
      } satisfies KnowledgeEntry)
      this.db
        .prepare('INSERT INTO entry_versions VALUES(?,?,0,?)')
        .run(next.id, next.revision, JSON.stringify(next))
      return next
    })
  }
  getEntry(id: string) {
    return this.row<KnowledgeEntry>('entries', id)
  }
  entryVersions(id: string) {
    return this.db
      .prepare('SELECT body,reviewed FROM entry_versions WHERE id=? ORDER BY revision DESC')
      .all(id)
      .map((row) => ({
        version: JSON.parse((row as { body: string }).body) as KnowledgeVersion,
        reviewed: (row as { reviewed: number }).reviewed === 1,
      }))
  }
  publish(input: KnowledgePublishInput) {
    return this.publishReviewed(input, 'human-review')
  }
  isEditedSetupAnswer(entry: KnowledgeEntry) {
    return (
      entry.status === 'approved' &&
      entry.approved?.origin === 'setup' &&
      !!this.db
        .prepare('SELECT 1 FROM reviews WHERE entry_id=? AND revision=? AND reason=?')
        .get(entry.id, entry.revision, 'shop-policy-edit')
    )
  }
  previousPolicyEdit(entryId: string) {
    const record = this.db
      .prepare(
        'SELECT v.body, r.reason FROM reviews r JOIN entry_versions v ON v.id=r.entry_id AND v.revision=r.revision WHERE r.entry_id=? ORDER BY r.revision DESC LIMIT 1',
      )
      .get(entryId) as { body: string; reason: string } | undefined
    return record?.reason === 'shop-policy-edit'
      ? (JSON.parse(record.body) as KnowledgeVersion)
      : null
  }
  publishReviewed(
    input: KnowledgePublishInput,
    reason:
      | 'human-review'
      | 'legacy-preserved'
      | 'manual-correction'
      | 'shop-policy'
      | 'shop-policy-edit',
  ) {
    const value = knowledgePublishSchema.parse(input)
    return this.transaction(() => {
      const entry = this.getEntry(value.entryId)
      if (!entry) throw Error('知识不存在')
      this.assertScopeWritable(entry.draft.scope)
      for (const ref of entry.draft.sourceRefs)
        if (
          value.expectedSourceRevisions[ref.sourceId] !== ref.revision ||
          this.getSource(ref.sourceId)?.removed ||
          this.getSource(ref.sourceId)?.revision !== ref.revision
        )
          throw Error('source来源已变化，请重新学习审核')
      this.expectRevision(entry, value.expectedDraftRevision, entry.id)
      if (Object.keys(value.expectedSourceRevisions).length !== entry.draft.sourceRefs.length)
        throw Error('source来源审核集合不匹配')
      const scope = entry.draft.scope
      if (
        scope.kind === 'canonical' &&
        this.getMetadata(`removed-canonical:${scope.canonicalId}`) === '1'
      )
        throw Error('共享商品已删除')
      if (scope.kind === 'binding' && !this.getBinding(scope.bindingId)?.active)
        throw Error('绑定已解除')
      if (
        reason !== 'legacy-preserved' &&
        entry.draft.expiresAt !== null &&
        entry.draft.expiresAt <= this.now()
      )
        throw Error('动态资料已过期')
      const next = { ...entry, status: 'approved' as const, approved: entry.draft }
      this.put('entries', next)
      this.db
        .prepare('UPDATE entry_versions SET reviewed=1 WHERE id=? AND revision=?')
        .run(entry.id, entry.revision)
      this.db
        .prepare('INSERT INTO reviews VALUES(?,?,?,?,?)')
        .run(randomUUID(), entry.id, entry.revision, this.now(), reason)
      return {
        ...next,
        affectedBindings:
          scope.kind === 'canonical'
            ? this.listBindings(scope.canonicalId)
            : scope.kind === 'binding'
              ? [this.getBinding(scope.bindingId)!]
              : [],
      }
    })
  }
  /**
   * 商品图片训练说明只有“人工填写”和“模型按图生成”两个可信来源。
   * 这里把结果直接写成已审核的图片描述：来源必须仍属于当前商品、图片已保存，
   * 路径/资产/审核依据与来源一致，才能被商品卡和“图片训练 JSONL”导出使用。
   */
  imageTrainingMaterial(bindingId: string, sourceId: string) {
    this.assertOpen()
    const binding = this.getBinding(bindingId)
    if (!binding?.active) throw Error('商品绑定不存在或已解除')
    const source = this.getSource(sourceId)
    if (!source || source.removed || this.getMetadata(`cleared-source:${sourceId}`) === '1')
      throw Error('图片来源已移除')
    const owner = source.bindingId ? this.getBinding(source.bindingId) : undefined
    if (
      !owner?.active ||
      owner.storeId !== binding.storeId ||
      owner.productId !== binding.productId
    )
      throw Error('图片不属于当前商品')
    if (
      source.kind !== 'platform' ||
      !source.label.startsWith(collectorMaterialLabels.imageDescriptionPrefix)
    )
      throw Error('该来源不是平台商品图片')
    let image:
      | { image_path?: string | null; assetId?: string; download_status?: string }
      | undefined
    try {
      image = (
        JSON.parse(source.text) as {
          image?: { image_path?: string | null; assetId?: string; download_status?: string }
        }
      ).image
    } catch {
      throw Error('图片来源内容无法解析')
    }
    if (
      !image ||
      image.download_status !== 'saved' ||
      !image.image_path ||
      !image.assetId ||
      !/^images\/[a-zA-Z0-9_.-]{1,180}$/.test(image.image_path)
    )
      throw Error('图片来源缺少可用的已保存图片')
    const asset = this.row<KnowledgeAsset>('assets', image.assetId)
    if (!asset || !asset.mimeType.startsWith('image/')) throw Error('图片附件不存在')
    return {
      sourceId,
      revision: source.revision,
      imagePath: image.image_path,
      assetId: image.assetId,
      mimeType: asset.mimeType,
    }
  }
  /** 当前商品已审核的图片训练描述，供模型示例与导出使用。 */
  listImageTrainingDescriptions(bindingId: string) {
    return this.rows<KnowledgeEntry>('entries').flatMap((entry) => {
      const version = entry.approved
      const evidence = version?.modelEvidence
      if (!version || evidence?.kind !== 'pdd-image-description') return []
      if (version.scope.kind !== 'binding' || version.scope.bindingId !== bindingId) return []
      if (evidence.description !== version.answer) return []
      return [{ imagePath: evidence.imagePath, description: version.answer }]
    })
  }
  saveImageTrainingDescription(input: {
    bindingId: string
    sourceId: string
    description: string
    origin: 'manual' | 'model'
    expectedSourceRevision?: number
    expectedAssetId?: string
  }) {
    this.assertWritable()
    return this.transaction(() => {
      const material = this.imageTrainingMaterial(input.bindingId, input.sourceId)
      // 模型请求期间可能重采同一路径；必须绑定提交前的来源版本及真实字节。
      if (
        (input.expectedSourceRevision !== undefined &&
          material.revision !== input.expectedSourceRevision) ||
        (input.expectedAssetId !== undefined && material.assetId !== input.expectedAssetId)
      )
        throw Error('图片来源版本或内容已变化，旧识图结果未写入')
      const existing = this.rows<KnowledgeEntry>('entries').find((entry) =>
        [entry.approved, entry.draft].some(
          (version) =>
            version?.modelEvidence?.kind === 'pdd-image-description' &&
            version.scope.kind === 'binding' &&
            version.scope.bindingId === input.bindingId &&
            version.modelEvidence.imagePath === material.imagePath,
        ),
      )
      const draft = this.saveDraft({
        ...(existing ? { id: existing.id, expectedRevision: existing.revision } : {}),
        scope: { kind: 'binding', bindingId: input.bindingId },
        question: `图片内容：${material.imagePath}`,
        answer: input.description,
        field: 'fact',
        origin: input.origin,
        sourceRefs: [{ sourceId: input.sourceId, revision: material.revision }],
        modelEvidence: {
          kind: 'pdd-image-description',
          imageAssetId: material.assetId,
          locator: {},
          imagePath: material.imagePath,
          description: input.description,
        },
      })
      if (input.origin === 'manual')
        this.publishReviewed(
          {
            entryId: draft.id,
            expectedDraftRevision: draft.revision,
            expectedSourceRevisions: { [input.sourceId]: material.revision },
          },
          'manual-correction',
        )
      return { entryId: draft.id, imagePath: material.imagePath, revision: draft.revision }
    })
  }
  preserveLegacyPolicyDraft(id: string, storeId: string) {
    return this.transaction(() => {
      const entry = this.getEntry(id)
      const draft = entry?.draft
      const approved = entry?.approved
      if (
        entry?.status !== 'draft' ||
        draft?.scope.kind !== 'store' ||
        draft.scope.storeId !== storeId ||
        draft.origin === 'setup' ||
        approved?.origin !== 'setup' ||
        approved.scope.kind !== 'store' ||
        approved.scope.storeId === storeId
      )
        return
      // Keep the historical mixed row and preserve the shop's own draft under an editable identity.
      // Keep source revisions as saved so that ordinary review still detects stale references.
      const copy = { ...draft, id: randomUUID(), revision: 1 }
      this.put('entries', {
        id: copy.id,
        revision: copy.revision,
        status: 'draft',
        draft: copy,
        approved: null,
      } satisfies KnowledgeEntry)
      this.db
        .prepare('INSERT INTO entry_versions VALUES(?,?,0,?)')
        .run(copy.id, copy.revision, JSON.stringify(copy))
      this.withdraw(id, entry.revision)
    })
  }
  withdraw(id: string, expectedRevision: number) {
    return this.transaction(() => {
      const old = this.getEntry(id)
      this.expectRevision(old, expectedRevision, id)
      this.assertScopeWritable(old!.draft.scope)
      const next = {
        ...old!,
        revision: old!.revision + 1,
        draft: { ...old!.draft, revision: old!.revision + 1, updatedAt: this.now() },
        status: 'withdrawn' as const,
        approved: null,
      }
      this.db
        .prepare('INSERT INTO entry_versions VALUES(?,?,0,?)')
        .run(id, next.revision, JSON.stringify(next.draft))
      return this.put('entries', next)
    })
  }
  private deleteEntry(id: string, expectedRevision: number) {
    return this.transaction(() => {
      const entry = this.getEntry(id)
      if (!entry) throw Error('知识点已不存在')
      this.expectRevision(entry, expectedRevision, id)
      this.assertKnowledgeEditable(id)
      this.assertScopeWritable(entry.draft.scope)
      if (entry.approved) this.assertScopeWritable(entry.approved.scope)
      // Historical product packages still validate against the reviewed revisions they cite.
      // Their live projection checks getEntry(), so deleting that row also invalidates the facts.
      this.db
        .prepare(
          `DELETE FROM entry_versions WHERE id=? AND NOT EXISTS (
          SELECT 1
          FROM product_knowledge_versions package
          JOIN json_each(package.body,'$.content.inputs') input
          JOIN json_each(input.value,'$.evidence') evidence
          WHERE json_extract(evidence.value,'$.kind')='manual'
            AND json_extract(evidence.value,'$.entryId')=?
            AND json_extract(evidence.value,'$.revision')=entry_versions.revision
        )`,
        )
        .run(id, id)
      this.db
        .prepare(
          'DELETE FROM reviews WHERE entry_id=? AND revision NOT IN (SELECT revision FROM entry_versions WHERE id=?)',
        )
        .run(id, id)
      this.deleteRow('entries', id)
      return { id, deleted: true as const }
    })
  }
  resolveKnowledge(input: KnowledgeResolveInput, options: { productOnly?: boolean } = {}) {
    if (this.getMetadata(`removed-store:${input.storeId}`) === '1')
      return {
        citations: [],
        characters: 0,
        omitted: 0,
        productStatus: 'unknown' as const,
        expiredFields: [],
      }
    const rows = this.resolutionRows(input)
    // Training identity checks use the reviewed scope, even while a differently scoped draft is edited.
    const applicable = this.effectiveKnowledgeEntries(rows.entries, input)
    const entries = options.productOnly
      ? applicable.filter(
          (entry) =>
            entry.approved?.scope.kind === 'canonical' || entry.approved?.scope.kind === 'binding',
        )
      : applicable
    return resolveKnowledgeRows(rows.bindings, entries, input, this.now())
  }
  /** 正式包一经启用，撤回或失效也不能回读旧商品事实；店铺通用知识仍保留。 */
  productPackageAuthority(storeId: string, productId: string) {
    const row = this.db
      .prepare("SELECT id FROM bindings WHERE store_id=? AND product_id=? AND sku_id=''")
      .get(storeId, productId) as { id: string } | undefined
    return !!row && this.productPacks.authoritative(row.id)
  }
  private effectiveKnowledgeEntries(
    entries: KnowledgeEntry[],
    input: Pick<KnowledgeResolveInput, 'storeId' | 'productId'>,
  ) {
    if (!input.productId || !this.productPackageAuthority(input.storeId, input.productId))
      return entries
    return entries.filter(
      (entry) =>
        entry.approved?.field !== 'fact' ||
        entry.approved?.scope.kind === 'store' ||
        entry.approved?.scope.kind === 'template',
    )
  }
  private resolutionRows(input: KnowledgeResolveInput) {
    const context = knowledgeResolveSchema.parse(input)
    const bindings = (
      this.db
        .prepare(
          "SELECT body FROM bindings WHERE store_id=? AND product_id=? AND active=1 AND (sku_id='' OR sku_id=?)",
        )
        .all(context.storeId, context.productId, context.skuId) as { body: string }[]
    ).map((row) => JSON.parse(row.body) as ProductBinding)
    const canonicalIds = JSON.stringify([
        ...new Set(bindings.map((binding) => binding.canonicalId)),
      ]),
      bindingIds = JSON.stringify(bindings.map((binding) => binding.id))
    // Scope in SQL before parsing text or constructing MiniSearch: raw sources are never read here.
    const rows = this.db
      .prepare(
        `SELECT body FROM entries WHERE json_extract(body,'$.approved') IS NOT NULL AND (json_extract(body,'$.approved.scope.storeId')=? OR EXISTS(SELECT 1 FROM json_each(json_extract(body,'$.approved.scope.storeIds')) WHERE value=?) OR json_extract(body,'$.approved.scope.canonicalId') IN (SELECT value FROM json_each(?)) OR json_extract(body,'$.approved.scope.bindingId') IN (SELECT value FROM json_each(?)))`,
      )
      .all(context.storeId, context.storeId, canonicalIds, bindingIds) as { body: string }[]
    return { bindings, entries: rows.map((row) => JSON.parse(row.body) as KnowledgeEntry) }
  }
  validateCitations(citations: KnowledgeCitation[]) {
    const invalid = citations.filter((citation) => {
      if (
        citation.field === 'fact' &&
        (citation.scope.kind === 'canonical' || citation.scope.kind === 'binding') &&
        this.productPackageAuthority(citation.context.storeId, citation.context.productId)
      )
        return true
      if (this.getMetadata(`removed-store:${citation.context.storeId}`) === '1') return true
      const entry = this.getEntry(citation.entryId)
      if (
        !entry?.approved ||
        entry.status === 'stale' ||
        entry.status === 'withdrawn' ||
        entry.approved.revision !== citation.entryRevision
      )
        return true
      if (
        (entry.approved.expiresAt !== null && entry.approved.expiresAt <= this.now()) ||
        (citation.expiresAt !== null && citation.expiresAt <= this.now())
      )
        return true
      if (
        citation.sourceRefs.some((ref) => this.getSource(ref.sourceId)?.revision !== ref.revision)
      )
        return true
      const input = { ...citation.context, query: '' },
        rows = this.resolutionRows(input)
      const scope = eligibleKnowledge(
        rows.bindings,
        this.effectiveKnowledgeEntries(rows.entries, input),
        input,
      )
      return scope.scopeVersion !== citation.scopeVersion
    })
    return { valid: invalid.length === 0, invalidEntryIds: invalid.map((c) => c.entryId) }
  }
  private page<T>(items: T[], input: KnowledgePageInput): KnowledgePage<T> {
    const page = knowledgePageSchema.parse(input)
    return {
      items: items.slice(page.offset, page.offset + page.limit),
      total: items.length,
      revision: this.revision,
    }
  }
  productKnowledgePoints(binding: ProductBinding) {
    return this.db
      .prepare(
        `
      SELECT id, json_extract(body,'$.draft.question') AS question,
        json_extract(body,'$.draft.answer') AS answer, json_extract(body,'$.status') AS status
      FROM entries WHERE json_extract(body,'$.status') <> 'withdrawn'
        AND (json_extract(body,'$.draft.scope.canonicalId') = ?
        OR json_extract(body,'$.draft.scope.bindingId') IN (
          SELECT id FROM bindings WHERE store_id = ? AND product_id = ? AND active = 1
        ))
      ORDER BY json_extract(body,'$.draft.updatedAt') DESC, id
    `,
      )
      .all(binding.canonicalId, binding.storeId, binding.productId) as Array<{
      id: string
      question: string
      answer: string
      status: KnowledgeEntry['status']
    }>
  }
  productKnowledgeCounts(binding: ProductBinding) {
    const count = (part: 'draft' | 'approved') =>
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS count FROM entries WHERE json_extract(body,'$.${part}') IS NOT NULL AND (json_extract(body,'$.${part}.scope.canonicalId')=? OR json_extract(body,'$.${part}.scope.bindingId')=?) ${part === 'draft' ? "AND json_extract(body,'$.status')='draft'" : ''}`,
          )
          .get(binding.canonicalId, binding.id) as { count: number }
      ).count
    return { approved: count('approved'), drafts: count('draft') }
  }
  productPlatformPrice(binding: ProductBinding, includeSpecifications = false) {
    const rows = this.db
      .prepare(
        `SELECT b.sku_id AS skuId, json_extract(s.body,'$.text') AS text
         FROM sources s JOIN bindings b ON b.id=s.binding_id
         WHERE b.store_id=? AND b.product_id=? AND b.active=1
           AND json_extract(s.body,'$.kind')='platform'
           AND COALESCE(json_extract(s.body,'$.removed'),0)=0
           AND json_extract(s.body,'$.label')='平台动态快照'
           AND json_valid(json_extract(s.body,'$.text'))
           AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||s.id AND m.value='1')
         ORDER BY json_extract(json_extract(s.body,'$.text'),'$.capturedAt') DESC, s.rowid DESC`,
      )
      .all(binding.storeId, binding.productId) as { skuId: string; text: string }[]
    // Only usable prices contribute. A newer price-less SKU must not hide an older shown price,
    // and one old displayed SKU must make the displayed price projection expired.
    const priceTimes = new Map<string, number>()
    const latest = new Map<string, { price: string; removed: boolean }>()
    const specifications = includeSpecifications
      ? this.replySkus(binding.storeId, binding.productId)
      : []
    for (const row of rows) {
      const parsed = z
        .object({
          price: z.string().max(100).optional(),
          capturedAt: z.number().finite().nonnegative(),
        })
        .passthrough()
        .safeParse(JSON.parse(row.text))
      if (!parsed.success) continue
      const snapshot = parsed.data
      const price = snapshot.price?.trim()
      if (
        includeSpecifications &&
        !latest.has(row.skuId) &&
        (snapshot.productId === undefined || snapshot.productId === binding.productId) &&
        (snapshot.skuId === undefined || snapshot.skuId === row.skuId)
      ) {
        latest.set(row.skuId, {
          price: price ?? '',
          removed: snapshot.availability === 'not-listed',
        })
      }
      if (!price) continue
      const previous = priceTimes.get(price)
      priceTimes.set(
        price,
        previous === undefined
          ? parsed.data.capturedAt
          : Math.min(previous, parsed.data.capturedAt),
      )
    }
    const prices = [...priceTimes.keys()].slice(0, includeSpecifications ? 8 : undefined)
    const capturedAt = prices.length
      ? Math.min(...prices.map((price) => priceTimes.get(price)!))
      : null
    const expiresAt =
      capturedAt === null ? null : capturedAt + this.getSettings().dynamicTtlMinutes * 60000
    return {
      prices,
      rows: [...new Set([...specifications.map((s) => s.skuId), ...latest.keys()])]
        .filter((id) => !latest.get(id)?.removed && (id || latest.get(id)?.price))
        .map((skuId) => ({
          skuId,
          label: skuId
            ? specifications.find((s) => s.skuId === skuId)?.specification || `规格编号 ${skuId}`
            : '商品价',
          price: latest.get(skuId)?.price || '',
        })),
      capturedAt,
      expiresAt,
      expired: expiresAt !== null && expiresAt <= this.now(),
    }
  }
  /** Lightweight store-scoped product identity projection for reply search. */
  replyProducts(storeId: string): {
    id: string
    productId: string
    title: string
    code: string
    merchantCode: string
    revision: number
  }[] {
    return this.db
      .prepare(
        `SELECT b.id, b.product_id AS productId,
          COALESCE(NULLIF(json_extract(b.body,'$.title'),''),json_extract(c.body,'$.title')) AS title,
          json_extract(b.body,'$.revision') AS revision, COALESCE(json_extract(c.body,'$.code'),'') AS code,
          COALESCE((SELECT CASE WHEN json_valid(json_extract(s.body,'$.text')) THEN json_extract(json_extract(s.body,'$.text'),'$.merchantCode') ELSE '' END
            FROM sources s WHERE s.binding_id=b.id AND COALESCE(json_extract(s.body,'$.removed'),0)=0
              AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||s.id AND m.value='1')
              AND json_extract(s.body,'$.label') IN ('平台目录快照','平台静态资料')
              AND json_valid(json_extract(s.body,'$.text'))
              AND COALESCE(CASE WHEN json_valid(json_extract(s.body,'$.text')) THEN json_extract(json_extract(s.body,'$.text'),'$.merchantCode') ELSE '' END,'')<>''
            ORDER BY json_extract(s.body,'$.updatedAt') DESC LIMIT 1),'') AS merchantCode
          FROM bindings b JOIN canonical c ON c.id=b.canonical_id
          WHERE b.store_id=? AND b.active=1 AND b.sku_id=''`,
      )
      .all(storeId) as {
      id: string
      productId: string
      title: string
      code: string
      merchantCode: string
      revision: number
    }[]
  }
  replyHasSku(storeId: string, productId: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM bindings WHERE store_id=? AND product_id=? AND active=1 AND sku_id<>'' LIMIT 1",
      )
      .get(storeId, productId)
  }
  /** Candidate SKU list comes only from this store's captured, identity-checked product source. */
  replySkus(storeId: string, productId: string) {
    const root = this.db
      .prepare(
        `SELECT s.body FROM sources s JOIN bindings b ON b.id=s.binding_id
         WHERE b.store_id=? AND b.product_id=? AND b.active=1 AND b.sku_id=''
           AND json_extract(s.body,'$.label')='平台静态资料'
           AND COALESCE(json_extract(s.body,'$.removed'),0)=0
           AND json_valid(json_extract(s.body,'$.text'))
           AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||s.id AND m.value='1')
         ORDER BY json_extract(s.body,'$.updatedAt') DESC LIMIT 1`,
      )
      .get(storeId, productId) as { body: string } | undefined
    if (!root) return []
    let data: unknown
    try {
      data = JSON.parse(JSON.parse(root.body).text)
    } catch {
      return []
    }
    const parsed = z
      .object({
        productId: z.string(),
        skus: z.array(
          z
            .object({
              skuId: z.string().min(1),
              specs: z.array(z.object({ name: z.string().min(1), value: z.string().min(1) })),
            })
            .passthrough(),
        ),
      })
      .safeParse(data)
    if (!parsed.success || parsed.data.productId !== productId) return []
    const active = new Set(
      this.listBindings()
        .filter(
          (binding) =>
            binding.storeId === storeId && binding.productId === productId && binding.active,
        )
        .map((binding) => binding.skuId)
        .filter(Boolean),
    )
    return parsed.data.skus
      .filter((sku) => active.has(sku.skuId))
      .map((sku) => ({
        skuId: sku.skuId,
        specification: sku.specs.map(({ name, value }) => `${name}：${value}`).join(' / '),
        values: sku.specs.map((spec) => spec.value),
      }))
  }
  replyBinding(storeId: string, productId: string, skuId: string) {
    const row = this.db
      .prepare(
        'SELECT body FROM bindings WHERE store_id=? AND product_id=? AND sku_id=? AND active=1',
      )
      .get(storeId, productId, skuId) as { body: string } | undefined
    return row ? (JSON.parse(row.body) as ProductBinding) : null
  }
  productSummary(binding: ProductBinding) {
    const skuCount = (
      this.db
        .prepare(
          "SELECT count(*) AS count FROM bindings WHERE store_id=? AND product_id=? AND active=1 AND sku_id<>''",
        )
        .get(binding.storeId, binding.productId) as { count: number }
    ).count
    const source = this.db
      .prepare(
        "SELECT json_extract(json_extract(body,'$.text'),'$.skus') AS skus,json_extract(json_extract(body,'$.text'),'$.merchantCode') AS code FROM sources WHERE binding_id=? AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||sources.id AND m.value='1') AND COALESCE(json_extract(body,'$.removed'),0)=0 AND json_extract(body,'$.label')='平台静态资料' AND json_valid(json_extract(body,'$.text')) LIMIT 1",
      )
      .get(binding.id) as { skus: string | null; code: string | null } | undefined
    const specGroups = new Map<string, Set<string>>()
    if (source?.skus) {
      const variants = z
        .array(z.object({ specs: z.array(z.object({ name: z.string(), value: z.string() })) }))
        .safeParse(JSON.parse(source.skus))
      // The product card summarizes values across variants. The source retains exact combinations.
      if (variants.success)
        for (const { specs } of variants.data)
          for (const { name, value } of specs) {
            const values = specGroups.get(name) ?? new Set<string>()
            values.add(value)
            specGroups.set(name, values)
          }
    }
    const specifications = [...specGroups]
      .slice(0, 4)
      .map(
        ([name, values]) =>
          `${name}：${[...values].slice(0, 6).join('、')}${values.size > 6 ? '…' : ''}`,
      )
    const catalog = this.db
      .prepare(
        "SELECT json_extract(json_extract(s.body,'$.text'),'$.merchantCode') AS code FROM sources s WHERE s.binding_id=? AND COALESCE(json_extract(s.body,'$.removed'),0)=0 AND json_extract(s.body,'$.label')='平台目录快照' AND json_valid(json_extract(s.body,'$.text')) AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||s.id AND m.value='1') LIMIT 1",
      )
      .get(binding.id) as { code: string | null } | undefined
    const capture = this.db
      .prepare(
        "SELECT min(json_extract(json_extract(s.body,'$.text'),'$.capturedAt')) AS at FROM sources s JOIN bindings b ON b.id=s.binding_id WHERE b.store_id=? AND b.product_id=? AND b.active=1 AND COALESCE(json_extract(s.body,'$.removed'),0)=0 AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||s.id AND m.value='1') AND json_extract(s.body,'$.label')='平台动态快照' AND json_valid(json_extract(s.body,'$.text'))",
      )
      .get(binding.storeId, binding.productId) as { at: number | null }
    const platformPrice = this.productPlatformPrice(binding)
    const numericPrices = platformPrice.prices
      .map((text) => ({ text, value: /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN }))
      .filter((price) => Number.isFinite(price.value))
      .sort((a, b) => a.value - b.value)
    const minimum = numericPrices[0]
    const maximum = numericPrices.at(-1)
    const capturedAt = capture.at,
      expiresAt =
        capturedAt === null ? null : capturedAt + this.getSettings().dynamicTtlMinutes * 60000
    return {
      skuCount,
      specifications,
      capturedAt,
      expiresAt,
      expired: expiresAt !== null && expiresAt <= this.now(),
      ...(platformPrice.prices.length
        ? {
            price: minimum?.text ?? platformPrice.prices[0],
            ...(minimum && maximum && minimum.value < maximum.value
              ? { priceMax: maximum.text }
              : {}),
            priceExpired: platformPrice.expired,
          }
        : {}),
      code: catalog?.code ?? source?.code ?? '',
    }
  }
  listProducts(input: KnowledgePageInput & { storeId: string }) {
    const page = knowledgePageSchema.parse(input)
    const search = page.search?.toLowerCase() ?? ''
    const where = `b.store_id=? AND b.active=1 AND b.sku_id='' AND (?='' OR instr(lower(json_extract(c.body,'$.title')||' '||json_extract(c.body,'$.code')||' '||b.product_id||' '||json_extract(b.body,'$.title')),?)>0)`
    const total = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM bindings b JOIN canonical c ON c.id=b.canonical_id WHERE ${where}`,
        )
        .get(input.storeId, search, search) as { count: number }
    ).count
    const bindings = this.db
      .prepare(
        `SELECT b.body, EXISTS(SELECT 1 FROM bindings peer WHERE peer.canonical_id=b.canonical_id
          AND peer.store_id<>b.store_id AND peer.active=1 AND peer.sku_id='') AS shared
          FROM bindings b JOIN canonical c ON c.id=b.canonical_id WHERE ${where} ORDER BY b.rowid LIMIT ? OFFSET ?`,
      )
      .all(input.storeId, search, search, page.limit, page.offset) as {
      body: string
      shared: number
    }[]
    const entries = this.rows<KnowledgeEntry>('entries')
    const bindingIds = bindings.map((row) => (JSON.parse(row.body) as ProductBinding).id)
    const placeholders = bindingIds.map(() => '?').join(',')
    const sourceCopy = `CASE WHEN json_valid(json_extract(s.body,'$.text')) THEN
      CASE WHEN json_extract(s.body,'$.kind')='manual' AND json_extract(s.body,'$.label')='${KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL}'
        THEN json_extract(json_extract(s.body,'$.text'),'$.copy')
        ELSE json_extract(json_extract(s.body,'$.text'),'$.description') END END`
    const sourceRows = bindingIds.length
      ? (this.db
          .prepare(
            `SELECT s.binding_id AS bindingId,
                    json_extract(s.body,'$.kind') AS kind,
                    json_extract(s.body,'$.label') AS label,
                    (SELECT json_group_array(id) FROM (
                       SELECT a.id FROM json_each(s.body,'$.assetIds') ref JOIN assets a ON a.id=ref.value
                       WHERE json_extract(a.body,'$.mimeType') IN ('image/png','image/jpeg','image/gif','image/webp')
                         AND json_extract(a.body,'$.size') BETWEEN 1 AND 20000000
                       GROUP BY a.id ORDER BY MIN(ref.key) LIMIT 6
                     )) AS images,
                    substr(${sourceCopy},1,200) AS copyPreview,
                    length(${sourceCopy}) AS copyLength
             FROM sources s
             WHERE s.binding_id IN (${placeholders}) AND COALESCE(json_extract(s.body,'$.removed'),0)=0
               AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||s.id AND m.value='1')
             ORDER BY s.rowid`,
          )
          .all(...bindingIds) as {
          bindingId: string
          kind: KnowledgeSource['kind']
          label: string
          images: string
          copyPreview: string | null
          copyLength: number | null
        }[])
      : []
    const sourcesByBinding = new Map<string, typeof sourceRows>()
    for (const row of sourceRows) {
      const list = sourcesByBinding.get(row.bindingId) ?? []
      list.push(row)
      sourcesByBinding.set(row.bindingId, list)
    }
    const items = bindings.map((row) => {
      const binding = JSON.parse(row.body) as ProductBinding
      // SQL extracts bounded list data for this page; full source text and image bytes stay on demand.
      const sources = sourcesByBinding.get(binding.id) ?? []
      const manual = sources.find(
        (source) =>
          source.kind === 'manual' && source.label === KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL,
      )
      const staticSource = sources.find((source) => source.label === '平台静态资料')
      const catalogSource = sources.find((source) => source.label === '平台目录快照')
      // Once a manual source exists, an intentionally cleared copy must stay empty instead of
      // falling back to old platform text (the detail reader uses the same rule).
      const copySource = manual ?? (staticSource?.copyPreview ? staticSource : catalogSource)
      const summary = copySource?.copyPreview?.replace(/\s+/g, ' ').trim()
      const platformImages = sources.find((source) => source.label === '平台图片资料')
      const visibleImages = new Set<string>()
      for (const source of [platformImages, catalogSource, ...sources]) {
        if (visibleImages.size >= 6) break
        if (source?.kind !== 'platform') continue
        for (const id of JSON.parse(source.images) as string[]) {
          visibleImages.add(id)
          if (visibleImages.size >= 6) break
        }
      }
      const imageAssetIds = [...visibleImages]
      const knowledge = this.productKnowledgeCounts(binding),
        canonical = this.getCanonical(binding.canonicalId)!
      // The card gets status/path metadata only; image bytes remain behind the asset API.
      const imageSources = this.db
        .prepare(
          `SELECT s.id,s.body,json_extract(s.body,'$.kind') AS kind,json_extract(s.body,'$.assetIds[0]') AS assetId
           FROM sources s JOIN bindings b ON b.id=s.binding_id
           WHERE b.store_id=? AND b.product_id=? AND b.active=1 AND json_extract(s.body,'$.kind')='platform'
             AND json_extract(s.body,'$.label') LIKE '平台商品图片学习资料：%' AND COALESCE(json_extract(s.body,'$.removed'),0)=0
             AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||s.id AND m.value='1')`,
        )
        .all(binding.storeId, binding.productId) as {
        id: string
        body: string
        kind: KnowledgeSource['kind']
        assetId: string | null
      }[]
      const imageTraining = imageSources.flatMap((source) => {
        let data: {
          image?: {
            group?: string
            position?: number
            skuId?: string
            image_path?: string | null
            assetId?: string
            download_status?: string
          }
        }
        try {
          const parsed = JSON.parse(source.body) as {
            label?: string
            revision?: number
            text?: string
          }
          if (!parsed.label?.startsWith('平台商品图片学习资料：') || !parsed.text) return []
          data = JSON.parse(parsed.text) as typeof data
          const image = data.image
          if (
            !image ||
            typeof image.position !== 'number' ||
            !Number.isSafeInteger(image.position) ||
            !image.group
          )
            return []
          const refMatches = (version: KnowledgeVersion | null | undefined, approved: boolean) =>
            !!version &&
            version.modelEvidence?.kind === 'pdd-image-description' &&
            version.modelEvidence.imagePath === image.image_path &&
            version.modelEvidence.imageAssetId === image.assetId &&
            version.sourceRefs.some(
              (ref) => ref.sourceId === source.id && ref.revision === parsed.revision,
            ) &&
            (!approved || version.modelEvidence.description === version.answer)
          const approved = entries.find((entry) => refMatches(entry.approved, true))?.approved
          const pending = !approved && entries.some((entry) => refMatches(entry.draft, false))
          const status: NonNullable<
            KnowledgeProductCard['sourceSummary']['imageTraining']
          >[number]['status'] = approved
            ? '已审核'
            : pending
              ? '待审核'
              : image.download_status === 'failed'
                ? '下载失败'
                : image.group === 'unknown'
                  ? '分组未知'
                  : '暂未进行AI训练'
          return [
            {
              sourceId: source.id,
              sourceRevision: parsed.revision ?? 1,
              assetId: image.assetId ?? null,
              imagePath: image.image_path ?? null,
              status,
              description: approved?.answer ?? '暂未进行AI训练',
              group: image.group,
              position: image.position,
              ...(image.skuId ? { skuId: image.skuId } : {}),
            },
          ]
        } catch {
          return []
        }
      })
      return {
        canonical,
        binding,
        displayTitle: binding.title || canonical.title,
        summary: summary || '',
        copyLength: copySource?.copyLength ?? 0,
        imageAssetIds,
        productSummary: this.productSummary(binding),
        sources: sources.length,
        approved: knowledge.approved,
        drafts: knowledge.drafts,
        sharedAcrossStores: Boolean(row.shared),
        sourceSummary: {
          count: sources.length,
          kinds: [...new Set(sources.map((source) => source.kind))],
          thumbnailAssetId: imageAssetIds[0] ?? null,
          imageTraining,
        },
      }
    })
    return { items, total, revision: this.revision }
  }
  listCanonicals(input: KnowledgePageInput = {}) {
    const page = knowledgePageSchema.parse(input),
      search = page.search?.toLowerCase() ?? ''
    const where =
      "NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='removed-canonical:'||canonical.id AND m.value='1') AND (?='' OR instr(lower(json_extract(body,'$.title')||' '||json_extract(body,'$.code')),?)>0)"
    const total = (
      this.db
        .prepare(`SELECT COUNT(*) AS count FROM canonical WHERE ${where}`)
        .get(search, search) as { count: number }
    ).count
    const rows = this.db
      .prepare(
        `SELECT c.body,
        (SELECT a.id FROM bindings b
          JOIN sources s ON s.binding_id=b.id
          JOIN json_each(s.body,'$.assetIds') ref
          JOIN assets a ON a.id=ref.value
          WHERE b.canonical_id=c.id AND b.active=1
            AND json_extract(s.body,'$.kind')='platform'
            AND COALESCE(json_extract(s.body,'$.removed'),0)=0
            AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||s.id AND m.value='1')
            AND json_extract(a.body,'$.mimeType') IN ('image/png','image/jpeg','image/gif','image/webp')
            AND json_extract(a.body,'$.size') BETWEEN 1 AND 20000000
          ORDER BY (b.sku_id='') DESC,
            CASE json_extract(s.body,'$.label')
              WHEN '平台图片资料' THEN 0 WHEN '平台目录快照' THEN 1 ELSE 2 END,
            b.rowid,s.rowid,ref.key LIMIT 1
        ) AS thumbnailAssetId
        FROM (SELECT id,body FROM canonical WHERE ${where} ORDER BY rowid LIMIT ? OFFSET ?) c`,
      )
      .all(search, search, page.limit, page.offset) as {
      body: string
      thumbnailAssetId: string | null
    }[]
    return {
      items: rows.map(({ body, thumbnailAssetId }) => ({
        ...(JSON.parse(body) as CanonicalProduct),
        ...(thumbnailAssetId ? { thumbnailAssetId } : {}),
      })),
      total,
      revision: this.revision,
    }
  }
  listEntries(input: KnowledgePageInput & { status?: KnowledgeEntry['status'] } = {}) {
    const { status, ...page } = input
    const bindings = this.listBindings()
    const result = this.page(
      this.rows<KnowledgeEntry>('entries').filter(
        (entry) =>
          (status ? entry.status === status : entry.status !== 'withdrawn') &&
          (status !== 'draft' || !isShopPolicyEntry(entry)) &&
          (!page.storeId || this.scopeIncludesStore(entry.draft.scope, page.storeId, bindings)) &&
          (!page.search ||
            [entry.draft.question, entry.draft.answer].join(' ').includes(page.search)),
      ),
      page,
    )
    if (status === 'draft' && page.storeId) {
      const localBindings = bindings.filter((binding) => binding.storeId === page.storeId)
      const picture = this.db.prepare(`SELECT a.id FROM bindings b
        JOIN sources s ON s.binding_id=b.id JOIN json_each(s.body,'$.assetIds') ref JOIN assets a ON a.id=ref.value
        WHERE b.store_id=? AND b.product_id=? AND b.active=1 AND (b.id=? OR json_extract(b.body,'$.skuId')='')
          AND COALESCE(json_extract(s.body,'$.removed'),0)=0
          AND NOT EXISTS(SELECT 1 FROM metadata m WHERE m.key='cleared-source:'||s.id AND m.value='1')
          AND json_extract(a.body,'$.mimeType') IN ('image/png','image/jpeg','image/gif','image/webp')
          AND json_extract(a.body,'$.size') BETWEEN 1 AND 20000000
        ORDER BY (b.id=?) DESC, CASE json_extract(s.body,'$.label') WHEN ? THEN 0 WHEN '平台图片资料' THEN 1 WHEN '平台目录快照' THEN 2 ELSE 3 END, s.rowid, ref.key LIMIT 1`)
      const thumbnails = new Map<string, string | undefined>()
      function thumbnail(productId: string, bindingId: string) {
        if (!thumbnails.has(bindingId)) {
          const row = picture.get(
            page.storeId!,
            productId,
            bindingId,
            bindingId,
            KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL,
          ) as { id: string } | undefined
          thumbnails.set(bindingId, row?.id)
        }
        return thumbnails.get(bindingId)
      }
      result.items = result.items.map((entry) => {
        const scope = entry.draft.scope
        if (scope.kind !== 'canonical' && scope.kind !== 'binding') return entry
        const reviewProducts = localBindings
          .filter((binding) =>
            scope.kind === 'canonical'
              ? binding.canonicalId === scope.canonicalId
              : binding.id === scope.bindingId,
          )
          .map(({ id, title, productId, skuId, canonicalId }) => ({
            id,
            thumbnailAssetId: thumbnail(productId, id),
            title: title || this.getCanonical(canonicalId)?.title || '',
            productId,
            skuId,
          }))
        return { ...entry, reviewProducts }
      })
    }
    return result
  }
  private scopeIncludesStore(
    scope: KnowledgeVersion['scope'],
    storeId: string,
    bindings = this.listBindings(),
  ) {
    if (this.getMetadata(`removed-store:${storeId}`) === '1') return false
    if (scope.kind === 'template') return scope.storeIds.includes(storeId)
    if (scope.kind === 'store') return scope.storeId === storeId
    return bindings.some(
      (binding) =>
        binding.storeId === storeId &&
        (scope.kind === 'canonical'
          ? binding.canonicalId === scope.canonicalId
          : binding.id === scope.bindingId),
    )
  }
  summary(storeId?: string) {
    return {
      revision: this.revision,
      products: this.listBindings().filter((binding) => !storeId || binding.storeId === storeId)
        .length,
      entries: this.rows<KnowledgeEntry>('entries').filter(
        (entry) =>
          entry.status !== 'withdrawn' &&
          (!storeId || this.scopeIncludesStore(entry.draft.scope, storeId)),
      ).length,
      pending: this.listEntries({ storeId, status: 'draft', limit: 1 }).total,
      jobs: this.listJobs({ storeId, limit: 1 }).total,
      // The header badge is actionable work only; history remains queryable by explicit status.
      misses: this.listMisses({ storeId, status: 'open', limit: 1 }).total,
      readOnly: this.readOnly,
      migration: this.getMigrationState(),
    }
  }
  detail(canonicalId: string, storeId?: string) {
    const bindings = this.listBindings(canonicalId).filter((b) => !storeId || b.storeId === storeId)
    const entries = this.rows<KnowledgeEntry>('entries').filter(
      (e) =>
        e.status !== 'withdrawn' &&
        (e.draft.scope.kind === 'canonical'
          ? e.draft.scope.canonicalId === canonicalId
          : e.draft.scope.kind === 'binding' &&
            bindings.some(
              (b) => b.id === (e.draft.scope.kind === 'binding' ? e.draft.scope.bindingId : ''),
            )),
    )
    const dependencies = new Set(
      entries
        .flatMap((e) => [e.draft, ...(e.approved ? [e.approved] : [])])
        .flatMap((version) => version.sourceRefs.map((ref) => ref.sourceId)),
    )
    return {
      canonical: this.getCanonical(canonicalId),
      bindings,
      entries,
      sources: this.listSources().filter(
        (s) => bindings.some((b) => b.id === s.bindingId) || dependencies.has(s.id),
      ),
    }
  }
  getSettings(): KnowledgeSettings {
    return knowledgeSettingsSchema.parse(JSON.parse(this.getMetadata('settings') ?? '{}'))
  }
  saveSettings(input: Partial<z.input<typeof knowledgeSettingsSchema>>) {
    return this.transaction(() => {
      const settings = knowledgeSettingsSchema.parse({ ...this.getSettings(), ...input })
      this.setMetadata('settings', JSON.stringify(settings))
      return settings
    })
  }
  createJob(input: Pick<KnowledgeJob, 'kind' | 'storeId' | 'payload'>): KnowledgeJob {
    return this.transaction(() => {
      const parsed = z
        .object({
          kind: z.enum(['collect', 'learn', 'daily-check', 'import']),
          storeId: z.string().min(1).max(200),
          payload: z.record(z.string(), z.unknown()),
        })
        .strict()
        .parse(input)
      this.assertStoreWritable(parsed.storeId)
      return this.put('jobs', {
        ...parsed,
        id: randomUUID(),
        revision: 1,
        status: 'queued',
        checkpoint: {},
        progress: { completed: 0, total: null },
        error: '',
        createdAt: this.now(),
        updatedAt: this.now(),
      } satisfies KnowledgeJob)
    })
  }
  getJob(id: string) {
    return this.row<KnowledgeJob>('jobs', id)
  }
  updateJob(
    id: string,
    input: {
      expectedRevision: number
      status?: KnowledgeJob['status']
      checkpoint?: Record<string, unknown>
      progress?: KnowledgeJob['progress']
      error?: string
    },
  ) {
    return this.transaction(() => {
      const old = this.getJob(id)
      this.expectRevision(old, input.expectedRevision, id)
      this.assertStoreWritable(old!.storeId)
      const changes = z
        .object({
          expectedRevision: z.number().int().positive(),
          status: z
            .enum([
              'queued',
              'running',
              'paused',
              'needs-confirmation',
              'succeeded',
              'failed',
              'cancelled',
            ])
            .optional(),
          checkpoint: z.record(z.string(), z.unknown()).optional(),
          progress: z
            .object({
              completed: z.number().int().nonnegative(),
              total: z.number().int().nonnegative().nullable(),
            })
            .optional(),
          error: z.string().max(4000).optional(),
        })
        .strict()
        .parse(input)
      const patch: Partial<typeof changes> = { ...changes }
      delete patch.expectedRevision
      return this.put('jobs', {
        ...old!,
        ...patch,
        revision: old!.revision + 1,
        updatedAt: this.now(),
      })
    })
  }
  hasUnfinishedDailyCheck(storeId: string) {
    return Boolean(
      this.db
        .prepare(
          "SELECT id FROM jobs WHERE json_extract(body,'$.storeId')=? AND json_extract(body,'$.kind')='daily-check' AND json_extract(body,'$.status') NOT IN ('succeeded','cancelled') LIMIT 1",
        )
        .get(storeId),
    )
  }
  listJobs(input: KnowledgePageInput = {}) {
    return this.page(
      this.rows<KnowledgeJob>('jobs')
        .filter((job) => !input.storeId || job.storeId === input.storeId)
        .reverse()
        .sort(
          (a, b) => Number(isRecoverableKnowledgeJob(b)) - Number(isRecoverableKnowledgeJob(a)),
        ),
      input,
    )
  }
  recordMiss(input: {
    storeId: string
    productId?: string
    skuId?: string
    question: string
    conversationId?: string
    reason?: KnowledgeMiss['reason']
    context?: KnowledgeMiss['context']
  }): KnowledgeMiss {
    return this.transaction(() => {
      const parsed = z
        .object({
          storeId: z.string().min(1).max(200),
          productId: z.string().max(200).default(''),
          skuId: z.string().max(200).default(''),
          question: z.string().trim().min(1).max(10000),
          conversationId: z.string().max(200).optional(),
          reason: z
            .enum([
              'unknown-product',
              'expired-field',
              'no-eligible-knowledge',
              'live-stock-unavailable',
            ])
            .optional(),
          context: z
            .array(z.object({ from: z.string().max(20), content: z.string().max(600) }).strict())
            .max(6)
            .optional(),
        })
        .strict()
        .parse(input)
      this.assertStoreWritable(parsed.storeId)
      const id = this.missQuestionId(parsed, parsed.question)
      const old = this.row<KnowledgeMiss>('misses', id)
      return this.put('misses', {
        id,
        storeId: parsed.storeId,
        productId: parsed.productId,
        skuId: parsed.skuId,
        question: parsed.question,
        reason: parsed.reason ?? old?.reason,
        source: 'reception',
        context: parsed.context ?? old?.context ?? [],
        count: (old?.count ?? 0) + 1,
        conversationIds: [
          ...new Set([
            ...(old?.conversationIds ?? []),
            ...(parsed.conversationId ? [parsed.conversationId] : []),
          ]),
        ].slice(-100),
        status: 'open',
        firstSeenAt: old?.firstSeenAt ?? this.now(),
        lastSeenAt: this.now(),
      })
    })
  }
  private missQuestionId(
    scope: { storeId: string; productId?: string; skuId?: string },
    question: string,
  ) {
    return hash(
      JSON.stringify([
        scope.storeId,
        scope.productId || '',
        scope.skuId || '',
        question
          .normalize('NFKC')
          .toLowerCase()
          .replace(/[\s\p{P}]+/gu, ''),
      ]),
    )
  }
  findMissForQuestion(
    scope: { storeId: string; productId?: string; skuId?: string },
    question: string,
  ) {
    return this.getMiss(this.missQuestionId(scope, question))
  }
  getMiss(id: string) {
    return this.row<KnowledgeMiss>('misses', id)
  }
  updateMiss(id: string, status: KnowledgeMiss['status']) {
    return this.transaction(() => {
      const old = this.row<KnowledgeMiss>('misses', id)
      if (!old) throw Error('问题不存在')
      return this.put('misses', {
        ...old,
        status: z.enum(['open', 'resolved', 'ignored']).parse(status),
      })
    })
  }
  listMisses(input: KnowledgeMissPageInput = {}) {
    const { status, ...pageInput } = input
    const page = knowledgePageSchema.parse(pageInput),
      search = page.search?.toLocaleLowerCase() ?? ''
    return this.page(
      this.rows<KnowledgeMiss>('misses')
        .filter(
          (miss) =>
            (!page.storeId || miss.storeId === page.storeId) &&
            (!status || miss.status === status) &&
            (!search || miss.question.toLocaleLowerCase().includes(search)),
        )
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt),
      page,
    )
  }
  createBackup(
    destination: string,
    scope?: { canonicalId?: string; storeId?: string },
  ): KnowledgeBackupManifest & { directory: string } {
    this.assertOpen()
    if (scope?.canonicalId && scope.storeId) throw Error('备份不能同时选择店铺和共享商品')
    const directory = join(destination, `knowledge-${this.now()}-${randomUUID()}`)
    mkdirSync(directory, { recursive: true })
    const database = join(directory, 'knowledge.sqlite')
    createKnowledgeSnapshot(this.db, database)
    const snapshot = new DatabaseSync(toNamespacedPath(database))
    let scoped: KnowledgeBackupManifest['scope'], snapshotAssets: KnowledgeAsset[]
    let backupVersion: KnowledgeBackupManifest['version'] = 1
    try {
      if (scope?.storeId) scoped = pruneToStore(snapshot, scope.storeId)
      else if (scope?.canonicalId) scoped = pruneToFamily(snapshot, scope.canonicalId)
      backupVersion = productPackageBackupVersion(snapshot)
      snapshotAssets = (
        snapshot.prepare('SELECT body FROM assets').all() as { body: string }[]
      ).map((row) => JSON.parse(String(row.body)) as KnowledgeAsset)
    } finally {
      snapshot.close()
    }
    const files: KnowledgeBackupManifest['files'] = []
    const add = (path: string) => {
      const bytes = readFileSync(join(directory, path))
      files.push({ path, sha256: hash(bytes), size: bytes.length })
    }
    add('knowledge.sqlite')
    // A store restore can retain both the original and an isolated clone of identical bytes.
    // The archive is content-addressed, so the file and manifest entry are written once.
    for (const asset of new Map(snapshotAssets.map((asset) => [asset.sha256, asset])).values()) {
      const bytes = this.readAsset(asset.id)
      mkdirSync(join(directory, 'assets'), { recursive: true })
      writeFileSync(join(directory, 'assets', asset.sha256), bytes, { flag: 'wx', mode: 0o600 })
      add(`assets/${asset.sha256}`)
    }
    const manifest: KnowledgeBackupManifest = {
      version: backupVersion,
      createdAt: this.now(),
      revision: this.revision,
      ...(scoped ? { scope: scoped } : {}),
      files,
    }
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2))
    if (!this.readOnly) this.setMetadata('lastBackupDirectory', directory)
    return { ...manifest, directory }
  }
  getLastBackupDirectory() {
    return this.getMetadata('lastBackupDirectory')
  }
  /** Internal main-process staging operation; deliberately absent from the public command schema. */
  clearBackupCopy(scope: KnowledgeClearScope) {
    this.transaction(() => clearKnowledgeCopy(this.db, scope, this.now()))
  }
  query(query: KnowledgeQuery) {
    query = knowledgeQuerySchema.parse(query)
    switch (query.type) {
      case 'canonicals':
        return this.listCanonicals(query.page)
      case 'summary':
        return this.summary(query.storeId)
      case 'products':
        return this.listProducts(query.page)
      case 'detail':
        return this.detail(query.canonicalId, query.storeId)
      case 'entries':
        return this.listEntries({ ...query.page, status: query.status })
      case 'resolve':
        return this.resolveKnowledge(query.input)
      case 'jobs':
        return this.listJobs(query.page)
      case 'misses':
        return this.listMisses(query.page)
      case 'settings':
        return this.getSettings()
    }
  }
  private assertKnowledgeEditable(id?: string) {
    const entry = id && this.getEntry(id)
    if (
      entry &&
      (isShopPolicyEntry(entry) ||
        this.entryVersions(entry.id).some(({ version }) => version.origin === 'setup'))
    )
      throw Error('基础设置问答受保护，请在知识库的「通用问答」中编辑。')
  }
  execute(command: KnowledgeCommand) {
    command = knowledgeCommandSchema.parse(command)
    if (command.type === 'save-draft') {
      if (command.draft.origin === 'setup') throw Error('此问答只能由基础设置生成。')
      this.assertKnowledgeEditable(command.draft.id)
    }
    if (command.type === 'publish') this.assertKnowledgeEditable(command.review.entryId)
    if (command.type === 'withdraw') this.assertKnowledgeEditable(command.entryId)
    switch (command.type) {
      case 'save-canonical':
        return this.saveCanonical(command.canonical)
      case 'bind-product':
        return this.bindProduct(command.binding)
      case 'update-miss':
        return this.updateMiss(command.missId, command.status)
      case 'edit-setup-answer': {
        const { entryId, storeId, expectedRevision, ...content } = command.edit
        return this.transaction(() => {
          const entry = this.getEntry(entryId)
          const approved = entry?.approved
          if (
            !entry ||
            entry.status !== 'approved' ||
            approved?.origin !== 'setup' ||
            approved.scope.kind !== 'store' ||
            approved.scope.storeId !== storeId ||
            entry.draft.scope.kind !== 'store' ||
            entry.draft.scope.storeId !== storeId
          )
            throw Error('基础设置问答已变化，请刷新后重试')
          const saved = this.saveDraft({
            ...content,
            id: entryId,
            expectedRevision,
            scope: approved.scope,
            answer: approved.answer,
            origin: 'setup',
            conflictKey: approved.conflictKey,
          })
          return this.publishReviewed(
            { entryId, expectedDraftRevision: saved.revision, expectedSourceRevisions: {} },
            'shop-policy-edit',
          )
        })
      }
      case 'save-draft':
        return this.saveDraft(command.draft)
      case 'publish':
        return this.publish(command.review)
      case 'withdraw':
        return this.withdraw(command.entryId, command.expectedRevision)
      case 'delete-entry':
        return this.deleteEntry(command.entryId, command.expectedRevision)
      case 'unlink':
        return this.unlinkBinding(command.bindingId, command.expectedRevision)
      case 'save-settings':
        return this.saveSettings(command.settings)
      case 'cancel-job':
        return this.updateJob(command.jobId, {
          expectedRevision: command.expectedRevision,
          status: 'cancelled',
        })
    }
  }
  dispose() {
    if (!this.closed) {
      this.db.close()
      this.closed = true
      unregisterKnowledgeWriter(this.options.directory)
    }
  }
}
