// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, copyFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { knowledgeRequire } from '../electron/knowledge/node-loader'
import { legacySourceSchema } from '../electron/knowledge/storage'
import { exportKnowledge } from '../electron/knowledge/export'
const { DatabaseSync } = knowledgeRequire('node:sqlite') as typeof import('node:sqlite')
const disposals: (() => void)[] = []
afterEach(() => {
  for (const close of disposals.splice(0).reverse()) close()
})

function seed() {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-three-databases-'))
  disposals.push(() => rmSync(root, { recursive: true, force: true }))
  const directory = join(root, 'seed')
  const repo = createKnowledgeRepository({ directory, workspaceId: 'seed' })
  disposals.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '测试商品' })
  const binding = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 'shop',
    productId: 'product',
  })
  const base = {
    kind: 'platform' as const,
    storeId: 'shop',
    bindingId: binding.id,
    label: '商品资料',
    text: JSON.stringify({
      productId: 'product',
      title: '测试商品',
      merchantCode: '',
      description: '',
      attributes: [],
      images: [],
      skus: [],
      capturedAt: 100,
      sourceUrl: 'https://example.com/product',
      detailStatus: 'complete',
    }),
  }
  const current = repo.saveSource(base)
  const other = repo.saveSource({ ...base, label: '图片说明', text: '图片原料' })
  const old = repo.saveSource({ ...base, label: '历史资料', text: '旧原料' })
  const history = repo.saveSource({
    ...base,
    label: old.label,
    text: old.text,
    id: old.id,
    expectedRevision: old.revision,
    removed: true,
  })
  const draft = repo.saveDraft({
    scope: { kind: 'binding', bindingId: binding.id },
    question: '商品资料',
    answer: '测试商品',
    sourceRefs: [{ sourceId: current.id, revision: 1 }],
  })
  repo.publish({
    entryId: draft.id,
    expectedDraftRevision: draft.revision,
    expectedSourceRevisions: { [current.id]: 1 },
  })
  return { root, directory, repo, base, current, other, history, draft }
}

function counts(directory: string) {
  return ['knowledge.sqlite', 'knowledge-materials.sqlite', 'knowledge-history.sqlite'].map(
    (file, index) => {
      const db = new DatabaseSync(join(directory, file), { readOnly: true })
      try {
        return Number(
          (
            db
              .prepare(
                `SELECT count(*) AS n FROM ${['current_sources', 'material_sources', 'archived_sources'][index]}`,
              )
              .get() as { n: number }
          ).n,
        )
      } finally {
        db.close()
      }
    },
  )
}

it('从兼容单库迁移到三个物理文件，保留原文、顺序、审核与历史版本，并可重复打开', () => {
  const f = seed()
  const backup = f.repo.createBackup(join(f.root, 'backups'))
  const original = f.repo.listSources()
  const directory = join(f.root, 'legacy')
  mkdirSync(directory)
  copyFileSync(join(backup.directory, 'knowledge.sqlite'), join(directory, 'knowledge.sqlite'))
  for (let pass = 0; pass < 2; pass++) {
    const repo = createKnowledgeRepository({ directory, workspaceId: 'migrated' })
    try {
      expect(counts(directory)).toEqual([1, 1, 1])
      expect(repo.listSources()).toEqual(original)
      expect(repo.sourceVersions(f.history.id)).toHaveLength(2)
      expect(repo.getEntry(f.draft.id)?.approved?.sourceRefs).toEqual([
        { sourceId: f.current.id, revision: 1 },
      ])
      expect(
        repo.resolveKnowledge({ storeId: 'shop', productId: 'product', query: '商品' }).citations,
      ).toHaveLength(1)
    } finally {
      repo.dispose()
    }
  }
})

