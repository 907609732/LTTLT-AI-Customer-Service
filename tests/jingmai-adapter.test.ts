import { describe, expect, it, vi } from 'vitest'
import { JingmaiAdapter, type JingmaiPort } from '../message-addons/jingmai-message-addon/adapter'
import { JingmaiQueue } from '../message-addons/jingmai-message-addon/queue'
import type { JingmaiConnectResult } from '../message-addons/jingmai-message-addon/service'

const venderId = '123456'
const uid = `fixture-buyer#${venderId}`

function body(content: string) {
  return { type: 'text' as const, kind: 'text' as const, content, rawType: 'text' }
}

function fixture(overrides: Partial<JingmaiConnectResult> = {}) {
  const now = 10_000
  const queue = new JingmaiQueue({ now: () => now })
  const connected: JingmaiConnectResult = {
    ok: true,
    authenticated: true,
    processId: 4321,
    venderId,
    shopName: '测试京麦店',
    shopKind: 'pop',
    waiterPin: 'sellerPin',
    cookieNames: ['pin', 'thor', 'flash'],
    bridged: false,
    bridgedProfiles: 1,
    detail: '',
    ...overrides,
  }
  let echo = true
  const connect = vi.fn(async () => connected)
  const sendText = vi.fn(
    async (input: { venderId: string; buyerPin: string; text: string; waiter?: string }) => {
      if (echo)
        queue.ingestSeller({
          buyerPin: input.buyerPin,
          venderId: input.venderId,
          msgId: 'seller-1',
          body: body(input.text),
          ts: now,
        })
      return { ok: true, waiter: 'sellerPin', venderId: input.venderId, error: '' }
    },
  )
  const focusConversation = vi.fn(async () => ({ ok: true, error: '' }))
  const port: JingmaiPort = {
    startReceiver: async () => {},
    ensureWorkbench: async () => 4321,
    connect,
    pageCapabilities: async () => ({ request: true }),
    sendText,
    focusConversation,
    queueFor: () => queue,
    unwatch: () => {},
    rememberShop: () => {},
  }
  const adapter = new JingmaiAdapter({
    store: { id: 'store-1', storeName: '测试京麦店', platform: 'jingmai', mallId: venderId },
    service: port,
    now: () => now,
    sleep: async () => {},
    authTtlMs: 60_000,
    echoTimeoutMs: 0,
  })
  return {
    adapter,
    queue,
    connect,
    sendText,
    focusConversation,
    setEcho: (value: boolean) => {
      echo = value
    },
    ingest: (text: string, msgId: string) =>
      queue.ingestBuyer({
        sessionId: `fixture-buyer:im.customer:${venderId}`,
        buyerPin: 'fixture-buyer',
        venderId,
        msgId,
        body: body(text),
        ts: now + 1,
      }),
    start: async () => {
      const result = await adapter.ensure()
      expect(result.ok).toBe(true)
      adapter.setOpen(true)
    },
  }
}

describe('京麦适配器接入', () => {
  it('端口被占用或登录态缺失时返回可操作的 hook_not_ready', async () => {
    const test = fixture({ ok: false, authenticated: false, detail: '端口 19995 已被其他程序占用' })
    const result = await test.adapter.ensure()
    expect(result).toMatchObject({ ok: false, reason: 'hook_not_ready' })
    expect(result.ok ? '' : result.detail).toContain('19995')
    expect(test.adapter.authenticated()).toBe(false)
  })

  it('当前京麦登录店铺与已绑定店号不一致时拒绝接入', async () => {
    const test = fixture({ venderId: '999' })
    const result = await test.adapter.ensure()
    expect(result).toMatchObject({ ok: false, reason: 'hook_not_ready' })
    expect(result.ok ? '' : result.detail).toContain('不一致')
  })

  it('认领、释放与水位丢弃只影响本轮已处理消息', async () => {
    const test = fixture()
    await test.start()
    test.ingest('你好', 'm1')
    const first = await test.adapter.popPending()
    expect(first?.uid).toBe(uid)
    expect(first?.messages.map((message) => message.content)).toEqual(['你好'])
    expect(await test.adapter.popPending()).toBeNull()
    await test.adapter.release(uid)
    expect((await test.adapter.popPending())?.uid).toBe(uid)

    test.ingest('第二条', 'm2')
    await test.adapter.discard(uid)
    const next = await test.adapter.popPending()
    expect(next?.messages.map((message) => message.msgId)).toEqual(['m2'])
  })

  it('同一店号按 msgId 去重，历史与复核快照来自接收队列', async () => {
    const test = fixture()
    await test.start()
    expect(test.ingest('你好', 'm1')).toBe(true)
    expect(test.ingest('你好', 'm1')).toBe(false)
    const history = await test.adapter.conversationHistory(uid)
    expect(history.ok && Array.isArray(history.messages)).toBe(true)
    const review = await test.adapter.reviewHistory(uid)
    expect(review.known).toBe(true)
    expect(review.messages.map((message) => message.content)).toEqual(['你好'])
  })

  it('发送以咚咚回显确认，不以页面桥调用成功当送达', async () => {
    const test = fixture()
    await test.start()
    test.ingest('在吗', 'm1')
    const result = await test.adapter.sendText(uid, '在的', { isCurrent: () => true })
    expect(result).toMatchObject({ ok: true, msgId: 'seller-1' })
    expect(test.sendText).toHaveBeenCalledTimes(1)
    expect(test.sendText).toHaveBeenCalledWith({
      venderId,
      buyerPin: 'fixture-buyer',
      text: '在的',
      waiter: 'sellerPin',
    })
  })

  it('没有回显时返回 send_unconfirmed 且只发送一次', async () => {
    const test = fixture()
    await test.start()
    test.ingest('在吗', 'm1')
    test.setEcho(false)
    const result = await test.adapter.sendText(uid, '在的', { isCurrent: () => true })
    expect(result).toMatchObject({ ok: false, reason: 'send_unconfirmed' })
    expect(test.sendText).toHaveBeenCalledTimes(1)
  })

  it('页面客服身份不一致时停止发送并撤回 outgoing', async () => {
    const test = fixture()
    await test.start()
    test.sendText.mockResolvedValueOnce({
      ok: false,
      waiter: 'otherPin',
      venderId,
      error: 'waiter_mismatch:otherPin',
    })
    const result = await test.adapter.sendText(uid, '在的', { isCurrent: () => true })
    expect(result).toMatchObject({ ok: false, reason: 'input_busy' })
    const seller = test.queue.ingestSeller({
      buyerPin: 'fixture-buyer',
      venderId,
      msgId: 'seller-2',
      body: body('在的'),
      ts: 10_000,
    })
    // outgoing 已撤回，15 秒内人工发送同样文本不能被误判成 AI 回声。
    expect(seller.kind).toBe('merchant-message')
  })

  it('切会话与身份读取使用本店店号', async () => {
    const test = fixture()
    await test.start()
    expect((await test.adapter.focusConversation(uid)).ok).toBe(true)
    expect(test.focusConversation).toHaveBeenCalledWith({
      venderId,
      buyerPin: 'fixture-buyer',
    })
    const identity = await test.adapter.readIdentity({ refresh: true })
    expect(identity).toMatchObject({
      authenticated: true,
      mallId: venderId,
      customerServiceId: 'sellerPin',
    })
  })

  it('关闭店铺后不再认领消息', async () => {
    const test = fixture()
    await test.start()
    test.ingest('你好', 'm1')
    test.adapter.setOpen(false)
    await expect(test.adapter.popPending()).rejects.toThrow('已关闭')
  })
})
