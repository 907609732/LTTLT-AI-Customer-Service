import { isolatePlatformCases } from './helpers/platform-isolation'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import type { App, BrowserWindow, WebContents, WindowOpenHandlerResponse } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { registerStoreBrowserEnvironment } from '../electron/store-browser'
import { installPddStorePopups } from '../electron/pdd-store-popups'

describe('店铺浏览器环境统一', () => {
  it('同店聊天页和后台页使用实际内核版本、同一持久会话，不伪造版本或复制登录数据', () => {
    const app = new EventEmitter()
    const profileRoot = path.resolve('isolated-browser-profile')
    const session = {
      setUserAgent: vi.fn(),
      getStoragePath: () => path.join(profileRoot, 'Partitions', 'lingtu-yunduo-local-store-a'),
    }
    const page = () => ({
      session,
      getUserAgent: () =>
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) lingtu-ai/1.0.0 Chrome/130.0.6723.191 Electron/33.4.11 Safari/537.36',
      setUserAgent: vi.fn(),
    })
    const stop = registerStoreBrowserEnvironment({
      app: app as unknown as App,
      namespace: 'yunduo-local',
      chromiumVersion: '150.0.7871.250',
      userDataDir: profileRoot,
    })
    const chat = page(),
      backend = page()
    app.emit('web-contents-created', {}, chat as unknown as WebContents)
    app.emit('web-contents-created', {}, backend as unknown as WebContents)
    const ua = chat.setUserAgent.mock.calls[0]?.[0] as string
    expect(ua).toContain('Chrome/150.0.7871.250')
    expect(ua).not.toContain('Electron/')
    expect(ua).not.toContain('lingtu-ai/')
    expect(backend.setUserAgent).toHaveBeenCalledWith(ua)
    expect(session.setUserAgent).toHaveBeenCalledWith(ua, 'zh-CN,zh,en-US,en')
    stop()
    expect(app.listenerCount('web-contents-created')).toBe(0)
  })
  it.each([
    { reason: '主界面无分区', partition: null },
    { reason: '用户资料根目录', partition: '' },
    { reason: '其他账号分区', partition: 'lingtu-managed-b-store-a' },
    { reason: '旧的不合法分区', partition: 'yunduo-shop' },
    { reason: '其他浏览器同名分区', partition: 'other-root' },
  ])('$reason 不改变UA或会话', ({ partition }) => {
    const app = new EventEmitter()
    const stop = registerStoreBrowserEnvironment({
      app: app as unknown as App,
      namespace: 'managed-a',
      chromiumVersion: '150.0.7871.250',
      userDataDir: path.resolve('isolated-browser-profile'),
    })
    const profileRoot = path.resolve('isolated-browser-profile')
    const storagePath =
      partition === null
        ? null
        : partition === ''
          ? profileRoot
          : partition === 'other-root'
            ? path.resolve('other-browser-profile', 'Partitions', 'lingtu-managed-a-store-a')
            : path.join(profileRoot, 'Partitions', partition)
    const session = { getStoragePath: () => storagePath, setUserAgent: vi.fn() }
    const page = { session, setUserAgent: vi.fn() }
    app.emit('web-contents-created', {}, page as unknown as WebContents)
    expect(page.setUserAgent).not.toHaveBeenCalled()
    expect(session.setUserAgent).not.toHaveBeenCalled()
    stop()
  })
})

it('拼多多站内设置用发起店铺的会话打开，站外链接仍由浏览器打开', async () => {
  const origin = 'https://mms.pinduoduo.com'
  let handler!: (details: { url: string }) => WindowOpenHandlerResponse
  const session = {}
  const page = {
    getURL: () => origin + '/chat-merchant/index.html',
    session,
    once: vi.fn(),
    removeListener: vi.fn(),
    setWindowOpenHandler: (use: typeof handler) => {
      handler = use
    },
  }
  const contents = new EventEmitter()
  const child = Object.assign(contents, {
    getURL: () => origin + '/settings',
    setWindowOpenHandler: vi.fn(),
  })
  const destroy = vi.fn()
  const create = vi.fn(
    () =>
      ({
        webContents: child,
        once: vi.fn(),
        isDestroyed: () => false,
        destroy,
      }) as unknown as BrowserWindow,
  )
  const openExternal = vi.fn(async () => {})
  installPddStorePopups(page as unknown as WebContents, create, openExternal)

  const result = handler({ url: origin + '/settings' })
  expect(result.action).toBe('allow')
  if (result.action !== 'allow') throw Error('应允许拼多多设置弹窗')
  expect(result.createWindow?.({ webPreferences: { preload: '/fixture-preload' } })).toBe(child)
  expect(create).toHaveBeenCalledWith({
    webPreferences: {
      session,
      preload: undefined,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
    },
  })
  expect(handler({ url: 'about:blank' }).action).toBe('allow')
  expect(handler({ url: 'https://example.com/settings' }).action).toBe('deny')
  expect(handler({ url: 'file:///C:/settings' }).action).toBe('deny')
  expect(openExternal).toHaveBeenCalledTimes(1)
  expect(openExternal).toHaveBeenCalledWith('https://example.com/settings')
  const event = { preventDefault: vi.fn() }
  contents.emit('will-redirect', event, origin + '/settings/advanced')
  expect(event.preventDefault).not.toHaveBeenCalled()
  contents.emit('will-redirect', event, 'https://example.com/settings')
  expect(event.preventDefault).toHaveBeenCalledTimes(1)
  expect(page.once).toHaveBeenCalledWith('destroyed', expect.any(Function))
  const close = page.once.mock.calls[0]?.[1]
  close()
  expect(destroy).toHaveBeenCalledTimes(1)
})

isolatePlatformCases()
