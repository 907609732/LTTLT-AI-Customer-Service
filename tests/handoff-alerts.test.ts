import { coreTempRoot } from './helpers/core-temp'
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { HandoffAlerts } from '../electron/handoff-alerts'
import type { Conversation } from '../src/shared/contracts/backend'

const dirs: string[] = []
function fixture() {
  const dir = mkdtempSync(path.join(coreTempRoot(), 'lingtu-alerts-'))
  dirs.push(dir)
  const a: Conversation = {
    storeId: 'shop',
    uid: 'one',
    name: '同名',
    status: 'handoff',
    messages: [{ from: 'buyer', content: '价格？', ts: 10, msgId: 'q' }],
  }
  const b: Conversation = { ...a, uid: 'two', messages: [...a.messages] }
  return { dir, a, b, queue: new HandoffAlerts(dir, () => 100) }
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
it('接手、选中、发送不明和恢复 AI 均不算回复，同名会话的真实回执按 ID 独立归档', () => {
  const { a, b, queue, dir } = fixture()
  queue.sync([a, b])
  a.handoffAcceptedAt = 101
  a.status = 'pending'
  queue.sync([a, b], { type: 'reply:failed', storeId: a.storeId, uid: a.uid })
  expect(queue.status(a)).toBe('pending')
  const restored = new HandoffAlerts(dir, () => 110)
  restored.sync([a, b], { type: 'reply:sent', storeId: a.storeId, uid: a.uid, ts: 105 })
  expect(restored.status(a)).toBe('replied')
  expect(restored.status(b)).toBe('pending')
  restored.sync([a], { type: 'reply:transfer', storeId: a.storeId, uid: a.uid })
  expect(restored.status(a)).toBe('pending')
})
it('平台已出现的卖家消息可结单，重启补读时忽略旧消息与系统提示', () => {
  const { a, dir, queue } = fixture()
  a.messages[0]!.msgId = 'xy:one:19:49#7'
  queue.sync([a])
  a.messages.push({ from: 'seller', content: '历史', ts: 20, msgId: 'xy:one:18:30#1' })
  queue.sync([a])
  expect(queue.status(a)).toBe('pending')
  a.messages.push(
    { from: 'seller', content: '实际回复', ts: 45, msgId: 'xy:one:19:49#8' },
    { from: 'system', content: '已读', ts: 112 },
  )
  const restored = new HandoffAlerts(dir, () => 120)
  restored.sync([a])
  expect(restored.status(a)).toBe('replied')
  restored.sync([a])
  expect(restored.status(a)).toBe('replied')
  a.messages.push({ from: 'buyer', content: '另一个问题', ts: 125, msgId: 'next' })
  restored.sync([a])
  expect(restored.status(a)).toBe('pending')
})
it('从已知转人工时间回放历史，普通已回复不进入预警；损坏文件保留备份', () => {
  const { a, b, dir } = fixture()
  writeFileSync(path.join(dir, 'handoff-alerts-v1.json'), '{')
  const restored = new HandoffAlerts(dir, () => 120)
  a.status = b.status = 'replied'
  a.messages.push({ from: 'seller', content: '已答', ts: 55, msgId: 's' })
  restored.sync([a, b], undefined, (c) => (c.uid === a.uid ? 35 : undefined))
  expect(restored.status(a)).toBe('replied')
  expect(restored.status(b)).toBeUndefined()
  expect(readdirSync(dir).some((name) => name.includes('.backup-'))).toBe(true)
})
it('手动转回只清除该会话，重启不恢复旧预警，新一轮转人工仍提醒', () => {
  const { a, b, dir, queue } = fixture()
  queue.sync([a, b])
  queue.resume(a.storeId, a.uid)
  a.status = 'pending'
  const restored = new HandoffAlerts(dir, () => 120)
  restored.sync([a, b], undefined, () => 90)
  expect(restored.status(a)).toBeUndefined()
  expect(restored.status(b)).toBe('pending')
  a.status = 'handoff'
  restored.sync([a, b])
  expect(restored.status(a)).toBe('pending')
})

it.each(['reply:failed', 'reply:transfer'] as const)(
  'non-delivery event %s never marks other buyer replied',
  (type) => {
    const { a, b, queue } = fixture()
    queue.sync([a, b])
    queue.sync([a, b], { type, storeId: a.storeId, uid: a.uid })
    expect(queue.status(b)).toBe('pending')
    expect(queue.status(a)).not.toBe('replied')
  },
)
