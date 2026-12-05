import type { WebContents } from 'electron'
import {
  JD_KF_PLATFORM_ID,
  JD_KF_PLATFORM_NAME,
  type JdKfEvent,
  type JdKfMerchantSent,
  type JdKfMessage,
  type JdKfOutboxEntry,
  type JdKfSendResult,
  type JdKfStatus,
  type JdKfThread,
} from './kf-protocol'
import { createJdKfPageBridge, type JdKfBridge, type JdKfBridgeLogger } from './kf-bridge'

/**
 * 京东客服适配器（Adapter Contract v2，accessMode = client-inject）。
 *
 * 与拼多多/闲鱼的差异：京东客服网页版的回复不调用 HTTP 接口，也不自行拼 WebSocket 信封，
 * 而是通过页面 UI 发送：选中该买家的会话 → 写入输入框 → 点页面自己的「发送」。这样平台看到的
 * 是一次正常客服接待，不会因为接口代发而被当成“没人接待”。发送后看页面自己发出的那一帧和
 * 服务端 `ack` 回执确认送达；没有回执就报 `send_unconfirmed`，绝不重发。
 *
 * 页面由本地运行时用同一登录分区的隐藏窗口提供（kf-window.ts），core 不建窗口，
 * 所以 accessMode 不是 webview：页面没打开或没登录时返回 hook_not_ready，由引擎等待。
 */

const ACCESS_MODE = 'client-inject'
const DEFAULT_CONFIRM_TIMEOUT_MS = 8_000
const DEFAULT_AUTH_POLL_MS = 5_000

type JdKfFailureReason = 'hook_not_ready' | 'input_not_found' | 'input_busy' | 'send_unconfirmed'
type JdKfResult = { ok: true } & Record<string, unknown>
type JdKfFailure = { ok: false; reason: JdKfFailureReason; detail: string }

const ok = (extra: Record<string, unknown> = {}): JdKfResult => ({ ok: true, ...extra })
const fail = (reason: JdKfFailureReason, detail: string): JdKfFailure => ({
  ok: false,
  reason,
  detail: detail.slice(0, 300),
})

const defaultLogger: JdKfBridgeLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

export interface JdKfStore {
  id: string
  storeName?: string
  platform?: string
}

export interface JdKfAdapterOptions {
  store: JdKfStore
  /** 测试或宿主已建好桥时直接注入。 */
  bridge?: JdKfBridge
  getWebContents?: () => WebContents | null
  /** 页面尚未打开时按需创建隐藏客服窗口；返回同一个店铺的 WebContents。 */
  ensurePage?: () => Promise<WebContents>
  logger?: JdKfBridgeLogger
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  authPollMs?: number
  confirmTimeoutMs?: number
  /** 登录态从无到有时通知宿主补跑打开流程（消息监控按新的登录态启动）。 */
  onAuthenticated?: () => void
}

export class JdKfAdapter {
  readonly id = JD_KF_PLATFORM_ID
  readonly accessMode = ACCESS_MODE
  readonly platform = JD_KF_PLATFORM_ID
  readonly platformName = JD_KF_PLATFORM_NAME
  readonly storeId: string
  readonly storeName: string

  #directBridge: JdKfBridge | undefined
  #bridge: JdKfBridge | undefined
  #bridgeOwner: WebContents | null = null
  #getWebContents: (() => WebContents | null) | undefined
  #ensurePage: (() => Promise<WebContents>) | undefined
  #logger: JdKfBridgeLogger
  #now: () => number
  #sleep: (ms: number) => Promise<void>
  #authPollMs: number
  #confirmTimeoutMs: number
  #onAuthenticated: (() => void) | undefined
  #authTimer: NodeJS.Timeout | undefined
  #polling = false
  #authenticated: boolean | null = null
  #lastStatus: JdKfStatus | null = null
  #waiter = ''
  #lastPageError = ''
  #claimed = new Map<string, string[]>()
  lastFailure: { method: string; reason: string; detail: string; at: number } | null = null

