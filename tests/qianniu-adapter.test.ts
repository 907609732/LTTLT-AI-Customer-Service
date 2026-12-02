import { afterEach, expect, it, vi } from 'vitest'
import {
  QianniuAdapter,
  qianniuMessages,
  type QianniuPort,
} from '../message-addons/qianniu-message-addon/adapter'
import { QianniuService } from '../message-addons/qianniu-message-addon/service'
import { ReviewConsole, type SendProposal } from '../electron/review-console'
import { SendModeAuthorizations } from '../electron/send-mode-authorizations'
import { emptySnapshot } from '../src/shared/contracts/backend'
import type { StoreSendModeState } from '../src/shared/contracts/review'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
})

function fixture() {
  let history = [{ role: 'user', msg: '有 L 码吗', msgId: 'buyer-one', ts: Date.now() }]
  let echo = true
  const call = vi.fn(async (route: string, body?: Record<string, unknown> | null) => {
    if (route === 'control.chatHistory') return { messages: history }
    if (route === 'control.chatRef') return { ccode: 'buyer.shop@cntaobao', username: '测试买家' }
    if (route === 'control.popPending')
      return { uid: 'buyer', username: '测试买家', beforeTs: 100, messages: history }
    if (route === 'send.textToSend' && echo)
      history = [
        ...history,
        { role: 'assistant', msg: String(body?.text), msgId: 'seller-one', ts: Date.now() + 1 },
      ]
    return { ok: true }
  })
  const accounts = vi.fn(async () => [
    {
      serviceId: 'shop:客服',
      name: '测试店',
      mallId: '12345',
      online: true,
      nativeReady: true,
    },
  ])
  const port: QianniuPort = { call, accounts }
  const adapter = new QianniuAdapter('shop:客服', port)
  const start = async () => {
    await adapter.ensure()
    adapter.setOpen(true)
  }
  return {
    adapter,
    call,
    accounts,
    start,
    noEcho: () => {
      echo = false
    },
    newBuyer: () => {
      history = [
        ...history,
        { role: 'user', msg: '改要蓝色', msgId: 'buyer-two', ts: Date.now() + 1 },
      ]
    },
  }
}

it('未知角色及媒体消息不冒充买家文字', () => {
  expect(() => qianniuMessages([{ role: 'unknown', msg: '测试' }])).toThrow('角色')
  expect(() => qianniuMessages([{ role: 'user', msg: '[图片]', _is_image: true }])).toThrow('媒体')
  expect(qianniuMessages([{ role: 'system', msg: '系统提示' }])).toEqual([])
})

it('AI 关闭仍可采集真实队列，认领不会跨客服账号', async () => {
  const { adapter, call, start } = fixture()
  await start()
  const events = await adapter.drainEvents()
  expect(events.events).toHaveLength(1)
  const pending = await adapter.popPending()
  expect(pending?.messages[0]?.from).toBe('buyer')
  expect(await adapter.popPending()).toBeNull()
  expect(call).toHaveBeenCalledWith('control.popPending', {
    nick: 'shop:客服',
    serviceId: 'shop:客服',
  })
  expect(call.mock.calls.some(([route]) => route === 'send.textToSend')).toBe(false)
})

it('没有本轮确认令牌不能调用发送接口', async () => {
  const { adapter, call, start } = fixture()
  await start()
  expect((await adapter.sendText('buyer', '有 L 码')).ok).toBe(false)
  expect(call.mock.calls.some(([route]) => route === 'send.textToSend')).toBe(false)
})

it('批准后只有新增匹配卖家回显才确认成功', async () => {
  vi.useFakeTimers()
  const { adapter, call, start } = fixture()
  await start()
  await adapter.reviewHistory('buyer')
  const sent = adapter.sendText('buyer', '有 L 码', { isCurrent: () => true })
  await vi.runAllTimersAsync()
  expect(await sent).toEqual({ ok: true, msgId: 'seller-one' })
  expect(call.mock.calls.filter(([route]) => route === 'send.textToSend')).toHaveLength(1)
})

