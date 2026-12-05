// @vitest-environment node
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { developerDebugChannels } from '../src/shared/contracts/developer-debug'
import { registerBusinessIpc } from '../electron/business-ipc'
import { createGmRegistry } from '../electron/developer-debug/gm'
import { registerDeveloperDebugIpc } from '../electron/developer-debug/ipc'
import type { LocalRuntime } from '../electron/local-runtime'
import { createWindow, rendererPath } from '../electron/windows'

const electron = vi.hoisted(() => {
  const contents = {
    id: 1,
    mainFrame: { url: '' },
    once: vi.fn(),
    on: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    session: { setPermissionRequestHandler: vi.fn() },
  }
  const window = { webContents: contents, isDestroyed: () => false, removeMenu: vi.fn() }
  return {
    contents,
    window,
    app: { isPackaged: false },
    options: vi.fn(),
    handlers: new Map<string, (event: unknown) => unknown>(),
    on: vi.fn(),
  }
})
vi.mock('electron', () => ({
  app: electron.app,
  BrowserWindow: class {
    constructor(options: unknown) {
      electron.options(options)
      return electron.window
    }
    static fromWebContents() {
      return electron.window
    }
  },
  ipcMain: {
    handle: (name: string, handler: (event: unknown) => unknown) =>
      electron.handlers.set(name, handler),
    removeHandler: (name: string) => electron.handlers.delete(name),
    on: electron.on,
    removeListener: vi.fn(),
  },
  shell: {},
}))

beforeEach(() => {
  vi.stubEnv('VITE_DEV_SERVER_URL', '')
  electron.app.isPackaged = false
  vi.clearAllMocks()
})
afterEach(() => vi.unstubAllEnvs())

it('业务 IPC 只接受应用窗口的可信主 frame', () => {
  createWindow({ smoke: true })
  const mainFrame = electron.contents.mainFrame
  mainFrame.url = `${pathToFileURL(rendererPath).href}#/shop/manage`
  const snapshot = vi.fn(() => ({ fixture: true }))
  const dispose = registerBusinessIpc({
    snapshot,
    subscribe: () => () => {},
  } as unknown as LocalRuntime)
  try {
    const invoke = electron.handlers.get('business:snapshot')!
    expect(invoke({ sender: electron.contents, senderFrame: mainFrame })).toEqual({ fixture: true })
    expect(() => invoke({ sender: electron.contents, senderFrame: { ...mainFrame } })).toThrow(
      '不允许',
    )
    expect(() => invoke({ sender: { id: 2, mainFrame }, senderFrame: mainFrame })).toThrow('不允许')
    mainFrame.url = 'https://platform.example.test/'
    expect(() => invoke({ sender: electron.contents, senderFrame: mainFrame })).toThrow('不允许')
    expect(snapshot).toHaveBeenCalledTimes(1)
  } finally {
    dispose()
  }
})

it('打包窗口强制普通 preload 和隔离设置，关闭 GM、终端及能力查询通道', () => {
  electron.app.isPackaged = true
  createWindow({ smoke: true, developerDebug: true })
  expect(electron.options).toHaveBeenCalledWith(
    expect.objectContaining({
      webPreferences: expect.objectContaining({
        preload: expect.stringMatching(/[/\\]preload\.cjs$/),
        additionalArguments: ['--lingtu-packaged'],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      }),
    }),
  )
  const runtime = vi.fn()
  const dispose = registerDeveloperDebugIpc({ enabled: false, runtime })
  try {
    for (const channel of Object.values(developerDebugChannels))
      expect(electron.handlers.has(channel)).toBe(false)
    expect(electron.on).not.toHaveBeenCalled()
    expect(runtime).not.toHaveBeenCalled()
  } finally {
    dispose()
  }
})

it('源码版调试日志保留诊断文字并脱敏模拟凭据', async () => {
  const unavailable = () => {
    throw Error('意外访问弹窗')
  }
  const registry = createGmRegistry({
    workspaceId: 'debug-fixture',
    appVersion: 'test',
    stores: () => [],
    logs: () => [
      {
        id: 'row',
        at: 100,
        storeId: 'shop',
        storeName: '测试店',
        uid: '',
        buyerName: '',
        kind: 'model',
        text: '请求超时 Authorization: Bearer example-auth-value api_key=example-api-value cookie=example-cookie-value sk-faketestkey123',
      },
    ],
    popup: { status: unavailable, set: unavailable },
    terminal: () => ({ connected: false, cwd: '', sessionId: '' }),
  })
  const result = await registry.run({ workspaceId: 'debug-fixture', input: 'logs 1' })
  expect(result.ok).toBe(true)
  expect(result.text).toContain('请求超时')
  expect(result.text).toContain('已隐藏')
  expect(result.text).not.toMatch(/example-(?:auth|api|cookie)-value|faketestkey123/)
})
