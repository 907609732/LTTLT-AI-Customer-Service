import type { WebContents } from 'electron'
import { JD_KF_HOOK_VERSION, JD_KF_HOST_RE } from './kf-protocol'
import { jdKfHookSource } from './kf-hook'

/**
 * 京东客服页面桥的 Electron 侧传输层。
 *
 * 京东客服页只在“建连之前”才能被接管，所以注入走 `Page.addScriptToEvaluateOnNewDocument`
 * 后重载一次（与逆向文档里的 CDP 抓包方式一致）；调试器被 DevTools 占用时退回晚注入，
 * 此时只能等页面下一次重连，绝不再重载或重试发送。
 *
 * 只注入 dongdong.jd.com；不读取 Cookie、密码或请求头。
 */

export interface JdKfBridgeLogger {
  debug(message: string): void
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export interface JdKfBridge {
  invoke<T>(op: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>
  ensureInjected(options?: { reload?: boolean }): Promise<{ injected: boolean; early: boolean }>
  getURL(): string
  focus(): void
  isAlive(): boolean
  dispose(): void
}

const DEFAULT_TIMEOUT_MS = 10_000
const INJECT_WAIT_MS = 15_000
const POLL_MS = 250

const PROBE_EXPRESSION = `(function () {
  var api = window.__jdKf;
  return !!(api && api.version === ${JD_KF_HOOK_VERSION} && typeof api.status === 'function');
})()`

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

interface PageReply {
  __value?: unknown
  __missing?: unknown
  __error?: unknown
}

export class JdKfPageBridge implements JdKfBridge {
  readonly #webContents: WebContents
  readonly #logger: JdKfBridgeLogger
  #source: string | undefined
  #attached = false
  #earlyInstalled = false
  #disposed = false

  constructor(webContents: WebContents, logger: JdKfBridgeLogger) {
    this.#webContents = webContents
    this.#logger = logger
    webContents.once('destroyed', () => this.dispose())
  }

  isAlive(): boolean {
    return !this.#disposed && !this.#webContents.isDestroyed()
  }

  getURL(): string {
    if (!this.isAlive()) return ''
    try {
      return this.#webContents.getURL()
    } catch {
      return ''
    }
  }

  focus(): void {
    if (this.isAlive()) this.#webContents.focus()
  }

  async ensureInjected(
    options: { reload?: boolean } = {},
  ): Promise<{ injected: boolean; early: boolean }> {
    const webContents = this.#live()
    this.#assertHost()
    if (await this.#probe()) return { injected: true, early: this.#earlyInstalled }
    // 默认允许重载：不加这一步，页面自己的 WebSocket 在钩子装上之前就已经建好了。
    if (options.reload !== false && !this.#earlyInstalled) {
      try {
        const debuggerApi = webContents.debugger
        if (!debuggerApi.isAttached()) {
          debuggerApi.attach('1.3')
          this.#attached = true
        }
        await debuggerApi.sendCommand('Page.enable')
        await debuggerApi.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
          source: this.#hookSource(),
        })
        this.#earlyInstalled = true
        this.#logger.info('京东客服页钩子已注册，重载页面以接管 WebSocket')
        await webContents.reload()
      } catch (error) {
        // DevTools 已占用调试通道时只能晚注入；此时发出的帧和已建立的连接都看不到。
        this.#logger.warn(`京东客服页无法提前注入：${messageOf(error)}`)
        await webContents.executeJavaScript(this.#hookSource(), false)
      }
    } else {
      await webContents.executeJavaScript(this.#hookSource(), false)
    }
    const deadline = Date.now() + INJECT_WAIT_MS
    while (Date.now() < deadline) {
      if (!this.isAlive()) throw new Error('京东客服页面已关闭')
      if (await this.#probe()) return { injected: true, early: this.#earlyInstalled }
      await sleep(POLL_MS)
    }
    throw new Error('京东客服页钩子未生效；页面可能未登录、被安全策略拦截或正在跳转')
  }

  async invoke<T>(
    op: string,
    args: Record<string, unknown> = {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    const webContents = this.#live()
    this.#assertHost()
    const request = JSON.stringify(args)
    const expression = `(function () {
      var api = window.__jdKf;
      if (!api || api.version !== ${JD_KF_HOOK_VERSION}) return Promise.resolve({__missing: 'hook'});
      var fn = api[${JSON.stringify(op)}];
      if (typeof fn !== 'function') return Promise.resolve({__missing: ${JSON.stringify(op)}});
      try {
        return Promise.resolve(fn(${request})).then(function (value) {
          return {__value: value === undefined ? null : value};
        }, function (error) {
          return {__error: String((error && error.message) || error)};
        });
      } catch (error) {
        return Promise.resolve({__error: String((error && error.message) || error)});
      }
    })()`
    let reply: PageReply | undefined
    try {
      reply = (await withTimeout(
        webContents.executeJavaScript(expression, false),
        timeoutMs + 5_000,
        `京东客服页面调用 ${op}`,
      )) as PageReply | undefined
    } catch (error) {
      throw new Error(`京东客服页面调用失败（${op}）：${messageOf(error)}`)
    }
    if (!reply || typeof reply !== 'object') throw new Error(`京东客服页面回包异常（${op}）`)
    if (reply.__missing !== undefined)
      throw Object.assign(new Error(`京东客服页钩子缺失（${String(reply.__missing)}）`), {
        code: 'hook_missing',
      })
    if (reply.__error !== undefined)
      throw new Error(`京东客服页面拒绝调用（${op}）：${String(reply.__error)}`)
    return reply.__value as T
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    if (this.#attached && !this.#webContents.isDestroyed()) {
      try {
        if (this.#webContents.debugger.isAttached()) this.#webContents.debugger.detach()
      } catch {
        /* 页面销毁时调试器可能已自动分离。 */
      }
    }
    this.#attached = false
  }

  #live(): WebContents {
    if (!this.isAlive()) throw new Error('京东客服页面尚未打开')
    return this.#webContents
  }

  #assertHost(): void {
    let url: URL
    try {
      url = new URL(this.getURL())
    } catch {
      throw new Error('京东客服页面地址不可识别')
    }
    if (url.protocol !== 'https:' || url.port || !JD_KF_HOST_RE.test(url.hostname.toLowerCase()))
      throw new Error(`拒绝向非京东客服页面注入：${url.hostname}`)
  }

  async #probe(): Promise<boolean> {
    try {
      return Boolean(
        await withTimeout(
          this.#webContents.executeJavaScript(PROBE_EXPRESSION, false),
          3_000,
          '京东客服页探测',
        ),
      )
    } catch {
      return false
    }
  }

  #hookSource(): string {
    if (!this.#source) this.#source = jdKfHookSource()
    return this.#source
  }
}

export function createJdKfPageBridge(
  webContents: WebContents,
  logger: JdKfBridgeLogger,
): JdKfPageBridge {
  return new JdKfPageBridge(webContents, logger)
}
