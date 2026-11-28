import { JINGMAI_PLATFORM_ID, JINGMAI_PLATFORM_NAME } from '../../src/shared/contracts/jingmai'
import { jingmaiBuyerKey, parseBuyerKey } from './protocol'
import type { JingmaiQueue, JingmaiLocalMessage, JingmaiPendingRow } from './queue'
import type { JingmaiConnectResult, JingmaiService } from './service'
import { silentLogger, type JingmaiLogger } from './workbench'

/**
 * 京麦客户端适配器（Adapter Contract v2，client-inject）。
 *
 * 收消息由 19995/DLL 推送进本店队列，发送经工作台 CDP 页面桥；两者都不经过浏览器窗口。
 * 店号 venderId 是路由键：一个工作台可能同时挂多个店，其他店的消息不能进入本店队列。
 */

const AUTH_TTL_MS = 15_000

export type JingmaiPort = Pick<
  JingmaiService,
  | 'startReceiver'
  | 'ensureWorkbench'
  | 'connect'
  | 'pageCapabilities'
  | 'sendText'
  | 'focusConversation'
  | 'queueFor'
  | 'unwatch'
  | 'rememberShop'
>

export type JingmaiFailReason =
  | 'hook_not_ready'
  | 'input_not_found'
  | 'input_busy'
  | 'send_unconfirmed'
export type JingmaiResult = { ok: true } & Record<string, unknown>
export type JingmaiFailure = { ok: false; reason: JingmaiFailReason; detail: string }

export interface JingmaiStore {
  id: string
  storeName?: string
  platform?: string
  mallId?: string
  customerServiceId?: string
}

export interface JingmaiAdapterOptions {
  store: JingmaiStore
  service: JingmaiPort
  logger?: JingmaiLogger
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** 身份复核间隔；测试可缩短。 */
  authTtlMs?: number
  /** 发送后等待咚咚回显的时间；测试可缩短。 */
  echoTimeoutMs?: number
}