it('HTTP 成功但没有新回显时保持未确认且只提交一次', async () => {
  vi.useFakeTimers()
  const { adapter, call, start, noEcho } = fixture()
  noEcho()
  await start()
  await adapter.reviewHistory('buyer')
  const sent = adapter.sendText('buyer', '有 L 码', { isCurrent: () => true })
  await vi.runAllTimersAsync()
  expect(await sent).toMatchObject({ ok: false, reason: 'send_unconfirmed' })
  expect(call.mock.calls.filter(([route]) => route === 'send.textToSend')).toHaveLength(1)
})

it('批准后新买家消息及身份掉线均阻止发送', async () => {
  const { adapter, call, accounts, start, newBuyer } = fixture()
  await start()
  await adapter.reviewHistory('buyer')
  newBuyer()
  expect((await adapter.sendText('buyer', '有 L 码', { isCurrent: () => true })).ok).toBe(false)
  accounts.mockResolvedValue([])
  expect((await adapter.reviewHistory('buyer')).known).toBe(false)
  expect(call.mock.calls.some(([route]) => route === 'send.textToSend')).toBe(false)
})

it('完成旧批次不会丢弃新消息，停止后不继续采集', async () => {
  const { adapter, call, start, newBuyer } = fixture()
  await start()
  await adapter.drainEvents()
  await adapter.popPending()
  newBuyer()
  await adapter.drainEvents()
  await adapter.discard('buyer')
  expect((await adapter.popPending())?.messages.at(-1)?.content).toBe('改要蓝色')
  adapter.setOpen(false)
  const before = call.mock.calls.length
  await expect(adapter.drainEvents()).rejects.toThrow('店铺已关闭')
  expect(call.mock.calls.length).toBe(before)
})

async function reviewedFixture(initial: StoreSendModeState['mode'] = 'auto') {
  const base = fixture()
  await base.start()
  const snapshot = emptySnapshot()
  snapshot.stores.push({
    id: 'shop',
    storeName: '千牛测试店',
    platform: 'qianniu',
    group: '',
    aiEnabled: true,
    runtime: { open: true, online: true },
  })
  snapshot.conversations.push({
    storeId: 'shop',
    uid: 'buyer',
    name: '测试买家',
    status: 'pending',
    messages: (await base.adapter.conversationHistory('buyer')).messages,
  })
  let mode: StoreSendModeState = { mode: initial, revision: 1 }
  const authorizations = new SendModeAuthorizations(() => mode)
  const review = new ReviewConsole(
    () => snapshot,
    () => {},
    undefined,
    { readMode: () => mode },
  )
  cleanups.push(() => {
    review.dispose()
    authorizations.dispose()
  })
  const proposal: SendProposal = {
    storeId: 'shop',
    uid: 'buyer',
    text: '有 L 码',
    thread: snapshot.conversations[0]!.messages,
    pageReview: await base.adapter.reviewHistory('buyer'),
    getPageReview: () => base.adapter.reviewHistory('buyer'),
    getHistory: async () => ({
      known: true,
      messages: (await base.adapter.conversationHistory('buyer')).messages,
    }),
    isCurrent: () => snapshot.stores[0]!.aiEnabled && snapshot.stores[0]!.runtime.online,
  }
  return {
    ...base,
    review,
    snapshot,
    setMode(next: StoreSendModeState['mode']) {
      mode = { mode: next, revision: mode.revision + 1 }
    },
    async deliver() {
      try {
        if (!(await authorizations.authorize(proposal, () => review.propose(proposal))))
          return false
        const result = await base.adapter.sendText('buyer', proposal.text, {
          isCurrent: proposal.isCurrent,
        })
        review.event({ type: 'reply:review-result', storeId: 'shop', uid: 'buyer', ok: result.ok })
        return result.ok
      } finally {
        authorizations.release('shop', 'buyer')
      }
    },
  }
}

it('千牛自动候选经统一复核后发送一次，无需人工点击', async () => {
  vi.useFakeTimers()
  const { deliver, call, review } = await reviewedFixture()
  const sent = deliver()
  await vi.advanceTimersByTimeAsync(800)
  expect(await sent).toBe(true)
  expect(call.mock.calls.filter(([route]) => route === 'send.textToSend')).toHaveLength(1)
  expect(review.snapshot().replies[0]).toMatchObject({ status: 'sent', sendMode: 'auto' })
})

