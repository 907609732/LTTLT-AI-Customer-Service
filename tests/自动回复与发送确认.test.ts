// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { ReviewConsole, type SendProposal } from '../electron/review-console'
import { SendModeAuthorizations } from '../electron/send-mode-authorizations'
import { emptySnapshot } from '../src/shared/contracts/backend'
import type { StoreSendMode } from '../src/shared/contracts/review'

const cleanup: Array<() => void> = []
afterEach(() => cleanup.splice(0).forEach((dispose) => dispose()))

function fixture(initial: StoreSendMode = 'review') {
  const state = emptySnapshot()
  const mode = { mode: initial, revision: 1 }
  const messages = [{ from: 'buyer' as const, content: '何时发货？', ts: 100, msgId: 'm1' }]
  state.stores.push({
    id: 'shop-a',
    storeName: '模拟甲店',
    platform: 'sim-local',
    group: '',
    aiEnabled: true,
    runtime: { open: true, online: true },
  })
  state.conversations.push({
    storeId: 'shop-a',
    uid: 'buyer',
    name: '测试买家',
    status: 'pending',
    messages,
  })
  const readMode = () => ({ ...mode })
  const review = new ReviewConsole(
    () => state,
    () => {},
    undefined,
    { readMode },
  )
  const permits = new SendModeAuthorizations(readMode)
  cleanup.push(() => {
    review.dispose()
    permits.dispose()
  })
  const proposal: SendProposal = {
    storeId: 'shop-a',
    uid: 'buyer',
    text: '今天发货。',
    thread: [...messages],
    isCurrent: () => true,
    getHistory: async () => ({ known: true, messages: [...messages] }),
  }
  return { review, permits, proposal, mode, messages }
}

it('审核模式在明确确认后仅放行一次，状态等待平台回执', async () => {
  const { review, permits, proposal } = fixture()
  const decision = permits.authorize(proposal, () => review.propose(proposal))
  const [row] = review.snapshot().replies
  expect(row.status).toBe('pending')
  expect(permits.consume(proposal.storeId, proposal.uid, proposal.text)).toBeUndefined()

  await review.decide({ id: row.id, approve: true })
  await expect(decision).resolves.toBe(true)
  expect(review.snapshot().replies[0].status).toBe('sending')
  expect(permits.consume('shop-b', proposal.uid, proposal.text)).toBeUndefined()
  expect(permits.consume(proposal.storeId, proposal.uid, '不同正文')).toBeUndefined()
  expect(permits.consume(proposal.storeId, proposal.uid, proposal.text)?.()).toBe(true)
  expect(permits.consume(proposal.storeId, proposal.uid, proposal.text)).toBeUndefined()
  await expect(review.decide({ id: row.id, approve: true })).rejects.toThrow(/重复|失效/)
})

it('买家有新消息时旧候选即使被确认也作废', async () => {
  const { review, proposal, messages } = fixture()
  const decision = review.propose(proposal)
  const [row] = review.snapshot().replies
  messages.push({ from: 'buyer', content: '请等一下', ts: 101, msgId: 'm2' })

  await expect(review.decide({ id: row.id, approve: true })).rejects.toThrow()
  await expect(decision).resolves.toBe(false)
  expect(review.snapshot().replies[0].status).toBe('expired')
  expect(proposal.retryNewMessage).toBe(true)
})

it('取消候选后无法用原确认编号再次放行', async () => {
  const { review, permits, proposal } = fixture()
  const decision = permits.authorize(proposal, () => review.propose(proposal))
  const [row] = review.snapshot().replies

  await review.decide({ id: row.id, approve: false })
  await expect(decision).resolves.toBe(false)
  expect(review.snapshot().replies[0].status).toBe('rejected')
  expect(permits.consume(proposal.storeId, proposal.uid, proposal.text)).toBeUndefined()
  await expect(review.decide({ id: row.id, approve: true })).rejects.toThrow(/重复|失效/)
})

it('自动发送通过会话复核后可放行，切回审核立即撤销排队许可', async () => {
  const { review, permits, proposal, mode } = fixture('auto')
  await expect(permits.authorize(proposal, () => review.propose(proposal))).resolves.toBe(true)
  const guard = permits.consume(proposal.storeId, proposal.uid, proposal.text)
  expect(guard?.()).toBe(true)
  mode.mode = 'review'
  mode.revision++
  expect(guard?.()).toBe(false)
  mode.mode = 'auto'
  mode.revision++
  expect(guard?.()).toBe(false)
})
