import { bundledProjectRoot } from './bundled-project-root'
import { app, BrowserWindow, shell } from 'electron'
import path from 'node:path'
import { isExternalUrl } from './policy'
import { isRendererFileUrl } from './renderer-origin'
import { PRODUCT_NAME } from '../src/shared/brand'

export const rendererPath = path.join(__dirname, '..', 'dist', 'index.html')

/**
 * `electron:dev` only rebuilds the main process and then runs Vite, so dist/ can
 * be absent or stale there. The source icon therefore comes from public/, while a
 * packaged app reads the copy that Vite places inside app.asar. Keeping the two
 * roots explicit prevents the window from silently falling back to the Electron
 * icon when dist/lingtu-ai.ico is missing.
 */
export function resolveAppIconPath(options: {
  packaged: boolean
  resourcesPath: string
  sourceRoot: string
}): string {
  return options.packaged
    ? path.join(options.resourcesPath, 'app.asar', 'dist', 'lingtu-ai.ico')
    : path.join(options.sourceRoot, 'src', 'UI', 'public', 'lingtu-ai.ico')
}

export const appIconPath = resolveAppIconPath({
  packaged: app?.isPackaged === true,
  resourcesPath: process.resourcesPath,
  sourceRoot: bundledProjectRoot,
})
const appWebContents = new Set<number>()
export const isAppWebContents = (id: number): boolean => appWebContents.has(id)

/**
 * 使用系统标题栏的子窗口（知识库、AI辅助中心、实时日志）。这些窗口由系统负责拖动和缩放，
 * 渲染端自绘拖动（win:begin-move → 连续 setPosition）对它们一律拒绝：Windows 缩放比例非 100% 时，
 * 对窗口反复 setPosition 会让窗口逐渐变宽，表现为「在空白处拖一下窗口往旁边扩展」。
 */
const nativeFrameWindows = new WeakSet<BrowserWindow>()
export const hasNativeFrame = (win: BrowserWindow): boolean => nativeFrameWindows.has(win)

export function getDevUrl(): string | undefined {
  const raw = process.env.VITE_DEV_SERVER_URL
  if (!raw) return undefined
  const url = new URL(raw)
  if (url.origin !== 'http://127.0.0.1:5173' || url.pathname !== '/' || url.search || url.hash)
    throw new Error('开发服务器必须使用 http://127.0.0.1:5173')
  return url.href
}

export function isTrustedRenderer(url: string, devUrl = getDevUrl()): boolean {
  try {
    const current = new URL(url)
    if (devUrl) return current.origin === new URL(devUrl).origin
    return isRendererFileUrl(current.href, rendererPath)
  } catch {
    return false
  }
}

/** 生产启动与冒烟复用同一窗口及导航策略。 */
export function createWindow(
  options: {
    smoke?: boolean
    auxiliary?: boolean
    startMaximized?: boolean
    compact?: boolean
    native?: boolean
    startupAgreement?: boolean
    knowledge?: boolean
    parent?: BrowserWindow
    /** Source-only advanced log window; app.isPackaged remains the main-process authority. */
    developerDebug?: boolean
  } = {},
): BrowserWindow {
  const auxiliary = options.auxiliary === true
  const compact = options.compact === true
  const agreement = options.startupAgreement === true
  const native = Boolean(options.native || options.knowledge || agreement)
  const win = new BrowserWindow({
    width: agreement ? 740 : compact ? 340 : auxiliary ? 300 : 1440,
    height: agreement ? 620 : compact ? 300 : auxiliary ? 900 : 920,
    minWidth: options.knowledge || agreement ? 540 : compact ? 340 : auxiliary ? 300 : 1160,
    maxWidth: auxiliary ? 300 : undefined,
    minHeight: options.knowledge || agreement ? 420 : compact ? 300 : auxiliary ? 420 : 720,
    maximizable: !auxiliary && !compact && !agreement,
    resizable: !compact,
    parent: options.parent,
    skipTaskbar: compact,
    frame: native,
    autoHideMenuBar: native || auxiliary,
    show: false,
    backgroundColor: options.knowledge ? '#ffffff' : '#f4f6fb',
    title: agreement ? '使用前请阅读 · ' + PRODUCT_NAME : PRODUCT_NAME,
    icon: appIconPath,
    webPreferences: {
      additionalArguments: app.isPackaged ? ['--lingtu-packaged'] : [],
      preload: path.join(
        __dirname,
        options.developerDebug && !app.isPackaged ? 'developer-preload.cjs' : 'preload.cjs',
      ),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      backgroundThrottling: false,
      ...(auxiliary ? { autoplayPolicy: 'no-user-gesture-required' as const } : {}),
      offscreen: options.smoke ?? false,
    },
  })
  const id = win.webContents.id
  appWebContents.add(id)
  if (native) nativeFrameWindows.add(win)
  if (native || auxiliary) win.removeMenu()
  win.webContents.once('destroyed', () => appWebContents.delete(id))
  if (!options.smoke && !auxiliary && !compact)
    win.once('ready-to-show', () => {
      if (options.startMaximized) win.maximize()
      win.show()
    })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!agreement && isExternalUrl(url)) void shell.openExternal(url).catch(console.error)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (agreement || !isTrustedRenderer(url)) event.preventDefault()
  })
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  )
  return win
}

export async function loadRenderer(win: BrowserWindow, route?: string): Promise<void> {
  const devUrl = getDevUrl()
  if (devUrl) {
    const url = new URL(devUrl)
    if (route) url.hash = route
    await win.loadURL(url.href)
  } else await win.loadFile(rendererPath, route ? { hash: route } : undefined)
}
