import { trackPlatformWindow } from './helpers/platform-isolation'
import { isolatePlatformCases } from './helpers/platform-isolation'
import { createRequire } from 'node:module'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createXianyuPlatformAdapter } from '../electron/xianyu'
import {
  XianyuPageBridge,
  readChatHeaderItemId,
  type XianyuBridgeLogger,
  type XianyuBridgeTransportError,
} from '../electron/xianyu/bridge-client'

// Run against the repository fixtures with Node's real path implementation.
vi.mock('../electron/bundled-project-root', () => ({ bundledProjectRoot: process.cwd() }))

const logger: XianyuBridgeLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

const bridges: XianyuPageBridge[] = []

it('keeps each replacement IM renderer active without focusing its hidden view', async () => {
  const invoke = vi
    .spyOn(XianyuPageBridge.prototype, 'invoke')
    .mockResolvedValue({ itemCount: 0, pending: [] })
  const im = () =>
    Object.assign(
      fakeContents(async () => undefined),
      {
        setBackgroundThrottling: vi.fn(),
        focus: vi.fn(),
      },
    )
  const first = im()
  const second = im()
  let current: WebContents = first
  const adapter = createXianyuPlatformAdapter({
    store: { id: 'store-x', storeName: '测试闲鱼店', platform: 'xianyu' },
    getWebContents: () => current,
  })
  try {
    await adapter.pendingSnapshot()
    await adapter.pendingSnapshot()
    current = second
    await adapter.pendingSnapshot()
    for (const view of [first, second]) {
      expect(view.setBackgroundThrottling.mock.calls).toEqual([[false]])
      expect(view.focus).not.toHaveBeenCalled()
    }
  } finally {
    invoke.mockRestore()
  }
})

afterEach(() => {
  for (const bridge of bridges.splice(0)) bridge.dispose()
})

interface FakeContents {
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
  isDestroyed(): boolean
  getURL(): string
  focus(): void
  on(event: string, listener: () => void): void
  once(event: string, listener: () => void): void
  removeListener(event: string, listener: () => void): void
}

function fakeContents(execute: (code: string) => Promise<unknown>): WebContents {
  const contents: FakeContents = {
    executeJavaScript: execute,
    isDestroyed: () => false,
    getURL: () => 'https://www.goofish.com/im',
    focus() {},
    on() {},
    once() {},
    removeListener() {},
  }
  return contents as unknown as WebContents
}

function createBridge(execute: (code: string) => Promise<unknown>): XianyuPageBridge {
  const bridge = new XianyuPageBridge(fakeContents(execute), logger)
  bridges.push(bridge)
  return bridge
}

function transportCode(error: unknown): string | undefined {
  return (error as XianyuBridgeTransportError | undefined)?.code
}

describe('闲鱼页面桥接传输取消', () => {
  it('入口即失效时不向页面注入或执行任何操作', async () => {
    const executed: string[] = []
    const bridge = createBridge(async (code) => {
      executed.push(code)
      return undefined
    })
    const error = await bridge
      .invoke('write', { text: 'AI 回复' }, 1_000, { isCurrent: () => false })
      .catch((caught: unknown) => caught)
    expect(transportCode(error)).toBe('bridge_rejected')
    expect(executed).toHaveLength(0)
  })

  it('异步注入期间授权失效时不再执行页面写操作', async () => {
    let current = true
    const executed: string[] = []
    const bridge = createBridge(async (code) => {
      executed.push(code)
      if (code.includes('bridge.handle(')) {
        throw new Error('授权失效后的页面操作不应到达 bridge.handle')
      }
      if (code.includes('var bridge = window.__shanhui')) {
        return { shim: true, bridge: true }
      }
      // 注入脚本正在执行时，商家刚好停止 AI。
      current = false
      return undefined
    })
    const error = await bridge
      .invoke('write', { text: 'AI 回复' }, 1_000, { isCurrent: () => current })
      .catch((caught: unknown) => caught)
    expect(transportCode(error)).toBe('bridge_rejected')
    expect(executed.some((code) => code.includes('bridge.handle('))).toBe(false)
    expect(executed.length).toBeGreaterThan(0)
  })

  it.each([
    ['1095688612817', '1095688612817', '当前商品'],
    ['1095688612817', '1095688612000', ''],
    ['', '1095688612000', '买家商品卡'],
  ])('读取当前会话商品，隔离旧页面缓存 %s / %s', async (headerItemId, cachedId, expectedTitle) => {
    const bridge = createBridge(async (code) => {
      if (!code.includes('bridge.handle(')) return { shim: true, bridge: true }
      const id = Number(/api\.pending\[(\d+)\]/.exec(code)?.[1])
      return {
        kind: 'reply',
        id,
        ok: true,
        headerItemId,
        data: JSON.stringify({
          productId: cachedId,
          product: '当前商品',
          messages: [
            {
              isProduct: true,
              side: 'left',
              productId: '1095688612999',
              productTitle: '买家商品卡',
            },
          ],
        }),
      }
    })
    await expect(bridge.invoke('readChat')).resolves.toMatchObject({
      productId: headerItemId || '1095688612999',
      product: expectedTitle,
    })
  })

  it.each(['write', 'commit', 'pasteImage'])(
    '授权仍有效时注入后正常执行并解析页面回包 %s',
    async (operation) => {
      const executed: string[] = []
      const bridge = createBridge(async (code) => {
        executed.push(code)
        if (code.includes('bridge.handle(')) {
          const id = Number(/api\.pending\[(\d+)\]/.exec(code)?.[1] ?? 0)
          return { kind: 'reply', id, ok: true, data: '{"clicked":true}' }
        }
        if (code.includes('var bridge = window.__shanhui')) {
          return { shim: true, bridge: true }
        }
        return undefined
      })
      await expect(
        bridge.invoke(operation, { text: 'AI 回复' }, 1_000, { isCurrent: () => true }),
      ).resolves.toEqual({ clicked: true })
      expect(executed.some((code) => code.includes('bridge.handle('))).toBe(true)
    },
  )
})