const ok = (extra: Record<string, unknown> = {}): JingmaiResult => ({ ok: true, ...extra })
const fail = (reason: JingmaiFailReason, detail: string): JingmaiFailure => ({
  ok: false,
  reason,
  detail: detail.slice(0, 300),
})

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class JingmaiAdapter {
  readonly id = JINGMAI_PLATFORM_ID
  readonly accessMode = 'client-inject'
  readonly platform = JINGMAI_PLATFORM_ID
  readonly platformName = JINGMAI_PLATFORM_NAME
  readonly storeId: string
  readonly storeName: string
  readonly venderId: string
  readonly #service: JingmaiPort
  readonly #queue: JingmaiQueue
  readonly #logger: JingmaiLogger
  readonly #now: () => number
  readonly #sleep: (ms: number) => Promise<void>
  readonly #authTtlMs: number
  readonly #echoTimeoutMs: number
  #open = false
  #authenticated: boolean | null = null
  #lastError = ''
  #processId = 0
  #waiterPin = ''
  #verifiedAt = 0

  constructor(options: JingmaiAdapterOptions) {
    this.storeId = String(options.store.id)
    this.storeName = String(options.store.storeName || options.store.id)
    this.venderId = String(options.store.mallId ?? '').trim()
    if (!/^\d+$/.test(this.venderId)) throw new Error('京麦店铺尚未绑定数字店号，请重新添加店铺')
    this.#service = options.service
    this.#queue = options.service.queueFor(this.venderId)
    this.#logger = options.logger ?? silentLogger
    this.#now = options.now ?? Date.now
    this.#sleep = options.sleep ?? sleepDefault
    this.#authTtlMs = options.authTtlMs ?? AUTH_TTL_MS
    this.#echoTimeoutMs = options.echoTimeoutMs ?? 4_000
  }

  supports(): JingmaiResult {
    return ok()
  }

  authenticated(): boolean | null {
    return this.#authenticated
  }

  state(): {
    open: boolean
    online: boolean
    authenticated: boolean | null
    awaitingClient: boolean
    lastError: string
  } {
    return {
      open: this.#open,
      online: this.#open && this.#authenticated === true,
      authenticated: this.#authenticated,
      awaitingClient: this.#open && this.#authenticated !== true,
      lastError: this.#open ? this.#lastError : '',
    }
  }

  setOpen(open: boolean): void {
    this.#open = open
    if (!open) {
      this.#authenticated = null
      this.#verifiedAt = 0
    }
  }

  async ensure(): Promise<JingmaiResult | JingmaiFailure> {
    try {
      await this.#verify(true, true)
      return ok()
    } catch (error) {
      this.#authenticated = false
      this.#lastError = messageOf(error)
      return fail('hook_not_ready', this.#lastError)
    }
  }

  async readIdentity(_options: { refresh?: boolean } = {}): Promise<{
    authenticated: boolean
    mallId: string
    customerServiceId: string
    identityError?: string
  }> {
    try {
      await this.#verify(true, false)
      return {
        authenticated: true,
        mallId: this.venderId,
        customerServiceId: this.#waiterPin || this.venderId,
      }
    } catch (error) {
      return {
        authenticated: false,
        mallId: this.venderId,
        customerServiceId: this.#waiterPin || this.venderId,
        identityError: messageOf(error),
      }
    }
  }

  /** 供「添加店铺」复用的连接结果；不会重新注册队列之外的状态。 */
  async connect(): Promise<JingmaiConnectResult> {
    return this.#service.connect({ launch: true })
  }

  async preparePending(): Promise<JingmaiResult | JingmaiFailure> {
    try {
      await this.#verify(false, false)
      const pending = this.#queue.pendingSnapshot()
      return ok({ count: pending.count, itemCount: pending.uids.length })
    } catch (error) {
      return fail('hook_not_ready', `读取京麦待回复消息失败：${messageOf(error)}`)
    }
  }

  async pendingSnapshot(): Promise<JingmaiResult | JingmaiFailure> {
    try {
      await this.#verify(false, false)
      return ok(this.#queue.pendingSnapshot())
    } catch (error) {
      return fail('hook_not_ready', `读取京麦待回复消息失败：${messageOf(error)}`)
    }
  }

  async popPending(): Promise<JingmaiPendingRow | null> {
    if (!this.#open) throw new Error('京麦店铺已关闭')
    await this.#verify(false, false)
    return this.#queue.popPending()
  }

  async conversationHistory(
    uid: string,
    options: { limit?: number } = {},
  ): Promise<JingmaiResult | JingmaiFailure> {
    if (!uid) return fail('input_not_found', '缺少买家标识')
    const messages = this.#queue.history(String(uid), options.limit ?? 20)
    return ok({ messages })
  }

  /** 复核门使用接收队列作为同一份事实；页面侧没有额外历史接口。 */
  async reviewHistory(
    uid: string,
    _focus = false,
  ): Promise<{
    known: boolean
    uid: string
    page: string
    messages: { from: 'buyer' | 'seller'; content: string; media: string[] }[]
  }> {
    const messages = this.#queue.history(String(uid), 20)
    return {
      known: messages.length > 0 && this.#authenticated === true,
      uid,
      page: `jingmai:${this.venderId}`,
      messages: messages.map((message) => ({
        from: message.from,
        content: message.content,
        media: [],
      })),
    }
  }

  async release(uid: string): Promise<JingmaiResult | JingmaiFailure> {
    if (!uid) return fail('input_not_found', '缺少买家标识')
    this.#queue.release(String(uid))
    return ok({ released: true })
  }

  async discard(
    uid: string,
    options: { watermark?: number } = {},
  ): Promise<JingmaiResult | JingmaiFailure> {
    if (!uid) return fail('input_not_found', '缺少买家标识')
    this.#queue.discard(String(uid), options.watermark)
    return ok({ discarded: true })
  }

  async popMerchantSent(): Promise<{ uid: string; message: JingmaiLocalMessage }[]> {
    return this.#queue.popMerchantSent()
  }

  async syncAiEnabled(_enabled: boolean): Promise<JingmaiResult> {
    return ok()
  }

  async focusConversation(uid: string): Promise<JingmaiResult | JingmaiFailure> {
    if (!uid) return fail('input_not_found', '缺少买家标识')
    const { buyerPin } = parseBuyerKey(String(uid))
    if (!buyerPin) return fail('input_not_found', '买家标识不完整')
    try {
      const result = await this.#service.focusConversation({
        venderId: this.venderId,
        buyerPin,
      })
      if (result.ok) return ok()
      return fail(
        result.error === 'bridge_missing' ? 'hook_not_ready' : 'input_busy',
        `切换京麦会话失败：${result.error}`,
      )
    } catch (error) {
      return fail('hook_not_ready', `切换京麦会话失败：${messageOf(error)}`)
    }
  }

  async sendText(
    uid: string,
    text: string,
    options: { isCurrent?: () => boolean } = {},
  ): Promise<JingmaiResult | JingmaiFailure> {
    if (!uid) throw new TypeError('sendText: uid 不能为空')
    const content = String(text ?? '').trim()
    if (!content) throw new TypeError('sendText: text 不能为空')
    const { buyerPin } = parseBuyerKey(String(uid))
    if (!buyerPin) return fail('input_not_found', '买家标识不完整')
    if (options.isCurrent && !options.isCurrent()) return fail('input_not_found', '发送授权已失效')
    try {
      await this.#verify(true, false)
    } catch (error) {
      return fail('hook_not_ready', `京麦登录态已变化：${messageOf(error)}`)
    }
    if (options.isCurrent && !options.isCurrent()) return fail('input_not_found', '发送授权已失效')
    // 先记 outgoing：DLL 可能很快回显 onSendMessage，晚记录会被误判为人工回复。
    const target = jingmaiBuyerKey(buyerPin, this.venderId)
    this.#queue.recordOutgoing(target, content)
    const sentAt = this.#now()
    let result
    try {
      result = await this.#service.sendText({
        venderId: this.venderId,
        buyerPin,
        text: content,
        waiter: this.#waiterPin,
      })
    } catch (error) {
      this.#queue.forgetOutgoing(target, content)
      return fail('input_busy', `京麦发送前准备失败：${messageOf(error)}`)
    }
    if (!result.ok) {
      if (result.error.startsWith('send_result_unknown')) {
        // 结果未知：保留 outgoing 用于回声判定，但不能自动重发。
        return fail(
          'send_unconfirmed',
          '京麦发送结果未知（调试端口未返回结果），请人工核对，不要自动重发',
        )
      }
      this.#queue.forgetOutgoing(target, content)
      if (result.error.startsWith('waiter_mismatch'))
        return fail('input_busy', `京麦页面客服身份与目标不一致：${result.error}`)
      if (result.error === 'bridge_missing')
        return fail('hook_not_ready', '京麦接待页尚未加载完成，未发送')
      return fail('input_busy', `京麦页面桥拒绝发送：${result.error || '未知原因'}`)
    }
    if (options.isCurrent && !options.isCurrent())
      return fail('send_unconfirmed', '发送后授权已失效，请人工核对')
    const echo = await this.#waitForEcho(target, content, this.#echoTimeoutMs, sentAt)
    if (echo) return ok({ msgId: echo.msgId, attempts: 1 })
    return fail(
      'send_unconfirmed',
      '京麦页面桥已受理，但没有确认到咚咚回显；请人工核对，不要自动重发',
    )
  }

  async sendImage(
    _uid: string,
    _payload: unknown,
    _options: Record<string, unknown> = {},
  ): Promise<JingmaiFailure> {
    return fail('hook_not_ready', '京麦图片发送尚未接入，请人工发送')
  }

  async sendVideo(
    _uid: string,
    _payload: unknown,
    _options: Record<string, unknown> = {},
  ): Promise<JingmaiFailure> {
    return fail('hook_not_ready', '京麦视频发送尚未接入，请人工发送')
  }

  async drainEvents(params: { sinceSeq?: number } = {}): Promise<JingmaiResult | JingmaiFailure> {
    const sinceSeq = Number.isFinite(Number(params.sinceSeq))
      ? Math.max(0, Number(params.sinceSeq))
      : 0
    return ok({ seq: this.#queue.seq, events: this.#queue.drainEvents(sinceSeq) })
  }

  async probe(): Promise<JingmaiResult> {
    return ok({
      platform: JINGMAI_PLATFORM_ID,
      accessMode: this.accessMode,
      receiver: this.#processId || 0,
    })
  }

  dispose(): void {
    this.setOpen(false)
    this.#service.unwatch(this.venderId)
    this.#queue.clear()
  }

  async #verify(force: boolean, launch: boolean): Promise<void> {
    if (!this.#open && !force) throw new Error('京麦店铺未打开')
    if (!force && this.#authenticated === true && this.#now() - this.#verifiedAt < this.#authTtlMs)
      return
    await this.#service.startReceiver()
    const result = await this.#service.connect({ launch })
    if (!result.ok) throw new Error(result.detail || '京麦接入未就绪')
    if (result.venderId !== this.venderId)
      throw new Error(
        `当前京麦登录店铺是「${result.shopName || result.venderId}」，与已绑定店铺不一致，请重新添加或切换店铺`,
      )
    this.#authenticated = true
    this.#lastError = ''
    this.#processId = result.processId
    this.#waiterPin = result.waiterPin
    this.#verifiedAt = this.#now()
    this.#service.rememberShop(
      result.processId,
      {
        venderId: result.venderId,
        shopName: result.shopName,
        shopKind: result.shopKind,
      },
      result.waiterPin,
    )
    this.#logger.debug(
      `京麦店铺 ${this.storeName} 已接入（店号 ${this.venderId}${result.bridged ? '，已桥接登录态' : ''}）`,
    )
  }

  async #waitForEcho(
    uid: string,
    content: string,
    timeoutMs: number,
    sentAt: number,
  ): Promise<JingmaiLocalMessage | null> {
    const attempts = Math.max(1, Math.ceil(timeoutMs / 250))
    const normalized = content.trim()
    for (let attempt = 0; attempt < attempts; attempt++) {
      const hit = this.#queue
        .history(uid, 20)
        .find(
          (message) =>
            message.from === 'seller' &&
            message.content.trim() === normalized &&
            message.ts >= sentAt - 1_500,
        )
      if (hit) return hit
      await this.#sleep(250)
    }
    return null
  }
}
