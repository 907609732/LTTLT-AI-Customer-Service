import { describe, expect, it, vi } from 'vitest'
import { createJdKfPlatformAdapter, JdKfAdapter } from '../electron/jd/kf-adapter'
import type { JdKfBridge } from '../electron/jd/kf-bridge'
import type { JdKfStatus } from '../electron/jd/kf-protocol'

/**
 * 适配器契约测试：只验证宿主侧决策（待回复认领、失败枚举、发送确认），
 * 页面与京东服务端都由假桥替身，不代表真实送达。
 */

type Handler = (args: Record<string, unknown>) => unknown

class FakeBridge implements JdKfBridge {
  readonly calls: { op: string; args: Record<string, unknown> }[] = []
  readonly handlers = new Map<string, Handler>()
  injected = 0
  disposed = false

  handle(op: string, handler: Handler): this {
    this.handlers.set(op, handler)
    return this
  }

  async invoke<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ op, args })
    const handler = this.handlers.get(op)
    if (!handler) throw new Error(`没有处理器：${op}`)
    return handler(args) as T
  }

  async ensureInjected(): Promise<{ injected: boolean; early: boolean }> {
    this.injected += 1
    return { injected: true, early: true }
  }

  getURL(): string {
    return 'https://dongdong.jd.com/'
  }

  focus(): void {}

  isAlive(): boolean {
    return !this.disposed
  }

  dispose(): void {
    this.disposed = true
  }
}

const readyStatus: JdKfStatus = {
  version: 1,
  url: 'https://dongdong.jd.com/',
  waiter: 'kf_pin',
  waiterSource: 'sessionStorage',
  account: '客服小兔',
  chatList: true,
  socketOpen: 1,
  socketCount: 1,
  frames: 2,
  threads: 1,
  pending: 1,
  shell: { send: null, recv: null, verified: false },
  shapes: [],
  ready: true,
  missing: [],
}

function adapterWith(
  bridge: FakeBridge,
  options: Partial<Parameters<typeof createJdKfPlatformAdapter>[0]> = {},
) {
  let now = 1_000
  const adapter = createJdKfPlatformAdapter({
    store: { id: 'store-a', storeName: '京麦店' },
    bridge,
    now: () => now,
    sleep: async (ms: number) => {
      now += ms
    },
    confirmTimeoutMs: 1_000,
    ...options,
  })
  return { adapter, advance: (ms: number) => (now += ms) }
}

const contractMethods = [
  'supports',
  'ensure',
  'preparePending',
  'popPending',
  'pendingSnapshot',
  'conversationHistory',
  'sendText',
  'sendImage',
  'sendVideo',
  'release',
  'discard',
  'popMerchantSent',
  'syncAiEnabled',
  'focusConversation',
]