it('从闲鱼会话顶部的同站商品链接读取编号，忽略聊天历史与外站链接', () => {
  document.body.innerHTML = `<main class="chat-main--hash"><div><div class="container--hash"><div class="left--hash">
    <a href="/item?id=1095688612817"><div class="price--hash">¥87</div></a>
    <a href="https://example.invalid/item?id=111111111"><div class="price--hash">¥7</div></a>
    </div></div></div><div><ul><li class="message-text-left--hash"><a href="/item?id=222222222"><span class="price--hash">历史商品</span></a></li></ul></div></main>`
  try {
    expect(readChatHeaderItemId()).toBe('1095688612817')
  } finally {
    document.body.replaceChildren()
  }
})
it('闲鱼同名会话按商品区分，切换中旧聊天和旧昵称候选均不可发送', async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const page = trackPlatformWindow(
    new JSDOM(
      '<main class="chat-main--x"><div class="pane-nick">同名</div><div class="message-text--x">甲消息</div></main>',
      { url: 'https://www.goofish.com/im', runScripts: 'outside-only' },
    ),
  )
  const doc = page.window.document as Document
  const rows = ['甲', '乙'].map((name, i) => {
    const row = doc.createElement('div')
    row.className = i ? 'row' : 'row active'
    row.innerHTML = `<img src="/avatar.jpg"><div class="nick">同名</div><div>${name}消息</div><img src="/goods${i}.jpg_80x80.jpg"><sup class="unread">1</sup>`
    doc.body.append(row)
    row.addEventListener('click', () => {
      for (const other of rows) other.classList.toggle('active', other === row)
    })
    return row
  })
  const bridge = createBridge(async (code) => page.window.eval(code))
  const args = {
    conversationItem: '.row',
    conversationNick: '.nick',
    conversationActive: '.active',
    paneNick: '.pane-nick',
    buyerIdAttr: 'data-lingtu-thread',
    unreadMarker: '.unread',
  }
  try {
    const a = '同名#p:%2Fgoods0.jpg',
      b = '同名#p:%2Fgoods1.jpg'
    expect(await bridge.invoke('pendingChats', args)).toMatchObject({
      pending: [a, b],
      resolvedRows: 2,
    })
    expect(await bridge.invoke('activeBuyer', args)).toMatchObject({ nick: a })
    expect(await bridge.invoke('activateChat', { ...args, target: b })).toMatchObject({
      switched: true,
    })
    expect(await bridge.invoke('activeBuyer', args)).toMatchObject({ count: -2 })
    await expect(bridge.invoke('write', { ...args, expectedBuyer: b })).rejects.toThrow()
    rows[0]!.remove()
    expect(await bridge.invoke('activeBuyer', args)).toMatchObject({ count: -2 })
    doc.body.prepend(rows[0]!)
    doc
      .querySelector('main')!
      .insertAdjacentHTML(
        'afterbegin',
        '<div><div class="container--x"><div class="left--x"><a href="/item?id=1"><img src="/goods0.jpg"></a></div></div></div>',
      )
    doc.querySelector('.message-text--x')!.textContent = '乙消息'
    expect(await bridge.invoke('activeBuyer', args)).toMatchObject({ count: -2 })
    doc.querySelector<HTMLImageElement>('main img')!.src = '/goods1.jpg'
    expect(await bridge.invoke('activeBuyer', args)).toMatchObject({ nick: b })
    doc.body.prepend(rows[1]!)
    expect(await bridge.invoke('pendingChats', args)).toMatchObject({ pending: [b, a] })
    await expect(bridge.invoke('activateChat', { ...args, target: '同名' })).rejects.toThrow()
    rows[1]!.querySelectorAll('img')[1]!.src = '/goods0.jpg'
    expect(await bridge.invoke('pendingChats', args)).toMatchObject({
      pending: [],
      resolvedRows: 0,
    })
    // Same product image and same sticker preview, but the platform assigns distinct session IDs.
    rows.forEach((row, index) => {
      Object.assign(row, {
        __reactFiber$fixture: { memoizedProps: { sessionInfo: { cid: String(700000 + index) } } },
      })
      row.querySelector('.nick')!.nextElementSibling!.textContent = '[发财啦]'
    })
    const bubble = doc.querySelector('.message-text--x')!
    bubble.classList.add('message-content--x')
    const props = { message: { sessionId: '700000@goofish' } }
    Object.assign(bubble, { __reactFiber$fixture: { memoizedProps: props } })
    expect(await bridge.invoke('pendingChats', args)).toMatchObject({
      pending: ['同名#c:700001', '同名#c:700000'],
    })
    expect(await bridge.invoke('activeBuyer', args)).toMatchObject({ count: -2 })
    props.message.sessionId = '700001@goofish'
    expect(await bridge.invoke('activeBuyer', args)).toMatchObject({ nick: '同名#c:700001' })
  } finally {
    bridge.dispose()
    page.window.close()
  }
})

isolatePlatformCases()
