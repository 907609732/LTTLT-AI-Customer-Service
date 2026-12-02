import { describe, expect, it, vi } from 'vitest'
import { createReplyValidityGate } from '../electron/welcome-delay'
import type { SendProposal } from '../electron/review-console'
import { SendModeAuthorizations } from '../electron/send-mode-authorizations'
import type { StoreSendModeState } from '../src/shared/contracts/review'

describe('欢迎发送前核对', () => {
  const proposal = (welcome?: { version: number }): SendProposal => ({
    storeId: 'shop',
    uid: 'buyer',
    text: '欢迎光临\n正文',
    thread: [{ from: 'buyer', content: '在吗', ts: 1 }],
    ...(welcome ? { welcome } : {}),
    isCurrent: () => true,
    getHistory: async () => ({ known: true, messages: [] }),
  })
  const fixture = (overrides: Partial<Parameters<typeof createReplyValidityGate>[0]> = {}) => {
    const welcome = {
      text: '欢迎光临',
      enabled: true,
      version: 1,
      delayMinSeconds: 1,
      delayMaxSeconds: 3,
    }
    const state = {
      welcome,
      store: { online: true, aiEnabled: true },
      conversation: { fingerprint: 'same', lastFrom: 'buyer' },
    }
    const cancel = vi.fn()
    const release = vi.fn()
    const gate = createReplyValidityGate({
      readWelcome: () => state.welcome,
      readStore: () => state.store,
      conversation: () => state.conversation,
      cancel,
      releaseSendAuthorization: release,
      ...overrides,
    })
    return { gate, state, cancel, release }
  }

  it('普通回复没有欢迎元数据时不抽样、不等待，保持原发送路径', async () => {
    const f = fixture()
    const read = vi.fn()
    const gate = createReplyValidityGate({
      readWelcome: read,
      readStore: () => ({ online: true, aiEnabled: true }),
      conversation: () => ({ fingerprint: 'same', lastFrom: 'buyer' }),
      cancel: vi.fn(),
    })
    expect(await gate(proposal(), true)).toBe(true)
    expect(read).not.toHaveBeenCalled()
    expect(f.cancel).not.toHaveBeenCalled()
  })
  it('旧配置含一小时延迟时也直接核对，不设置计时器', async () => {
    const f = fixture()
    f.state.welcome.delayMinSeconds = 3600
    f.state.welcome.delayMaxSeconds = 3600
    vi.useFakeTimers()
    try {
      expect(await f.gate(proposal({ version: 1 }), true)).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
    expect(f.cancel).not.toHaveBeenCalled()
  })
  it('被拒绝或欢迎版本不一致时不等待也不放行', async () => {
    const f = fixture()
    expect(await f.gate(proposal({ version: 1 }), false)).toBe(false)
    f.state.welcome = { ...f.state.welcome, version: 2 }
    expect(await f.gate(proposal({ version: 1 }), true)).toBe(false)
    expect(f.cancel).toHaveBeenCalledTimes(1)
    expect(f.release).toHaveBeenCalledWith('shop', 'buyer')
  })
  it('实际发送前停用欢迎、切店停 AI、改版本或出现新消息都取消且不放行', async () => {
    for (const change of ['disabled', 'store', 'version', 'message', 'dispose'] as const) {
      const controller = new AbortController()
      const f = fixture({ signal: controller.signal })
      const target = proposal({ version: 1 })
      expect(await f.gate(target, true)).toBe(true)
      if (change === 'disabled') f.state.welcome.enabled = false
      if (change === 'store') f.state.store.aiEnabled = false
      if (change === 'version') f.state.welcome.version += 1
      if (change === 'message') f.state.conversation = { fingerprint: 'changed', lastFrom: 'buyer' }
      if (change === 'dispose') controller.abort()
      expect(target.isCurrent()).toBe(false)
      expect(f.cancel).toHaveBeenCalledTimes(1)
      expect(f.release).toHaveBeenCalledWith('shop', 'buyer')
      // 复核失败不会发送，也不会因新消息把旧候选改写成可重发内容。
      if (change === 'message') expect(target.retryNewMessage).toBe(true)
    }
  })
  it('页面消息在批准后发生变化时取消，取消释放 PDD 发送授权', async () => {
    let fresh = 0
    const f = fixture()
    const pageProposal = {
      ...proposal({ version: 1 }),
      pageReview: {
        known: true,
        page: 'p1',
        uid: 'buyer',
        messages: [{ from: 'buyer', content: '在吗' }],
      },
      getPageReview: async () => {
        fresh += 1
        return {
          known: true,
          page: 'p1',
          uid: 'buyer',
          messages: [
            { from: 'buyer', content: '在吗' },
            { from: 'buyer', content: '新问题' },
          ],
        }
      },
    }
    expect(await f.gate(pageProposal, true)).toBe(false)
    expect(fresh).toBe(1)
    expect(f.cancel).toHaveBeenCalledTimes(1)
    expect(f.release).toHaveBeenCalledWith('shop', 'buyer')
    expect(pageProposal.retryNewMessage).toBe(true)
  })
  it('复核取消时不产生新的 PDD 租约，且只释放当前店铺买家', async () => {
    const mode: StoreSendModeState = { mode: 'auto', revision: 1 }
    const authorizations = new SendModeAuthorizations(() => mode)
    const target = proposal({ version: 1 })
    const other = { ...proposal({ version: 1 }), uid: 'other' }
    expect(await authorizations.authorize(other, async () => true)).toBe(true)
    const f = fixture({
      releaseSendAuthorization: (storeId, uid) => authorizations.release(storeId, uid),
    })
    target.pageReview = {
      known: true,
      uid: 'buyer',
      page: 'p1',
      messages: [{ from: 'buyer', content: '在吗' }],
    }
    target.getPageReview = async () => {
      mode.mode = 'review'
      mode.revision = 2
      return target.pageReview!
    }
    expect(await authorizations.authorize(target, async () => f.gate(target, true))).toBe(false)
    expect(authorizations.consume('shop', 'buyer', target.text)).toBeUndefined()
    // 其他买家的未消费租约不受本会话取消影响。
    expect(authorizations.consume('shop', 'other', other.text)?.()).toBe(false)
  })
})
