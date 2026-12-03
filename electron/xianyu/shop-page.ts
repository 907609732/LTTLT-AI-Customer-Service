import type { WebContents } from 'electron'
import { z } from 'zod'
import type { XianyuBridge } from './adapter'

export async function checkShopSession(
  bridge: XianyuBridge,
  sellerId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const state = z.object({ loggedIn: z.boolean(), needles: z.array(z.string()) }).parse(
    await bridge.invoke('sessionState', {
      cookie: 'unb',
      needles: ['请完成安全验证', '请滑动验证'],
    }),
  )
  if (state.needles.length) throw Error('闲鱼要求人工验证，请在店铺页面完成后重试')
  if (!state.loggedIn) throw Error('请先登录当前闲鱼店铺')
  const identity = z
    .object({ found: z.boolean(), value: z.string() })
    .parse(await bridge.invoke('cookieValue', { name: 'unb' }))
  if (!identity.found || identity.value !== sellerId) throw Error('闲鱼店铺身份已变化，请重新读取')
}

/** Open a read-only platform page in the shop session without navigating the chat window. */
export async function withShopPage<T>(
  source: WebContents,
  createBridge: (wc: WebContents) => XianyuBridge,
  url: URL,
  read: (page: WebContents, bridge: XianyuBridge) => Promise<T>,
  signal: AbortSignal,
) {
  const { BrowserWindow } = await import('electron')
  signal.throwIfAborted()
  if (source.isDestroyed() || url.origin !== 'https://www.goofish.com')
    throw Error('请先打开并登录当前闲鱼店铺')
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: {
      session: source.session,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  const close = () => {
    if (!win.isDestroyed()) win.destroy()
  }
  signal.addEventListener('abort', close, { once: true })
  source.once('destroyed', close)
  const page = win.webContents
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  const bridge = createBridge(page)
  try {
    await win.loadURL(url.href)
    return await read(page, bridge)
  } finally {
    signal.removeEventListener('abort', close)
    source.removeListener('destroyed', close)
    bridge.dispose?.()
    close()
  }
}