describe('京东客服适配器契约', () => {
  it('声明平台标识、非 webview 接入方式与全部契约方法', () => {
    const { adapter } = adapterWith(new FakeBridge())
    expect(adapter.id).toBe('jd')
    expect(adapter.accessMode).toBe('client-inject')
    expect(adapter).toBeInstanceOf(JdKfAdapter)
    for (const method of contractMethods)
      expect(typeof Reflect.get(adapter, method), method).toBe('function')
  })

  it('页面就绪时 ensure 成功；缺店号/未登录时按 hook_not_ready 说明原因', async () => {
    const bridge = new FakeBridge().handle('status', () => readyStatus)
    const { adapter } = adapterWith(bridge)
    await expect(adapter.ensure()).resolves.toMatchObject({ ok: true })
    expect(adapter.authenticated()).toBe(true)

    const blocked = new FakeBridge().handle('status', () => ({
      ...readyStatus,
      ready: false,
      socketOpen: 0,
      missing: ['咚咚 WebSocket 未连接'],
    }))
    const second = adapterWith(blocked).adapter
    const result = await second.ensure()
    expect(result).toMatchObject({ ok: false, reason: 'hook_not_ready' })
    expect(second.authenticated()).toBe(false)
    expect(result.ok === false && result.detail).toContain('WebSocket')
  })

  it('登录态从无到有时只通知宿主一次', async () => {
    const onAuthenticated = vi.fn()
    const bridge = new FakeBridge().handle('status', () => ({
      ...readyStatus,
      ready: false,
      socketOpen: 0,
      missing: ['咚咚 WebSocket 未连接'],
    }))
    const { adapter } = adapterWith(bridge, { onAuthenticated })
    await adapter.ensure()
    expect(onAuthenticated).not.toHaveBeenCalled()

    bridge.handle('status', () => readyStatus)
    await adapter.ensure()
    expect(onAuthenticated).toHaveBeenCalledTimes(1)
    await adapter.ensure()
    expect(onAuthenticated).toHaveBeenCalledTimes(1)
  })

  it('认领待回复会话后从快照移除，release 归还、discard 按消息号确认', async () => {
    const thread = {
      uid: 'buyer_pin',
      username: '买家小张',
      venderId: '10086',
      messages: [
        { msgId: 'm1', from: 'buyer', type: 'text', content: '在吗', ts: 1 },
        { msgId: 'm2', from: 'buyer', type: 'text', content: '发货了吗', ts: 2 },
      ],
    }
    const bridge = new FakeBridge()
      .handle('pending', () => ({ count: 1, items: [thread] }))
      .handle('ack', () => ({ acked: 2 }))
    const { adapter } = adapterWith(bridge)

    await expect(adapter.popPending()).resolves.toMatchObject({
      uid: 'buyer_pin',
      username: '买家小张',
      messages: [{ msgId: 'm1' }, { msgId: 'm2' }],
    })
    await expect(adapter.pendingSnapshot()).resolves.toMatchObject({ count: 0, uids: [] })
    await expect(adapter.popPending()).resolves.toBeNull()

    await expect(adapter.release('buyer_pin')).resolves.toMatchObject({ ok: true })
    await expect(adapter.pendingSnapshot()).resolves.toMatchObject({ count: 1 })

    await adapter.popPending()
    await expect(adapter.discard('buyer_pin')).resolves.toMatchObject({
      ok: true,
      discarded: true,
      acked: 2,
    })
    expect(bridge.calls.filter((call) => call.op === 'ack')).toHaveLength(1)
  })

  it('发送成功只在观察到服务端回显时返回 ok，否则是 send_unconfirmed', async () => {
    const bridge = new FakeBridge()
      .handle('status', () => readyStatus)
      .handle('sendText', () => ({ ok: true, uid: 'buyer_pin', venderId: '10086', at: 1_000 }))
      .handle('outbox', () => ({
        items: [
          {
            key: 'buyer_pin',
            uid: 'buyer_pin',
            text: '在的',
            at: 1_000,
            venderId: '10086',
            id: 'm-id',
            confirmed: true,
            msgId: 'echo-1',
          },
        ],
      }))
    const { adapter } = adapterWith(bridge)
    await adapter.ensure()
    await expect(adapter.sendText('buyer_pin', '在的')).resolves.toMatchObject({
      ok: true,
      confirmed: true,
      msgId: 'echo-1',
    })

    const silent = new FakeBridge()
      .handle('status', () => readyStatus)
      .handle('sendText', () => ({ ok: true, uid: 'buyer_pin', venderId: '10086', at: 1_000 }))
      .handle('outbox', () => ({ items: [] }))
    const second = adapterWith(silent).adapter
    await second.ensure()
    const result = await second.sendText('buyer_pin', '在的')
    expect(result).toMatchObject({ ok: false, reason: 'send_unconfirmed' })
    expect(silent.calls.filter((call) => call.op === 'sendText')).toHaveLength(1)
  })

  it('页面拒绝发送时映射为契约内的失败原因，不重试发送', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ok: false, code: 'conversation_not_found' }, 'input_not_found'],
      [{ ok: false, code: 'ui_unavailable' }, 'hook_not_ready'],
      [{ ok: false, code: 'duplicate' }, 'input_busy'],
      [{ ok: false, code: 'send_failed' }, 'send_unconfirmed'],
    ]
    for (const [reply, reason] of cases) {
      const bridge = new FakeBridge()
        .handle('status', () => readyStatus)
        .handle('sendText', () => reply)
      const { adapter } = adapterWith(bridge)
      await adapter.ensure()
      const result = await adapter.sendText('buyer_pin', `内容-${reason}`)
      expect(result).toMatchObject({ ok: false, reason })
      expect(bridge.calls.filter((call) => call.op === 'sendText')).toHaveLength(1)
    }
  })

  it('京东客服页尚未打开时所有读取都返回 hook_not_ready，而不是伪造队列', async () => {
    const adapter = createJdKfPlatformAdapter({
      store: { id: 'store-b' },
      getWebContents: () => null,
    })
    await expect(adapter.ensure()).resolves.toMatchObject({ ok: false, reason: 'hook_not_ready' })
    await expect(adapter.preparePending()).resolves.toMatchObject({
      ok: false,
      reason: 'hook_not_ready',
    })
    await expect(adapter.popPending()).resolves.toBeNull()
    await expect(adapter.popMerchantSent()).resolves.toEqual([])
    await expect(adapter.focusConversation('buyer_pin')).resolves.toMatchObject({
      ok: false,
      reason: 'input_not_found',
    })
    adapter.dispose()
  })

  it('drainEvents 返回引擎可用的 seq/events，人工已发消息只取一次', async () => {
    const bridge = new FakeBridge()
      .handle('drain', () => ({
        seq: 7,
        events: [
          {
            seq: 7,
            uid: 'buyer_pin',
            username: '买家小张',
            from: 'buyer',
            type: 'text',
            content: '在吗',
            msgId: 'm7',
            ts: 7,
          },
        ],
      }))
      .handle('merchantSent', () => ({
        items: [
          {
            uid: 'buyer_pin',
            message: { msgId: 'm8', from: 'seller', type: 'text', content: '人工', ts: 8 },
          },
        ],
      }))
    const { adapter } = adapterWith(bridge)
    await expect(adapter.drainEvents({ sinceSeq: 0 })).resolves.toMatchObject({
      ok: true,
      seq: 7,
      events: [{ uid: 'buyer_pin', from: 'buyer', content: '在吗', msgId: 'm7' }],
    })
    await expect(adapter.popMerchantSent()).resolves.toEqual([
      {
        uid: 'buyer_pin',
        message: { msgId: 'm8', from: 'seller', type: 'text', content: '人工', ts: 8 },
      },
    ])
  })
})