  constructor(options: JdKfAdapterOptions) {
    this.storeId = String(options.store.id)
    this.storeName = String(options.store.storeName || options.store.id)
    this.#directBridge = options.bridge
    this.#getWebContents = options.getWebContents
    this.#ensurePage = options.ensurePage
    this.#logger = options.logger || defaultLogger
    this.#now = options.now || Date.now
    this.#sleep = options.sleep || sleep
    this.#authPollMs =
      Number.isFinite(options.authPollMs) && Number(options.authPollMs) > 0
        ? Number(options.authPollMs)
        : DEFAULT_AUTH_POLL_MS
    this.#confirmTimeoutMs =
      Number.isFinite(options.confirmTimeoutMs) && Number(options.confirmTimeoutMs) >= 0
        ? Number(options.confirmTimeoutMs)
        : DEFAULT_CONFIRM_TIMEOUT_MS
    this.#onAuthenticated = options.onAuthenticated
  }

  supports(): JdKfResult {
    return ok()
  }

  /** 平台网页缩放只接受适配器自己的页面；与拼多多/闲鱼的 `_wc` 同名。 */
  _wc(): WebContents | null {
    if (this.#bridgeOwner && !this.#bridgeOwner.isDestroyed()) return this.#bridgeOwner
    return this.#getWebContents?.() ?? null
  }

  /** 渲染层登录态：null 表示尚未检查，不能把“没检查”显示成“未登录”。 */
  authenticated(): boolean | null {
    return this.#authenticated
  }

  /* ------------------------------------------------------------------ *
   * 契约：ensure / preparePending / pendingSnapshot / conversationHistory
   * ------------------------------------------------------------------ */
  async ensure(): Promise<JdKfResult | JdKfFailure> {
    try {
      const bridge = await this.#bridgeOrNull()
      if (!bridge)
        return fail(
          'hook_not_ready',
          this.#lastPageError || '请先打开当前京麦店铺，京东客服页会随店铺一起准备',
        )
      await bridge.ensureInjected({ reload: true })
      const status = await bridge.invoke<JdKfStatus>('status', {}, 8_000)
      this.#applyStatus(status)
      this.#startAuthPolling()
      if (!status || status.ready !== true) return fail('hook_not_ready', readinessDetail(status))
      return ok({
        platform: this.id,
        shellVerified: status.shell.verified === true,
        waiterSource: status.waiterSource,
      })
    } catch (error) {
      this.#setAuthenticated(null)
      this.#startAuthPolling()
      return fail('hook_not_ready', `京东客服页面未就绪：${messageOf(error)}`)
    }
  }

  async preparePending(): Promise<JdKfResult | JdKfFailure> {
    try {
      const pending = await this.#invoke<{ count: number; items: JdKfThread[] }>(
        'pending',
        {},
        6_000,
      )
      return ok({ count: Number(pending?.count) || 0 })
    } catch (error) {
      return fail('hook_not_ready', `读取京东客服待回复会话失败：${messageOf(error)}`)
    }
  }

  async pendingSnapshot(): Promise<JdKfResult | JdKfFailure> {
    try {
      const pending = await this.#invoke<{ count: number; items: JdKfThread[] }>(
        'pending',
        {},
        6_000,
      )
      const uids = (Array.isArray(pending?.items) ? pending.items : [])
        .map((thread) => String(thread?.uid || ''))
        .filter((uid) => uid && !this.#claimed.has(uid))
      return ok({ count: uids.length, uids })
    } catch (error) {
      return fail('hook_not_ready', `读取京东客服待回复会话失败：${messageOf(error)}`)
    }
  }

  async popPending(): Promise<{
    uid: string
    messages: JdKfMessage[]
    username: string
    claimedAt: number
  } | null> {
    const pending = await this.#invoke<{ items: JdKfThread[] }>('pending', {}, 6_000).catch(
      (error: unknown) => {
        this.#logger.debug(`京东客服待回复读取失败：${messageOf(error)}`)
        return null
      },
    )
    for (const thread of Array.isArray(pending?.items) ? pending.items : []) {
      const uid = String(thread?.uid || '')
      if (!uid || this.#claimed.has(uid)) continue
      const messages = (Array.isArray(thread.messages) ? thread.messages : []).filter(
        (message) => message.from === 'buyer',
      )
      if (!messages.length) continue
      this.#claimed.set(uid, messages.map((message) => message.msgId).filter(Boolean))
      return {
        uid,
        messages,
        username: String(thread.username || uid),
        claimedAt: this.#now(),
      }
    }
    return null
  }