it('来源跨库移动发生错误时一起回滚，成功移除后保留原ID、版本和来源顺序', () => {
  const f = seed()
  const order = f.repo.listSources().map((s) => s.id)
  expect(() =>
    f.repo.transaction(() => {
      f.repo.saveSource({ ...f.base, id: f.current.id, expectedRevision: 1, removed: true })
      throw Error('模拟事务失败')
    }),
  ).toThrow('模拟事务失败')
  expect(counts(f.directory)).toEqual([1, 1, 1])
  expect(f.repo.getSource(f.current.id)).toEqual(f.current)
  expect(f.repo.getEntry(f.draft.id)?.approved).not.toBeNull()
  f.repo.saveSource({ ...f.base, id: f.current.id, expectedRevision: 1, removed: true })
  expect(counts(f.directory)).toEqual([0, 1, 2])
  expect(f.repo.listSources().map((s) => s.id)).toEqual(order)
  expect(f.repo.sourceVersions(f.current.id)).toHaveLength(2)
  expect(f.repo.getEntry(f.draft.id)?.approved).toBeNull()
})

it('三个导出分组分别匹配物理资料区，辅助文件缺失时明确拒绝启动', () => {
  const f = seed()
  for (const [format, id] of [
    ['source-current-json', f.current.id],
    ['source-materials-json', f.other.id],
    ['source-history-json', f.history.id],
  ] as const) {
    const result = exportKnowledge(f.repo, { storeId: 'shop', format })
    expect(JSON.parse(result.text)).toEqual([f.repo.getSource(id)])
  }
  f.repo.dispose()
  renameSync(join(f.directory, 'knowledge-materials.sqlite'), join(f.directory, 'held.sqlite'))
  expect(() =>
    createKnowledgeRepository({ directory: f.directory, workspaceId: 'missing' }),
  ).toThrow('分库文件缺失')
})

it('迁移复制中途失败时原单库回滚，再次启动可完成迁移', () => {
  const f = seed()
  const backup = f.repo.createBackup(join(f.root, 'backups'))
  const directory = join(f.root, 'interrupted')
  mkdirSync(directory)
  copyFileSync(join(backup.directory, 'knowledge.sqlite'), join(directory, 'knowledge.sqlite'))
  const original = DatabaseSync.prototype.exec
  const fault = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
    this: import('node:sqlite').DatabaseSync,
    sql: string,
  ) {
    if (sql.includes('DROP TABLE main.source_versions')) throw Error('模拟迁移中断')
    return original.call(this, sql)
  })
  try {
    expect(() => createKnowledgeRepository({ directory, workspaceId: 'failed' })).toThrow(
      '模拟迁移中断',
    )
  } finally {
    fault.mockRestore()
  }
  const db = new DatabaseSync(join(directory, 'knowledge.sqlite'), { readOnly: true })
  try {
    expect(db.prepare('SELECT count(*) AS n FROM sources').get()).toMatchObject({ n: 3 })
  } finally {
    db.close()
  }
  const migrated = createKnowledgeRepository({ directory, workspaceId: 'retry' })
  try {
    expect(counts(directory)).toEqual([1, 1, 1])
    expect(migrated.listSources()).toEqual(f.repo.listSources())
  } finally {
    migrated.dispose()
  }
})

it('backs up a split store with legacy source tables and history in both databases', () => {
  const f = seed()
  const db = new DatabaseSync(join(f.directory, 'knowledge.sqlite'))
  try {
    db.exec(legacySourceSchema)
    db.prepare('ATTACH DATABASE ? AS history').run(join(f.directory, 'knowledge-history.sqlite'))
    db.exec('INSERT INTO main.source_versions SELECT * FROM history.source_versions')
    db.prepare('DELETE FROM history.source_versions WHERE id=?').run(f.current.id)
  } finally {
    db.close()
  }
  const backup = f.repo.createBackup(join(f.root, 'backups'), { storeId: 'shop' })
  const snapshot = new DatabaseSync(join(backup.directory, 'knowledge.sqlite'), { readOnly: true })
  try {
    expect(snapshot.prepare('SELECT id FROM sources WHERE id=?').get(f.current.id)).toBeTruthy()
    expect(
      snapshot.prepare('SELECT id FROM source_versions WHERE id=?').all(f.current.id),
    ).toHaveLength(1)
    expect(
      snapshot.prepare('SELECT id FROM source_versions WHERE id=?').all(f.history.id),
    ).toHaveLength(2)
  } finally {
    snapshot.close()
  }
})
