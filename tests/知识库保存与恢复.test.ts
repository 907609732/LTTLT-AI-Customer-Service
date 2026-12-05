// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { restoreKnowledgeBackup } from '../electron/knowledge/backup'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import type { KnowledgeVersion } from '../src/shared/contracts/knowledge'

let root: string
let repository: ReturnType<typeof createKnowledgeRepository>
beforeEach(() => {
  mkdirSync('.local/test', { recursive: true })
  root = mkdtempSync(join('.local', 'test', 'knowledge-regression-'))
  reopen()
})
afterEach(() => {
  repository.dispose()
  rmSync(root, { recursive: true, force: true })
})

function reopen() {
  repository = createKnowledgeRepository({
    directory: join(root, 'live'),
    workspaceId: 'isolated-knowledge',
  })
}

function save(storeId: string, answer: string, previous?: KnowledgeVersion) {
  return repository.saveDraft({
    ...(previous ? { id: previous.id, expectedRevision: previous.revision } : {}),
    scope: { kind: 'store', storeId },
    question: '何时发货？',
    answer,
  })
}

it('草稿重开后保留，发布快照与后续草稿独立，旧版本不能覆盖新草稿', () => {
  const first = save('shop-a', '今天发货')
  repository.dispose()
  reopen()
  expect(repository.getEntry(first.id)?.draft.answer).toBe('今天发货')
  expect(repository.getEntry(first.id)?.approved).toBeNull()
  repository.publish({
    entryId: first.id,
    expectedDraftRevision: first.revision,
    expectedSourceRevisions: {},
  })
  save('shop-a', '明天发货', repository.getEntry(first.id)!.draft)
  expect(() => save('shop-a', '覆盖新草稿', first)).toThrow()
  expect(repository.getEntry(first.id)).toMatchObject({
    draft: { answer: '明天发货' },
    approved: { answer: '今天发货' },
  })
})

it('恢复甲店备份保留乙店之后保存的同名问答', () => {
  const a = save('shop-a', '甲店旧答案')
  const b = save('shop-b', '乙店旧答案')
  const backup = repository.createBackup(join(root, 'backup'), { storeId: 'shop-a' })
  save('shop-a', '甲店新答案', a)
  save('shop-b', '乙店新答案', b)
  repository.dispose()
  try {
    restoreKnowledgeBackup({ directory: join(root, 'live'), backupDirectory: backup.directory })
  } finally {
    reopen()
  }
  expect(
    repository.listEntries({ storeId: 'shop-a' }).items.map((entry) => entry.draft.answer),
  ).toEqual(['甲店旧答案'])
  expect(
    repository.listEntries({ storeId: 'shop-b' }).items.map((entry) => entry.draft.answer),
  ).toEqual(['乙店新答案'])
})

it('备份数据库校验失败时保留现有资料', () => {
  const original = save('shop-a', '备份前答案')
  const backup = repository.createBackup(join(root, 'backup'))
  save('shop-a', '需要保留的当前答案', original)
  repository.dispose()
  writeFileSync(join(backup.directory, 'knowledge.sqlite'), 'damaged fixture')
  try {
    expect(() =>
      restoreKnowledgeBackup({ directory: join(root, 'live'), backupDirectory: backup.directory }),
    ).toThrow(/校验|备份/)
  } finally {
    reopen()
  }
  expect(repository.getEntry(original.id)?.draft.answer).toBe('需要保留的当前答案')
})

it('全库恢复能重新读取备份时的附件并回滚后续草稿', () => {
  const original = save('shop-a', '备份时的答案')
  const image = repository.addAsset(Buffer.from('模拟附件'), {
    name: 'fixture.png',
    mimeType: 'image/png',
  })
  const backup = repository.createBackup(join(root, 'backup'))
  save('shop-a', '备份后的草稿', original)
  const extra = repository.addAsset(Buffer.from('备份后的附件'), {
    name: 'extra.png',
    mimeType: 'image/png',
  })
  repository.dispose()
  try {
    restoreKnowledgeBackup({ directory: join(root, 'live'), backupDirectory: backup.directory })
  } finally {
    reopen()
  }

  expect(repository.getEntry(original.id)?.draft.answer).toBe('备份时的答案')
  expect(Buffer.from(repository.readAsset(image.id)).toString()).toBe('模拟附件')
  expect(() => repository.readAsset(extra.id)).toThrow()
})