it('千牛已有审核候选切自动不追认，新候选默认仍需显式选择自动', async () => {
  vi.useFakeTimers()
  const { deliver, setMode, review, call } = await reviewedFixture('review')
  const sent = deliver()
  await vi.advanceTimersByTimeAsync(1)
  setMode('auto')
  await vi.advanceTimersByTimeAsync(800)
  expect(review.snapshot().replies[0]).toMatchObject({ status: 'pending', sendMode: 'review' })
  expect(call.mock.calls.some(([route]) => route === 'send.textToSend')).toBe(false)
  await review.decide({ id: review.snapshot().replies[0]!.id, approve: true })
  await vi.advanceTimersByTimeAsync(800)
  expect(await sent).toBe(true)
})

it.each(['mode', 'stop', 'message'] as const)(
  '千牛自动复核后会话引用等待期间 %s 会阻止提交',
  async (change) => {
    vi.useFakeTimers()
    const context = await reviewedFixture()
    const previous = context.call.getMockImplementation()!
    context.call.mockImplementation(async (route, body) => {
      if (route === 'control.chatRef') {
        if (change === 'mode') {
          context.setMode('review')
          context.setMode('auto')
        } else if (change === 'stop') context.snapshot.stores[0]!.aiEnabled = false
        else {
          context.newBuyer()
          context.snapshot.conversations[0]!.messages.push({
            from: 'buyer',
            type: 'text',
            msgId: 'new',
            content: '先不要回复',
            ts: Date.now(),
          })
          context.review.sync()
        }
      }
      return previous(route, body)
    })
    const sent = context.deliver()
    await vi.advanceTimersByTimeAsync(800)
    expect(await sent).toBe(false)
    expect(context.call.mock.calls.some(([route]) => route === 'send.textToSend')).toBe(false)
  },
)

it('千牛发送在全局请求队列等待期间切模式，SDK 不提交写请求', async () => {
  const service = new QianniuService(process.cwd(), 'unused-test-directory', () => {})
  const active: (() => void)[] = []
  const request = vi.fn(() => new Promise<void>((resolve) => active.push(resolve)))
  Reflect.set(service, 'client', { request, dispose: () => {} })
  let current = true
  try {
    const readers = Array.from({ length: 6 }, () => service.call('control.accounts'))
    const send = service.call('send.textToSend', {}, 30000, () => current)
    const denied = expect(send).rejects.toThrow('候选已失效')
    expect(request).toHaveBeenCalledTimes(6)
    current = false
    for (const resolve of active.splice(0)) resolve()
    await Promise.all(readers)
    await denied
    expect(request.mock.calls).toHaveLength(6)
  } finally {
    service.dispose()
  }
})

it('千牛自动复核读不到历史时保留待审，不自动循环批准', async () => {
  vi.useFakeTimers()
  const context = await reviewedFixture()
  const previous = context.call.getMockImplementation()!
  context.call.mockImplementation(async (route, body) => {
    if (route === 'control.chatHistory') throw Error('暂时断线')
    return previous(route, body)
  })
  const sent = context.deliver()
  await vi.advanceTimersByTimeAsync(1500)
  expect(context.review.snapshot().replies[0]).toMatchObject({
    status: 'pending',
    sendMode: 'auto',
  })
  expect(context.call.mock.calls.some(([route]) => route === 'send.textToSend')).toBe(false)
  await context.review.decide({ id: context.review.snapshot().replies[0]!.id, approve: false })
  expect(await sent).toBe(false)
})

it('千牛自动发送无回显只提交一次并显示待核对', async () => {
  vi.useFakeTimers()
  const { deliver, noEcho, call, review } = await reviewedFixture()
  noEcho()
  const sent = deliver()
  await vi.advanceTimersByTimeAsync(6000)
  expect(await sent).toBe(false)
  expect(review.snapshot().replies[0]).toMatchObject({ status: 'failed', sendMode: 'auto' })
  expect(call.mock.calls.filter(([route]) => route === 'send.textToSend')).toHaveLength(1)
})
