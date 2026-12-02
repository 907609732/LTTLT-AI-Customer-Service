import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { QcReviewed } from '../electron/qc-reviewed'
import type { QualityRecord } from '../src/shared/contracts/backend'

it('按店铺保存已检标记，重复标记可重试，同会话追加消息保留已检', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lingtu-qc-'))
  const store = new QcReviewed(dir)
  const row: QualityRecord = {
    id: '1',
    storeId: 'a',
    uid: 'buyer',
    name: '',
    storeName: '',
    platform: '',
    status: 'problem',
    note: '',
    version: 2,
    updatedAt: 0,
    reviewedAt: 0,
    events: [],
  }
  const first = { msgId: 'abc', ts: 10 }
  const other = { ...row, storeId: 'b' }
  store.mark('a', [row, other], () => first)
  store.mark('a', [row], () => first)
  const restored = new QcReviewed(dir)
  expect(restored.seen(row, first)).toBe(true)
  expect(restored.seen(other, first)).toBe(false)
  expect(restored.seen({ ...row, version: 3 }, first)).toBe(true)
  expect(restored.seen(row, { msgId: 'new', ts: 20 })).toBe(false)
  expect(row.status).toBe('problem')
  restored.mark('a', [])
  expect(restored.seen(row, first)).toBe(false)
})

it('旧版标记按版本读取，单条查看不影响同店其他已检对话', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lingtu-qc-'))
  writeFileSync(join(dir, 'quality-reviewed.json'), JSON.stringify({ a: { '1': 2 } }))
  const store = new QcReviewed(dir)
  const row: QualityRecord = {
    id: '1',
    storeId: 'a',
    uid: 'b',
    name: '',
    storeName: '',
    platform: '',
    status: 'pending',
    note: '',
    version: 2,
    updatedAt: 0,
    reviewedAt: 0,
    events: [],
  }
  expect(store.seen(row, { ts: 10 })).toBe(true)
  expect(store.seen({ ...row, version: 3 }, { ts: 10 })).toBe(false)
  store.markOne({ ...row, id: '2' }, { ts: 20 })
  store.markOne(row, { ts: 10 })
  const saved = new QcReviewed(dir)
  expect(saved.seen({ ...row, version: 3 }, { ts: 10 })).toBe(true)
  expect(saved.seen({ ...row, id: '2' }, { ts: 20 })).toBe(true)
})
