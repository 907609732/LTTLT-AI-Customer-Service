import { WebContentsView } from 'electron'
import type { BrowserWindow, WebContents } from 'electron'
import { JD_KF_CHAT_URL } from './kf-protocol'

/**
 * 京东客服页宿主：一个店铺一个咚咚 WebContentsView，挂在主窗口内容区。
 *
 * 视图默认隐藏但仍加载并保持连接（backgroundThrottling 关闭），选中该店铺时由
 * `present` 显示在主窗口右侧平台区域，位置与厂商平台视图一致（左侧栏 300、顶栏 72；
 * 引导登录页顶部 216）。同一登录分区（persist:lingtu-assist-…）与京麦商家中心共享登录态，
 * 不读取也不导出 Cookie。
 *
 * 为什么不用独立 BrowserWindow：窗口无法嵌进工作台右侧，用户也看不到客服界面。
 * 同一条咚咚连接由适配器和这个视图共用，人工在这里回复也能被识别为“人工已发送”。
 */

export interface JdKfChatHostLogger {
  debug(message: string): void
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export interface JdKfPresentState {
  storeId: string
  visible: boolean
  layout?: 'default' | 'onboarding-login'
}

export interface JdKfChatHost {
  page(storeId: string): WebContents | undefined
  ensure(store: { id: string; storeName?: string }): Promise<WebContents>
  present(state: JdKfPresentState): void
  close(storeId: string): void
  closeAll(): void
}

export interface JdKfChatHostOptions {
  partitionFor(storeId: string): string
  getParent?(): BrowserWindow | undefined
  logger?: JdKfChatHostLogger
}

const OPEN_TIMEOUT_MS = 25_000
// 与 vendor/lingtu-runtime/electron/platform-host.cjs 的 layoutViews 保持一致：左侧栏固定 300、顶栏 72。
const VIEW_LEFT = 300
const VIEW_TOP = 72
const VIEW_TOP_ONBOARDING = 216

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超时（${timeoutMs}ms）`)), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/** 只允许京东域名的 HTTPS 页面；客服登录页也在同一域名下。 */
export function isAllowedJdChatUrl(input: string): boolean {
  try {
    const url = new URL(input)
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return false
    const host = url.hostname.toLowerCase()
    return host === 'jd.com' || host.endsWith('.jd.com')
  } catch {
    return false
  }
}

export function createJdKfChatHost(options: JdKfChatHostOptions): JdKfChatHost {
  const views = new Map<string, WebContentsView>()
  const opening = new Map<string, Promise<WebContents>>()
  const logger = options.logger
  let presentation: Required<JdKfPresentState> = {
    storeId: '',
    visible: false,
    layout: 'default',
  }
  let resizeWindow: BrowserWindow | null = null

  const parentWindow = (): BrowserWindow | null => {
    const win = options.getParent?.()
    return win && !win.isDestroyed() ? win : null
  }

  const layout = () => {
    const win = parentWindow()
    if (!win) return
    const [width, height] = win.getContentSize()
    const top = presentation.layout === 'onboarding-login' ? VIEW_TOP_ONBOARDING : VIEW_TOP
    const bounds = {
      x: VIEW_LEFT,
      y: top,
      width: Math.max(0, width - VIEW_LEFT),
      height: Math.max(0, height - top),
    }
    for (const [storeId, view] of views) {
      if (view.webContents.isDestroyed()) continue
      const visible =
        presentation.visible &&
        storeId === presentation.storeId &&
        bounds.width > 0 &&
        bounds.height > 0
      view.setVisible(visible)
      if (visible) view.setBounds(bounds)
    }
  }

  const bindResize = () => {
    const win = parentWindow()
    if (!win || win === resizeWindow) return
    resizeWindow?.removeListener('resize', layout)
    resizeWindow = win
    win.on('resize', layout)
  }

  const page = (storeId: string): WebContents | undefined => {
    const view = views.get(storeId)
    if (!view || view.webContents.isDestroyed()) {
      views.delete(storeId)
      return undefined
    }
    return view.webContents
  }

  const ensure = (store: { id: string; storeName?: string }): Promise<WebContents> => {
    const existing = page(store.id)
    if (existing) {
      bindResize()
      layout()
      return Promise.resolve(existing)
    }
    const pending = opening.get(store.id)
    if (pending) return pending
    const job = (async () => {
      const win = parentWindow()
      if (!win) throw new Error('主窗口尚未就绪，无法打开京东客服页')
      const view = new WebContentsView({
        webPreferences: {
          partition: options.partitionFor(store.id),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          spellcheck: false,
          // 视图隐藏时也要保持渲染和 WebSocket 心跳，否则咚咚会以为自己离线。
          backgroundThrottling: false,
        },
      })
      views.set(store.id, view)
      win.contentView.addChildView(view)
      view.setVisible(false)
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      view.webContents.on('will-navigate', (event, url) => {
        if (!isAllowedJdChatUrl(url)) event.preventDefault()
      })
      view.webContents.once('destroyed', () => {
        if (views.get(store.id) === view) views.delete(store.id)
        layout()
      })
      try {
        await withTimeout(
          view.webContents.loadURL(JD_KF_CHAT_URL),
          OPEN_TIMEOUT_MS,
          '打开京东客服页面',
        )
      } catch (error) {
        views.delete(store.id)
        try {
          win.contentView.removeChildView(view)
        } catch {
          /* 窗口已销毁时无需再移除。 */
        }
        if (!view.webContents.isDestroyed()) view.webContents.close()
        logger?.warn(`京东客服页面打开失败（${store.storeName || store.id}）：${messageOf(error)}`)
        throw new Error(`打开京东客服页面失败：${messageOf(error)}`)
      }
      bindResize()
      layout()
      logger?.info(`京东客服页面已加载（${store.storeName || store.id}）`)
      return view.webContents
    })().finally(() => {
      opening.delete(store.id)
    })
    opening.set(store.id, job)
    return job
  }

  const present = (state: JdKfPresentState) => {
    const next = {
      storeId: String(state.storeId || ''),
      visible: state.visible === true,
      layout: (state.layout === 'onboarding-login' ? 'onboarding-login' : 'default') as
        | 'default'
        | 'onboarding-login',
    }
    const becameVisible =
      next.visible && (!presentation.visible || next.storeId !== presentation.storeId)
    presentation = next
    bindResize()
    layout()
    if (becameVisible)
      logger?.info(
        `展示京东客服页（${next.storeId}，视图${views.has(next.storeId) ? '已' : '未'}创建）`,
      )
  }

  const close = (storeId: string) => {
    const view = views.get(storeId)
    views.delete(storeId)
    if (!view) return
    const win = parentWindow()
    try {
      win?.contentView.removeChildView(view)
    } catch {
      /* 窗口已销毁。 */
    }
    try {
      if (!view.webContents.isDestroyed()) view.webContents.close()
    } catch {
      /* 已经关闭。 */
    }
  }

  return {
    page,
    ensure,
    present,
    close,
    closeAll() {
      for (const storeId of [...views.keys()]) close(storeId)
      resizeWindow?.removeListener('resize', layout)
      resizeWindow = null
    },
  }
}