  async conversationHistory(
    uid: string,
    options: { limit?: number } = {},
  ): Promise<JdKfResult | JdKfFailure> {
    if (!uid) return fail('input_not_found', '缺少买家标识')
    const limit = Number(options.limit) > 0 ? Math.min(Number(options.limit), 100) : 50
    try {
      const result = await this.#invoke<{ messages: JdKfMessage[] }>(
        'messages',
        { uid: String(uid), limit },
        6_000,
      )
      return ok({ messages: Array.isArray(result?.messages) ? result.messages : [] })
    } catch (error) {
      return fail('hook_not_ready', `读取京东客服会话失败：${messageOf(error)}`)
    }
  }

  /* ------------------------------------------------------------------ *
   * 契约：release / discard / popMerchantSent / syncAiEnabled / focusConversation
   * ------------------------------------------------------------------ */
  async release(uid: string): Promise<JdKfResult | JdKfFailure> {
    if (!uid) return fail('input_not_found', '缺少买家标识')
    this.#claimed.delete(String(uid))
    return ok({ released: true })
  }

  async discard(uid: string): Promise<JdKfResult | JdKfFailure> {
    if (!uid) return fail('input_not_found', '缺少买家标识')
    const key = String(uid)
    const msgIds = this.#claimed.get(key) ?? []
    this.#claimed.delete(key)
    if (!msgIds.length) return ok({ discarded: true })
    try {
      const result = await this.#invoke<{ acked: number }>('ack', { uid: key, msgIds }, 6_000)
      return ok({ discarded: true, acked: Number(result?.acked) || 0 })
    } catch (error) {
      // 页面暂时不可读时仍视为已丢弃：宁可少回一条，也不能把同一批买家消息重复交给引擎。
      this.#logger.warn(`京东客服消息确认失败：${messageOf(error)}`)
      return ok({ discarded: true, acked: 0 })
    }
  }

  async popMerchantSent(): Promise<{ uid: string; message: JdKfMessage }[]> {
    try {
      const result = await this.#invoke<{ items: JdKfMerchantSent[] }>('merchantSent', {}, 5_000)
      return (Array.isArray(result?.items) ? result.items : []).filter(
        (item) => item && item.uid && item.message,
      ) as { uid: string; message: JdKfMessage }[]
    } catch (error) {
      this.#logger.debug(`读取京东客服人工已发消息失败：${messageOf(error)}`)
      return []
    }
  }

  async syncAiEnabled(_enabled: boolean): Promise<JdKfResult> {
    return ok()
  }

  async focusConversation(uid: string): Promise<JdKfResult | JdKfFailure> {
    if (!uid) return fail('input_not_found', '缺少买家标识')
    try {
      const result = await this.#invoke<{ ok: boolean; focused: boolean }>(
        'focus',
        { uid: String(uid) },
        6_000,
      )
      if (!result?.ok) {
        this.#logger.warn(`京东客服定位会话失败：${uid}`)
        return fail('input_not_found', '京东客服会话列表里没有该买家')
      }
      return ok({ focused: result.focused === true })
    } catch (error) {
      return fail('input_not_found', `定位京东客服会话失败：${messageOf(error)}`)
    }
  }

  /* ------------------------------------------------------------------ *
   * 契约：sendText / sendImage / sendVideo
   * ------------------------------------------------------------------ */
  async sendText(
    uid: string,
    text: string,
    options: { isCurrent?: () => boolean } = {},
  ): Promise<JdKfResult | JdKfFailure> {
    if (!uid) throw new TypeError('sendText: uid 不能为空')
    const content = String(text ?? '').trim()
    if (!content) throw new TypeError('sendText: text 不能为空')
    if (options?.isCurrent && !options.isCurrent()) return fail('input_not_found', '发送授权已失效')
    let sent: JdKfSendResult
    try {
      sent = await this.#invoke<JdKfSendResult>(
        'sendText',
        {
          uid: String(uid),
          text: content,
        },
        8_000,
        false,
      )
    } catch (error) {
      // 信封可能已经写进连接；结果未知时不重发。
      return fail('send_unconfirmed', `发送结果未知，未重复发送：${messageOf(error)}`)
    }
    if (!sent || sent.ok !== true) {
      const code = sent && sent.ok === false ? sent.code : 'send_failed'
      const detail = sent && sent.ok === false ? String(sent.detail || '') : ''
      this.#logger.warn(`京东客服发送失败（${code}）：${detail || '无详情'}，会话 ${uid}`)
      if (code === 'conversation_not_found' || code === 'ui_unavailable') {
        const status = await this.#invoke<JdKfStatus>('status', {}, 4_000).catch(() => null)
        if (status)
          this.#logger.warn(
            `京东客服发送诊断：waiter=${status.waiter}（${status.waiterSource}）帧结构=${JSON.stringify(status.shapes)}`,
          )
        const threads = await this.#invoke<{ threads: JdKfThread[] }>('threads', {}, 4_000).catch(
          () => null,
        )
        const thread = threads?.threads.find((item) => item.uid === String(uid))
        this.#logger.warn(
          `京东客服会话店号=${thread?.venderId || '空'} 候选=${JSON.stringify(thread?.venderCandidates ?? [])} 会话标识=${JSON.stringify(thread?.sessionIds ?? [])} 消息数=${thread?.messages.length ?? 0}`,
        )
      }
      switch (code) {
        case 'conversation_not_found':
          return fail('input_not_found', detail || '京东客服会话列表里没有该买家，未发送')
        case 'ui_unavailable':
          return fail('hook_not_ready', detail || '京东客服页面输入框或发送按钮不可用，未发送')
        case 'duplicate':
          return fail('input_busy', detail || '短时间内已发送相同内容，未重复发送')
        case 'input_invalid':
          return fail('input_not_found', detail || '发送内容无效')
        default:
          return fail('send_unconfirmed', detail || '页面发送失败，结果未知，未重复发送')
      }
    }
    const confirmed = await this.#awaitConfirmation(String(sent.uid), content, Number(sent.at))
    if (confirmed) {
      this.#logger.info(
        `京东客服已发送（${sent.uid}）msgId=${confirmed.msgId || '—'} venderId=${sent.venderId}`,
      )
      return ok({ msgId: confirmed.msgId, confirmed: true, venderId: sent.venderId })
    }
    return fail(
      'send_unconfirmed',
      '已通过京东客服页面发送，但没有观察到服务端回执；请人工核对，未重复发送',
    )
  }

  async sendImage(): Promise<JdKfFailure> {
    return fail('input_not_found', '京东客服网页版尚未接入图片发送')
  }

  async sendVideo(): Promise<JdKfFailure> {
    return fail('input_not_found', '京东客服网页版尚未接入视频发送')
  }

  /* ------------------------------------------------------------------ *
   * 扩展：消息监控 / 诊断（core 不依赖）
   * ------------------------------------------------------------------ */
  async drainEvents(
    params: { sinceSeq?: number } = {},
  ): Promise<JdKfResult | (JdKfFailure & { seq: number })> {
    try {
      const result = await this.#invoke<{ seq: number; events: JdKfEvent[] }>(
        'drain',
        { sinceSeq: Number(params.sinceSeq) || 0 },
        6_000,
      )
      const events = (Array.isArray(result?.events) ? result.events : [])
        .filter(
          (event) => event && event.uid && (event.from === 'buyer' || event.from === 'seller'),
        )
        .map((event) => ({
          seq: Number(event.seq) || 0,
          uid: String(event.uid),
          username: String(event.username || ''),
          from: event.from,
          type: event.type === 'text' ? 'text' : 'unsupported',
          content: String(event.content || ''),
          msgId: String(event.msgId || ''),
          ts: Number(event.ts) || 0,
        }))
      return ok({ seq: Number(result?.seq) || 0, events })
    } catch (error) {
      return { ...fail('hook_not_ready', `拉取京东客服消息失败：${messageOf(error)}`), seq: 0 }
    }
  }

  /** 只读诊断：外壳是否由真实页面帧验证、当前店号/客服身份和最近失败原因。 */
  status(): JdKfResult {
    return ok({
      platform: this.id,
      accessMode: this.accessMode,
      authenticated: this.#authenticated,
      waiter: this.#waiter,
      lastStatus: this.#lastStatus,
      claimed: [...this.#claimed.keys()],
      lastFailure: this.lastFailure,
      lastPageError: this.#lastPageError,
    })
  }

  probe(): JdKfResult | JdKfFailure {
    return ok({
      platform: this.id,
      authenticated: this.#authenticated,
      waiter: this.#waiter,
      lastStatus: this.#lastStatus,
    })
  }

  dispose(): void {
    this.#clearAuthPolling()
    this.#bridge?.dispose()
    this.#bridge = undefined
    this.#bridgeOwner = null
    this.#directBridge = undefined
  }

  /* ------------------------------------------------------------------ *
   * 内部
   * ------------------------------------------------------------------ */
  async #bridgeOrNull(): Promise<JdKfBridge | null> {
    if (this.#directBridge) return this.#directBridge
    let webContents = this.#getWebContents?.() ?? null
    if (!webContents && this.#ensurePage) {
      try {
        webContents = await this.#ensurePage()
      } catch (error) {
        this.#lastPageError = messageOf(error)
        return null
      }
    }
    if (!webContents || webContents.isDestroyed()) return null
    this.#lastPageError = ''
    if (this.#bridge && this.#bridgeOwner === webContents) return this.#bridge
    this.#bridge?.dispose()
    this.#bridgeOwner = webContents
    this.#bridge = createJdKfPageBridge(webContents, this.#logger)
    return this.#bridge
  }

  async #invoke<T>(
    op: string,
    args: Record<string, unknown>,
    timeoutMs: number,
    retryOnMissingHook = true,
  ): Promise<T> {
    const bridge = await this.#bridgeOrNull()
    if (!bridge) throw new Error(this.#lastPageError || '京东客服页面尚未打开')
    try {
      return await bridge.invoke<T>(op, args, timeoutMs)
    } catch (error) {
      if (retryOnMissingHook && (error as { code?: string }).code === 'hook_missing') {
        await bridge.ensureInjected({ reload: true })
        return bridge.invoke<T>(op, args, timeoutMs)
      }
      throw error
    }
  }

  async #awaitConfirmation(uid: string, text: string, at: number): Promise<JdKfOutboxEntry | null> {
    const deadline = this.#now() + this.#confirmTimeoutMs
    for (;;) {
      try {
        const outbox = await this.#invoke<{ items: JdKfOutboxEntry[] }>('outbox', {}, 4_000)
        const hit = (Array.isArray(outbox?.items) ? outbox.items : []).find(
          (entry) => entry && entry.uid === uid && entry.text === text && Number(entry.at) === at,
        )
        if (hit?.confirmed) return hit
      } catch (error) {
        this.#logger.debug(`京东客服发送回显读取失败：${messageOf(error)}`)
      }
      const remaining = deadline - this.#now()
      if (remaining <= 0) return null
      await this.#sleep(Math.min(500, remaining))
    }
  }

  #applyStatus(status: JdKfStatus | null | undefined): void {
    if (!status || typeof status !== 'object') {
      this.#setAuthenticated(null)
      return
    }
    this.#lastStatus = status
    if (typeof status.waiter === 'string' && status.waiter) this.#waiter = status.waiter
    this.#setAuthenticated(status.ready === true)
  }

  #setAuthenticated(value: boolean | null): void {
    const previous = this.#authenticated
    this.#authenticated = value
    if (previous !== true && value === true) {
      try {
        this.#onAuthenticated?.()
      } catch {
        /* 宿主回调失败不能影响适配器状态。 */
      }
    }
  }

  #startAuthPolling(): void {
    if (this.#directBridge || this.#authTimer) return
    this.#authTimer = setInterval(() => {
      void this.#poll()
    }, this.#authPollMs)
    this.#authTimer.unref?.()
  }

  #clearAuthPolling(): void {
    if (this.#authTimer) clearInterval(this.#authTimer)
    this.#authTimer = undefined
  }

  async #poll(): Promise<void> {
    if (this.#polling) return
    this.#polling = true
    try {
      const bridge = await this.#bridgeOrNull()
      if (!bridge) {
        this.#setAuthenticated(null)
        return
      }
      await bridge.ensureInjected({ reload: false })
      const status = await bridge.invoke<JdKfStatus>('status', {}, 4_000)
      this.#applyStatus(status)
    } catch {
      this.#setAuthenticated(null)
    } finally {
      this.#polling = false
    }
  }
}

function readinessDetail(status: JdKfStatus | null | undefined): string {
  if (!status) return '京东客服页面未返回状态'
  const missing = Array.isArray(status.missing) ? status.missing : []
  if (missing.length) return `京东客服页面未就绪：${missing.join('；')}`
  return '京东客服页面未就绪，请刷新咚咚页面后重试'
}

export function createJdKfPlatformAdapter(options: JdKfAdapterOptions): JdKfAdapter {
  return new JdKfAdapter(options)
}
