import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Conversation } from '../src/shared/contracts/backend'
import type { KnowledgeCitation } from '../src/shared/contracts/knowledge'
import { QcEvidenceArchive } from '../electron/qc-evidence'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
it('仅在同店同买家批准且已发送的消息上存档，保留当时资料，支持删除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qc-evidence-'))
  dirs.push(dir)
  const repo = new QcEvidenceArchive(dir),
    ts = Date.now()
  const proposal = { storeId: 's', uid: 'u', text: '好', traceId: 'trace' }
  const cite = {
    entryId: 'e',
    entryRevision: 4,
    question: '问题',
    answer: '旧答案',
    context: { storeId: 's' },
  } as KnowledgeCitation
  const row: Conversation = {
    storeId: 's',
    uid: 'u',
    name: '顾客',
    status: '',
    messages: [{ from: 'seller', ts, content: '好', msgId: 'm' }],
  }
  const sent = { ...proposal, type: 'reply:sent', ts, msgId: 'm' }
  repo.approve(proposal, [cite], { productId: 'p', title: '商品' })
  repo.observe({ ...sent, type: 'reply:review-result', ok: false })
  repo.observe(sent)
  expect(repo.attach([row])[0].messages[0].qcEvidence).toBeUndefined()
  repo.approve(proposal, [cite])
  repo.observe({ ...sent, text: '其他文本' })
  expect(repo.attach([row])[0].messages[0].qcEvidence).toBeUndefined()
  repo.approve(proposal, [cite])
  repo.observe({ ...sent, type: 'reply:review-result', ok: true })
  repo.observe(sent)
  cite.answer = '修改后'
  const disk = new QcEvidenceArchive(dir)
  expect(disk.attach([row])[0].messages[0].qcEvidence?.citations[0]).toMatchObject({
    version: 4,
    answer: '旧答案',
  })
  expect(disk.attach([{ ...row, storeId: 'other' }])[0].messages[0].qcEvidence).toBeUndefined()
  disk.removeStore('s')
  expect(new QcEvidenceArchive(dir).attach([row])[0].messages[0].qcEvidence).toBeUndefined()
})
