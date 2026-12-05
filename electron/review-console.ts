import type { ProductReplyRequestPreview } from '../src/shared/contracts/knowledge-client'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { BackendSnapshot } from '../src/shared/contracts/backend'
import { SIM_PLATFORM_ID } from '../src/shared/contracts/simulation'
import { pageReviewFingerprint, pageReviewSchema } from './conversation-review'
import { readStoreReplyState, storeReplyIssue } from './store-reply-state'
import { unobservedConversationMessages } from './conversation-context'
import { MessageDiagnostics, aiState, type WorkerObservation } from './message-diagnostics'
import {
  reviewDecisionSchema,
  compressionInfoSchema,
  productMaterialsTraceSchema,
  PRODUCT_MATERIAL_TRACE_LIMIT,
  type LogEntry,
  type ModelTrace,
  type ReplyProduct,
  type ReplyReview,
  type StoreSendModeState,
} from '../src/shared/contracts/review'

const threadSchema = z.array(
  z.object({
    from: z.string(),
    content: z.string().default(''),
    ts: z.number().optional(),
    msgId: z.union([z.string(), z.number()]).optional(),
    type: z.string().optional(),
  }),
)
type Thread = z.infer<typeof threadSchema>
export interface SendProposal {
  storeId: string
  uid: string
  text: string
  thread: unknown
  traceId?: string
  invalidReason?(): string
  isCurrent(): boolean
  getHistory(): Promise<{ known: boolean; messages: unknown }>
  pageReview?: unknown
  getPageReview?: (focus?: boolean) => Promise<unknown>
  retryNewMessage?: boolean
  reviewExpired?: boolean
  productReply?: boolean
  answerImages?: {
    count: number
    read(index: number): { base64: string; filename: string; mimeType: string }
  }
  /**
   * 厂商在装饰最终正文时确认“欢迎文字确实出现在本次发送开头”才附加；
   * 版本用于实际发送前核对欢迎配置未被改写。普通回复没有该字段。
   */
  welcome?: { version: number }
}
type Pending = {
  sendMode: StoreSendModeState
  row: ReplyReview
  resolve: (approved: boolean) => void
  proposal: SendProposal
  baseline: string
  timer: ReturnType<typeof setInterval>
  checking?: boolean
}
const text = (value: unknown) => (typeof value === 'string' ? value : '')
// 发送 detail 只允许已知分类码，避免页面/适配器错误原文、买家文本、Key 或 HTTP body
// 经日志持久化。新增发送分类时必须先在这里登记，未登记内容统一显示 unclassified。
export const SEND_DIAGNOSTIC_CODES = Object.freeze([
  'approved_page_changed',
  'conversation_changed_while_filling',
  'conversation_changed_while_typing',
  'dom_send_failed',
  'duplicate_reply_warning',
  'editor_changed_before_send',
  'editor_changed_while_typing',
  'editor_still_has_text',
  'focus_failed',
  'invalid_button_preparation',
  'invalid_dom_result',
  'native_input_unavailable',
  'no_dom_or_stream_echo',
  'no_media_echo',
  'no_native_send_echo',
  'page_review_unavailable',
  'send_button_not_found',
  'send_button_obscured',
  'send_click_failed',
  'send_in_progress',
  'typing_cancelled',
  'answer_image_unconfirmed',
])
const SEND_DIAGNOSTIC_CODE_SET = new Set(SEND_DIAGNOSTIC_CODES)
const sendDiagnosticCode = (value: unknown) => {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string') return 'unclassified'
  const code = value.trim()
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(code)) return 'unclassified'
  return SEND_DIAGNOSTIC_CODE_SET.has(code) ? code : 'unclassified'
}
const httpsImage = (value: unknown) => {
  if (typeof value !== 'string' || !value || value.length > 2000) return undefined
  try {
    return new URL(value).protocol === 'https:' ? value : undefined
  } catch {
    return undefined
  }
}
// 仅输出请求正文；不接收 HTTP 头、Key 或完整错误响应，避免凭证流入调试窗口。
const redact = (value: string) =>
  value
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [已隐藏]')
    .replace(/\bsk-[a-zA-Z0-9_-]{12,}/g, '[密钥已隐藏]')
const json = (value: unknown, limit = 120000) => {
  const encoded = redact(JSON.stringify(value, null, 2) || '')
  return encoded.length > limit ? encoded.slice(0, limit) + '\n[内容超出调试上限，已截断]' : encoded
}

/** 候选确认留在主进程，重启不恢复批准状态；所有实际发送继续经过原引擎。 */
export class ReviewConsole {
  private logs: LogEntry[] = []
  private traces: ModelTrace[] = []
  private productReplyTraceIds = new Set<string>()
  private productRequests: (ProductReplyRequestPreview & {
    traceId: string
  })[] = []
  private nextProductRequest = 0
  private traceStarted = new Map<string, number>()
  private replies: ReplyReview[] = []
  private pending = new Map<string, Pending>()
  private seen = new Set<string>()
  private closed = false
  private messageLogFrom = Date.now()
  private messageDiagnostics: MessageDiagnostics
  constructor(
    private read: () => BackendSnapshot,
    private changed: () => void,
    worker: (storeId: string) => WorkerObservation | undefined = () => undefined,
    private options: {
      readMode?: (storeId: string) => StoreSendModeState
      /** 同店精确商品资料；不查询商品目录、推荐或跨店同名标题。 */
      resolveProduct?: (
        storeId: string,
        productId: string,
      ) => { title?: string; imageUrl?: string } | undefined
    } = {},
  ) {
    this.messageDiagnostics = new MessageDiagnostics(read, worker)
  }
  snapshot() {
    return { logs: this.logs, traces: this.traces, replies: this.replies }
  }
  captureProductReplyRequest(traceId: string, endpoint: string, body: string) {
    if (this.closed || !this.productReplyTraceIds.has(traceId)) return
    const trace = this.traces.find((row) => row.id === traceId)
    if (!trace?.product?.productId) return
    try {
      const formatted = redact(
        JSON.stringify(
          JSON.parse(body),
          (key, value: unknown) => {
            if (
              /^(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|cookie)$/i.test(key)
            )
              return '[凭证已隐藏]'
            if (typeof value === 'string' && /^data:[^,]*;base64,/i.test(value))
              return '[内嵌附件数据已隐藏]'
            if (key === 'image_url' && typeof value === 'string')
              return value.replace(/[?#].*$/, '')
            if (
              key === 'image_url' &&
              value &&
              typeof value === 'object' &&
              'url' in value &&
              typeof value.url === 'string' &&
              /^https?:/i.test(value.url)
            )
              return { ...value, url: value.url.replace(/[?#].*$/, '') }
            return value
          },
          2,
        ),
      )
      const limit = 256000
      this.productRequests.push({
        id: ++this.nextProductRequest,
        traceId,
        at: Date.now(),
        endpoint,
        model: trace.model,
        body: formatted.slice(0, limit),
        truncated: formatted.length > limit,
      })
      this.productRequests = this.productRequests.slice(-40)
    } catch {
      // Preview must never interrupt an admitted model request.
    }
  }
  productReplyRequests(storeId: string, productId: string): ProductReplyRequestPreview[] {
    const ids = new Set(
      this.traces
        .filter((trace) => trace.storeId === storeId && trace.product?.productId === productId)
        .map((trace) => trace.id),
    )
    return this.productRequests
      .filter((request) => ids.has(request.traceId))
      .slice(-12)
      .reverse()
      .map(({ traceId: _id, ...request }) => request)
  }
  private pruneProductReplyRequests() {
    const retained = new Set(this.traces.map((row) => row.id))
    this.productReplyTraceIds = new Set(
      [...this.productReplyTraceIds].filter((id) => retained.has(id)),
    )
    this.productRequests = this.productRequests.filter((row) => retained.has(row.traceId))
  }
  removeStore(storeId: string) {
    const traceIds = new Set(
      this.traces.filter((row) => row.storeId === storeId).map((row) => row.id),
    )
    for (const id of traceIds) this.traceStarted.delete(id)
    this.logs = this.logs.filter((row) => row.storeId !== storeId)
    this.traces = this.traces.filter((row) => row.storeId !== storeId)
    this.pruneProductReplyRequests()
    this.replies = this.replies.filter((row) => row.storeId !== storeId)
    for (const [key, row] of this.pending) if (row.row.storeId === storeId) this.pending.delete(key)
    this.seen = new Set([...this.seen].filter((key) => !key.startsWith(`${storeId}:`)))
    this.messageDiagnostics.removeStore(storeId)
    this.changed()
  }
  clearLogs() {
    this.messageLogFrom = Date.now()
    const before = {
      logs: this.logs.length,
      traces: this.traces.length,
      replies: this.replies.length,
    }
    this.logs = []
    this.messageDiagnostics.clear()
    this.replies = this.replies.filter(
      (row) => row.status === 'pending' || row.status === 'sending',
    )
    const retained = new Set([
      ...this.traceStarted.keys(),
      ...this.replies.map((row) => row.traceId),
    ])
    this.traces = this.traces.filter((row) => retained.has(row.id))
    this.pruneProductReplyRequests()
    // Keep seen-message fingerprints: the next snapshot must not replay cleared archive history.
    this.changed()
    return {
      logs: before.logs,
      traces: before.traces - this.traces.length,
      replies: before.replies - this.replies.length,
    }
  }
  private identity(storeId: string, uid: string) {
    const snap = this.read()
    return {
      storeId,
      uid,
      storeName: snap.stores.find((s) => s.id === storeId)?.storeName || storeId || '全局',
      buyerName:
        snap.conversations.find((c) => c.storeId === storeId && c.uid === uid)?.name ||
        uid ||
        '训练/测试',
    }
  }
  private isSimulationStore(storeId: string) {
    return this.read().stores.some(
      (store) => store.id === storeId && store.platform === SIM_PLATFORM_ID,
    )
  }
  private fingerprint(proposal: SendProposal) {
    const { storeId, uid } = proposal
    const archive =
      this.read().conversations.find((c) => c.storeId === storeId && c.uid === uid)?.messages ?? []
    // Product generation has already consumed these messages through platform history.
    // Their later archival must not expire the resulting paid candidate.
    const captured = proposal.productReply ? threadSchema.safeParse(proposal.thread) : undefined
    if (captured?.success)
      return JSON.stringify(unobservedConversationMessages(archive, captured.data))
    return JSON.stringify(
      archive.map((m) => ({
        from: m.from,
        type: m.type,
        content: m.content.replace(/\r\n?/g, '\n').normalize('NFC'),
      })),
    )
  }
  /**
   * 只沿真实生成事件中的 reviewContext 最小投影商品；标题/图片仍需同店精确编号解析，
   * 没有现成资料时保留页面标题或只显示编号，绝不从模型正文/推荐商品补全。
   */
  private product(context: Record<string, unknown>): ReplyProduct | undefined {
    const storeId = text(context.storeId).trim()
    if (!storeId) return undefined
    const productId = text(context.productId).trim().slice(0, 100)
    const goodsTitle = text(context.goodsTitle).trim().slice(0, 500)
    if (!productId && !goodsTitle) return undefined
    let resolved: { title?: string; imageUrl?: string } | undefined
    if (productId) {
      try {
        resolved = this.options.resolveProduct?.(storeId, productId)
      } catch {
        // 商品资料读取失败只影响摘要，不阻断生成、候选或发送确认。
      }
    }
    const title = text(resolved?.title).trim().slice(0, 500) || goodsTitle
    const imageUrl = httpsImage(resolved?.imageUrl)
    return { productId, title, ...(imageUrl ? { imageUrl } : {}) }
  }
  private log(
    kind: string,
    body: string,
    storeId = '',
    uid = '',
    at = Date.now(),
    traceId?: string,
  ) {
    const entry: LogEntry = {
      id: randomUUID(),
      at,
      ...this.identity(storeId, uid),
      kind,
      ...(traceId ? { traceId } : {}),
      text: redact(body).slice(0, 12000),
    }
    this.logs.push(entry)
    this.logs = this.logs.sort((a, b) => a.at - b.at).slice(-500)
    this.changed()
    return entry
  }
  sync() {
    if (this.closed) return
    const snap = this.read()
    for (const c of snap.conversations)
      for (const m of c.messages) {
        // Archives can arrive on a later sync after reconnecting a shop.
        if (m.ts < this.messageLogFrom) continue
        const key = `${c.storeId}:${c.uid}:${m.from}:${m.ts}:${m.content}`
        if (this.seen.has(key)) continue
        this.seen.add(key)
        const entry = this.log(
          m.from === 'buyer' ? '买家消息' : '客服消息',
          m.content,
          c.storeId,
          c.uid,
          m.ts,
        )
        if (m.from === 'buyer') this.messageDiagnostics.register(entry, m, false)
      }
    // 去重集合有界；归档本身最多 200 个会话，每个 100 条消息。
    if (this.seen.size > 25000) this.seen = new Set([...this.seen].slice(-20000))
    this.messageDiagnostics.refresh(this.logs)
    for (const item of this.pending.values()) {
      const issue = this.currentIssue(
        item,
        '出现新消息、人工回复、店铺断开或 AI 状态变化，旧候选已作废。',
      )
      if (issue) this.finish(item, 'expired', issue)
    }
  }
  event(input: unknown) {
    if (!input || typeof input !== 'object' || this.closed) return
    const event = input as Record<string, unknown>,
      type = text(event.type),
      storeId = text(event.storeId),
      uid = text(event.uid)
    if (type === 'reply:decision') {
      const stage = text(event.stage)
      const allowed = ['waiting', 'blocked', 'preparing', 'skipped', 'failed'] as const
      if (allowed.includes(stage as (typeof allowed)[number]))
        this.messageDiagnostics.record(
          storeId,
          uid,
          this.messageDiagnostics.refs(event),
          aiState(stage as (typeof allowed)[number], text(event.code), text(event.reason)),
        )
      this.changed()
      return
    }
    // 轮询节流是正常调度，不进入用户日志缓冲，避免挤掉实际消息和异常。
    if (type === 'reply:throttled') return
    if (type === 'reply:sent' || type === 'reply:review-result' || type === 'reply:transfer') {
      const row = [...this.replies]
        .reverse()
        .find((r) => r.storeId === storeId && r.uid === uid && r.status === 'sending')
      if (row) {
        const success = type === 'reply:sent' || event.ok === true || event.sent === true
        row.status = success ? 'sent' : 'failed'
        // A local simulation can prove only that its own buyer received the reply.
        if (this.isSimulationStore(storeId))
          row.reason = success
            ? '本机模拟已收到回复，未向真实买家发送。'
            : '模拟发送失败或结果不确定，请核对本机模拟记录，不自动重发。'
        else
          row.reason = success
            ? '平台已确认发送'
            : '发送失败、会话已改变或结果不确定，请在平台核对，不自动重发。'
        // The worker can stop before it reaches the proposal callback after focusing the buyer.
        if (type === 'reply:review-result' && !success && event.reason === 'cancelled') {
          const issue = storeReplyIssue(readStoreReplyState(this.read(), storeId))
          if (issue?.code === 'paused') row.reason = issue.message
        }
        if (!success && event.detail === 'answer_image_unconfirmed')
          row.reason = '文字已发送，配图未全部确认，请核对会话。'
        if (!success && event.detail === 'duplicate_reply_warning')
          row.reason = '拼多多提示内容重复。请点「去修改」，按买家当前需求改写回复。'
        if (row.traceId)
          this.messageDiagnostics.byTrace(
            row.traceId,
            aiState(
              success ? 'sent' : 'failed',
              success ? 'sent' : 'delivery_failed',
              row.reason,
              true,
              row.traceId,
            ),
          )
      }
    }
    if (type === 'reply:failed' || type === 'reply:error') {
      for (const row of this.replies.filter(
        (r) => r.storeId === storeId && r.uid === uid && r.status === 'sending',
      )) {
        row.status = 'failed'
        row.reason = '发送失败或结果不确定，请在平台核对，不自动重发。'
      }
    }
    if (/^(shop:|collection:|reply:)/.test(type)) {
      const detail =
        type === 'reply:failed' || (type === 'reply:review-result' && event.ok === false)
          ? sendDiagnosticCode(event.detail)
          : ''
      const trace = this.traces.find(
        (row) => row.id === event.traceId && row.storeId === storeId && row.uid === uid,
      )
      this.log(
        type,
        [
          text(event.text),
          text(event.reason),
          detail ? `发送分类: ${detail}` : '',
          type === 'reply:error' ? '处理失败，请检查模型配置或平台状态' : '',
        ]
          .filter(Boolean)
          .join('\n') || type,
        storeId,
        uid,
        undefined,
        trace?.id,
      )
    }
  }
  trace(input: unknown): string | undefined {
    if (!input || typeof input !== 'object' || this.closed) return
    const event = input as Record<string, unknown>
    const context =
      event.reviewContext && typeof event.reviewContext === 'object'
        ? (event.reviewContext as Record<string, unknown>)
        : {}
    const storeId = text(context.storeId),
      uid = text(context.uid)
    if (event.type === 'compression-failed') {
      this.log('上下文压缩失败', text(event.reason), storeId, uid)
      return
    }
    if (event.type === 'started') {
      const id = randomUUID()
      const product = this.product(context)
      if (context.purpose === 'reply' && uid && product?.productId)
        this.productReplyTraceIds.add(id)
      this.traces.push({
        id,
        at: Date.now(),
        startedAt:
          typeof event.startedAt === 'number' && Number.isFinite(event.startedAt)
            ? event.startedAt
            : Date.now(),
        ...this.identity(storeId, uid),
        ...(product ? { product } : {}),
        model: text(event.model),
        messages: '尚未构造正式模型 messages。',
        thread: json(event.thread),
        reply: '',
        error: '',
        purpose: 'reply',
      })
      this.traces = this.traces.slice(-40)
      this.pruneProductReplyRequests()
      this.traceStarted.set(id, performance.now())
      this.messageDiagnostics.record(
        storeId,
        uid,
        this.messageDiagnostics.refs(context),
        aiState(
          'preparing',
          'context_preparing',
          '正在准备上下文，尚未发起正式模型请求。',
          false,
          id,
        ),
      )
      this.log(
        'AI 上下文准备',
        '开始准备本次回复；尚未发起正式模型请求。',
        storeId,
        uid,
        undefined,
        id,
      )
      const retained = new Set(this.traces.map((row) => row.id))
      for (const key of this.traceStarted.keys())
        if (!retained.has(key)) this.traceStarted.delete(key)
      return id
    }
    if (event.type === 'prepared') {
      const row = this.traces.find((trace) => trace.id === event.traceId)
      if (row) {
        const compression = compressionInfoSchema.safeParse(event.compression)
        row.messages = json(event.messages)
        row.thread = json(event.thread)
        row.model = text(event.model)
        if (compression.success)
          row.compression = { ...compression.data, summary: redact(compression.data.summary) }
        this.log(
          'AI 上下文已准备',
          '已构造正式模型 messages，尚未发起模型请求。',
          storeId,
          uid,
          undefined,
          row.id,
        )
        this.changed()
        return row.id
      }
      return
    }
    if (event.type === 'request') {
      const id = randomUUID()
      const compression = compressionInfoSchema.safeParse(event.compression)
      const product = event.purpose === 'compression' ? undefined : this.product(context)
      this.traces.push({
        id,
        at: Date.now(),
        startedAt:
          typeof event.startedAt === 'number' && Number.isFinite(event.startedAt)
            ? event.startedAt
            : Date.now(),
        ...this.identity(storeId, uid),
        ...(product ? { product } : {}),
        model: text(event.model),
        messages: json(event.messages),
        thread: json(event.thread),
        reply: '',
        error: '',
        purpose: event.purpose === 'compression' ? 'compression' : 'reply',
        ...(compression.success
          ? { compression: { ...compression.data, summary: redact(compression.data.summary) } }
          : {}),
      })
      this.traces = this.traces.slice(-40)
      this.pruneProductReplyRequests()
      this.traceStarted.set(id, performance.now())
      this.messageDiagnostics.record(
        storeId,
        uid,
        this.messageDiagnostics.refs(context),
        aiState(
          'preparing',
          event.purpose === 'compression' ? 'context_compressing' : 'model_prepared',
          event.purpose === 'compression'
            ? '正在压缩上下文，正式回复请求尚未提交。'
            : '上下文已构造，尚未发起正式模型请求。',
          false,
          id,
        ),
      )
      const retained = new Set(this.traces.map((row) => row.id))
      for (const key of this.traceStarted.keys())
        if (!retained.has(key)) this.traceStarted.delete(key)
      this.log(
        event.purpose === 'compression' ? '上下文摘要请求' : 'AI 请求',
        compression.success && compression.data.triggered
          ? `上下文压缩：${compression.data.beforeTokens} → ${compression.data.afterTokens} 估算 token（16K 触发，目标 8K）。`
          : '已按时间合并本机已采集聊天、可读的平台历史及当前消息；展开请求查看实际上下文。',
        storeId,
        uid,
        undefined,
        id,
      )
      return id
    }
    const row = this.traces.find((t) => t.id === event.traceId)
    if (row) {
      if (
        event.type === 'product-round' &&
        typeof event.round === 'number' &&
        event.round >= 1 &&
        event.round <= 8
      ) {
        const rounds = (row.productRounds ??= [])
        const round = rounds.find((item) => item.round === event.round)
        if (event.status === 'prepared' && !round) {
          const materials = productMaterialsTraceSchema.safeParse(event.productMaterials)
          rounds.push({
            round: event.round,
            wire: json(event.wire),
            ...(storeId === row.storeId &&
              materials.success && {
                // 保留模型请求原样，额外展示的采集文字同样遵守日志脱敏和长度上限。
                productMaterials: materials.data.map((item) => ({
                  ...item,
                  snapshot: item.snapshot && {
                    ...item.snapshot,
                    title: redact(item.snapshot.title).slice(0, 500),
                    body: redact(item.snapshot.body).slice(0, PRODUCT_MATERIAL_TRACE_LIMIT),
                  },
                })),
              }),
          })
        }
        if (event.status === 'failed' && round) round.error = text(event.error)
      }
      if (event.type === 'submitted') {
        const round = row.productRounds?.at(-1)
        if (round) round.submittedAt = Date.now()
        row.submittedAt = Date.now()
        this.messageDiagnostics.byTrace(
          row.id,
          aiState(
            row.purpose === 'compression' ? 'preparing' : 'requesting',
            row.purpose === 'compression' ? 'context_compressing' : 'model_submitted',
            row.purpose === 'compression'
              ? '正在压缩上下文：摘要请求已发起，正式回复尚未提交。'
              : '已发起正式 AI 请求，等待模型生成正文。',
            row.purpose === 'compression' ? false : true,
            row.id,
          ),
        )
      }
      if ((event.type === 'result' || event.type === 'error') && row.completedAt === undefined) {
        row.completedAt = Date.now()
        // 正式回复由 AiClient 提供完整生成耗时（含上下文准备/压缩）；摘要回合从请求记录开始。
        row.durationMs =
          typeof event.durationMs === 'number' &&
          Number.isFinite(event.durationMs) &&
          event.durationMs >= 0
            ? Math.round(event.durationMs)
            : Math.max(
                0,
                Math.round(
                  performance.now() - (this.traceStarted.get(row.id) ?? performance.now()),
                ),
              )
        this.traceStarted.delete(row.id)
      }
      if (event.type === 'result') {
        row.reply = redact(text(event.reply))
        if (row.purpose === 'reply')
          this.messageDiagnostics.byTrace(
            row.id,
            aiState(
              'generated',
              'generated',
              '正文已生成，等待形成发送候选。',
              row.submittedAt !== undefined,
              row.id,
            ),
          )
        this.log(
          row.purpose === 'compression' ? '摘要结果' : 'AI 生成',
          row.reply,
          storeId,
          uid,
          undefined,
          row.id,
        )
      }
      if (event.type === 'error') {
        row.error = text(event.error)
        this.messageDiagnostics.byTrace(
          row.id,
          aiState(
            'failed',
            'model_failed',
            '模型处理失败：' + row.error,
            row.submittedAt !== undefined && row.purpose === 'reply',
            row.id,
          ),
        )
        this.log('AI 失败', row.error, storeId, uid, undefined, row.id)
      }
    }
    this.changed()
  }
  private currentIssue(item: Pending, fallback: string) {
    const mode = this.mode(item.row.storeId)
    const issue = storeReplyIssue(readStoreReplyState(this.read(), item.row.storeId))
    if (issue) return issue.message
    if (
      this.closed ||
      Date.now() - item.row.at > 10 * 60 * 1000 ||
      (item.sendMode.mode === 'auto' &&
        (mode.mode !== 'auto' || mode.revision !== item.sendMode.revision)) ||
      !item.proposal.isCurrent() ||
      this.fingerprint(item.proposal) !== item.baseline
    )
      return item.proposal.invalidReason?.() || fallback
    return ''
  }
  private mode(storeId: string): StoreSendModeState {
    return this.options.readMode?.(storeId) ?? { mode: 'review', revision: 0 }
  }
  /** 复核平台最新历史，防止确认期间刚到的新消息尚未来得及写入本机归档。 */
  private newPageBuyer(before: unknown, after: unknown) {
    const a = pageReviewSchema.safeParse(before),
      b = pageReviewSchema.safeParse(after)
    return (
      a.success &&
      b.success &&
      a.data.known &&
      b.data.known &&
      a.data.page === b.data.page &&
      a.data.uid === b.data.uid &&
      b.data.messages.at(-1)?.from === 'buyer' &&
      pageReviewFingerprint(before) !== pageReviewFingerprint(after)
    )
  }
  private async historyCurrent(
    proposal: SendProposal,
  ): Promise<
    { ok: true } | { ok: false; retryable: boolean; reason: string; retryNewMessage?: boolean }
  > {
    if (proposal.getPageReview) {
      const baseline = pageReviewFingerprint(proposal.pageReview)
      if (!baseline)
        return {
          ok: false,
          retryable: false,
          reason: '生成前未能取得这位买家的网页消息基线，请恢复本会话 AI 重新生成。',
        }
      let latest: unknown
      try {
        latest = await proposal.getPageReview(true)
      } catch {
        return {
          ok: false,
          retryable: true,
          reason: '网页消息读取暂时失败，未发送。请打开该买家会话后再次确认。',
        }
      }
      const current = pageReviewFingerprint(latest)
      if (!current)
        return {
          ok: false,
          retryable: true,
          reason: '暂时无法核对这位买家的网页消息，未发送。请打开该会话，等待消息加载后再次确认。',
        }
      return current === baseline
        ? { ok: true }
        : {
            ok: false,
            retryable: false,
            reason: '检测到该买家网页消息已变化，旧候选已失效，请重新生成。',
            retryNewMessage: this.newPageBuyer(proposal.pageReview, latest),
          }
    }
    const baseline = threadSchema.safeParse(proposal.thread)
    const latest = await proposal.getHistory()
    if (!latest.known)
      return {
        ok: false,
        retryable: true,
        reason: '平台历史暂时读取失败，未发送。候选已保留，请稍后再次确认。',
      }
    const current = threadSchema.safeParse(latest.messages)
    if (!baseline.success || !current.success)
      return {
        ok: false,
        retryable: true,
        reason: '平台历史格式暂时无法核对，未发送，请稍后重试。',
      }
    const signature = (m: Thread[number]) => `${m.from}:${m.msgId || ''}:${m.ts || 0}:${m.content}`
    const keys = new Set(baseline.data.map(signature))
    const last = Math.max(0, ...baseline.data.map((m) => m.ts || 0))
    return current.data.some((m) => !keys.has(signature(m)) && (m.ts || 0) >= last)
      ? { ok: false, retryable: false, reason: '平台会话已有新消息，请重新生成。' }
      : { ok: true }
  }
  async propose(proposal: SendProposal): Promise<boolean> {
    // 在任何异步读取前固定授权版本；之后开启自动模式不会追认旧审核候选。
    const sendMode = { ...this.mode(proposal.storeId) }
    if (this.closed || !proposal.isCurrent()) return false
    if (this.pending.size >= 100) {
      this.log(
        '候选未放行',
        '待确认候选已达 100 条，请先处理已有候选。',
        proposal.storeId,
        proposal.uid,
      )
      return false
    }
    if (redact(proposal.text) !== proposal.text) {
      this.log(
        '候选未放行',
        '回复包含疑似密钥，已阻止发送，请人工核对。',
        proposal.storeId,
        proposal.uid,
      )
      return false
    }
    if (
      (!Array.isArray(proposal.thread) || !proposal.thread.length) &&
      !pageReviewFingerprint(proposal.pageReview)
    ) {
      const history = await proposal.getHistory()
      if (!history.known) {
        this.log('候选未放行', '无法读取会话历史，未允许发送。', proposal.storeId, proposal.uid)
        return false
      }
      proposal.thread = history.messages
    }
    const previous = [...this.pending.values()].find(
      (p) => p.row.storeId === proposal.storeId && p.row.uid === proposal.uid,
    )
    if (previous) this.finish(previous, 'expired', '已被新的候选替代')
    const related = this.traces.filter(
      (t) => t.storeId === proposal.storeId && t.uid === proposal.uid && t.purpose === 'reply',
    )
    const trace = related.find((t) => t.id === proposal.traceId) ?? related.at(-1)
    const product = trace?.product
    const row: ReplyReview = {
      sendMode: sendMode.mode,
      id: randomUUID(),
      at: Date.now(),
      ...this.identity(proposal.storeId, proposal.uid),
      ...(product ? { product } : {}),
      text: redact(proposal.text),
      traceId: proposal.traceId || trace?.id || '',
      status: 'pending',
      reason:
        sendMode.mode === 'auto'
          ? '本店已显式开启自动发送，正在复核会话；平台尚未确认发送。'
          : '等待你确认后才发送；关闭日志窗不会发送。',
    }
    if (proposal.answerImages?.count)
      row.reason += ` 本条回答附带 ${proposal.answerImages.count} 张图片。`
    if (row.traceId)
      this.messageDiagnostics.byTrace(
        row.traceId,
        aiState(
          'confirming',
          sendMode.mode === 'auto' ? 'auto_verifying' : 'awaiting_confirmation',
          row.reason,
          null,
          row.traceId,
        ),
      )
    return new Promise<boolean>((resolve) => {
      const item: Pending = {
        sendMode,
        row,
        resolve,
        proposal,
        baseline: this.fingerprint(proposal),
        timer: setInterval(() => {
          const issue = this.currentIssue(item, '候选已过期或会话状态已改变，旧回复已作废。')
          if (issue) this.finish(item, 'expired', issue)
          else if (proposal.getPageReview && !item.checking) {
            item.checking = true
            void proposal
              .getPageReview(false)
              .then((snapshot) => {
                const before = pageReviewFingerprint(proposal.pageReview),
                  after = pageReviewFingerprint(snapshot)
                if (before && after && before !== after && this.pending.get(row.id) === item) {
                  item.proposal.retryNewMessage = this.newPageBuyer(proposal.pageReview, snapshot)
                  this.finish(item, 'expired', '检测到该买家网页消息已变化，旧候选已作废。')
                }
              })
              .catch(() => {})
              .finally(() => {
                item.checking = false
              })
          }
        }, 500),
      }
      item.timer.unref?.()
      this.replies.push(row)
      this.replies = this.replies
        .filter((r) => r.status === 'pending' || r.status === 'sending')
        .concat(
          this.replies.filter((r) => r.status !== 'pending' && r.status !== 'sending').slice(-100),
        )
      this.pending.set(row.id, item)
      this.log(
        sendMode.mode === 'auto' ? '自动发送复核' : '待确认发送',
        proposal.text,
        proposal.storeId,
        proposal.uid,
        undefined,
        row.traceId,
      )
      if (sendMode.mode === 'auto')
        void this.approve(item, true).catch(() => {
          // 临时不可读只保留候选供人工核对，不自动循环批准或重试发送。
        })
    })
  }
  private finish(item: Pending, status: 'rejected' | 'expired', reason: string) {
    if (status === 'expired') {
      item.proposal.reviewExpired = true
      const current = this.read().conversations.find(
        (c) => c.storeId === item.row.storeId && c.uid === item.row.uid,
      )
      item.proposal.retryNewMessage =
        item.proposal.retryNewMessage === true ||
        (!!current?.messages.length &&
          current.messages.at(-1)?.from === 'buyer' &&
          this.fingerprint(item.proposal) !== item.baseline)
    }
    clearInterval(item.timer)
    this.pending.delete(item.row.id)
    item.row.status = status
    if (status === 'expired' && item.proposal.retryNewMessage)
      reason = '买家有新消息，旧候选已作废；引擎会继续处理最新消息，无需因此手动恢复会话。'
    item.row.reason = reason
    item.resolve(false)
    if (item.row.traceId)
      this.messageDiagnostics.byTrace(
        item.row.traceId,
        aiState('canceled', status, reason, null, item.row.traceId),
      )
    this.log(
      status === 'rejected' ? '已拒绝发送' : '候选失效',
      reason,
      item.row.storeId,
      item.row.uid,
      undefined,
      item.row.traceId,
    )
  }
  async decide(input: unknown) {
    const value = reviewDecisionSchema.parse(input),
      item = this.pending.get(value.id)
    if (!item || item.row.status !== 'pending') throw new Error('候选已处理或失效，不能重复发送')
    if (!value.approve) {
      this.finish(item, 'rejected', '你已取消发送，本会话暂停 AI；可在辅助中心恢复。')
      return
    }
    await this.approve(item, false)
  }
  /** 人工与显式自动模式共用当前性、历史、过期及一次性放行检查。 */
  private async approve(item: Pending, automatic: boolean) {
    const id = item.row.id
    const initialIssue = this.currentIssue(item, '会话或店铺状态已变化，未发送，请重新生成。')
    if (initialIssue) {
      this.finish(item, 'expired', initialIssue)
      throw new Error(item.row.reason)
    }
    let history: Awaited<ReturnType<ReviewConsole['historyCurrent']>>
    try {
      history = await this.historyCurrent(item.proposal)
    } catch {
      history = {
        ok: false,
        retryable: true,
        reason: '平台历史暂时读取失败，未发送。候选已保留，请稍后再次确认。',
      }
    }
    if (this.pending.get(id) !== item || item.row.status !== 'pending')
      throw new Error('候选已在其他窗口处理或失效')
    const historyIssue = this.currentIssue(
      item,
      '复核期间会话或店铺状态已变化，未发送，请重新生成。',
    )
    if (historyIssue) {
      this.finish(item, 'expired', historyIssue)
      throw new Error(item.row.reason)
    }
    if (!history.ok) {
      item.proposal.retryNewMessage = history.retryNewMessage === true
      if (history.retryable) {
        item.row.reason = history.reason
        this.log('确认暂未放行', history.reason, item.row.storeId, item.row.uid)
      } else this.finish(item, 'expired', history.reason)
      throw new Error(history.reason)
    }
    // 异步复核期间另一窗口可能已批准；第二次检查确保一次确认只能放行一次。
    if (!this.pending.has(id)) throw new Error('候选已在其他窗口处理')
    clearInterval(item.timer)
    this.pending.delete(id)
    item.row.status = 'sending'
    item.row.reason = automatic
      ? '本店自动模式复核通过，正在等待平台发送结果。'
      : '你已确认，正在等待平台发送结果。'
    if (item.row.traceId)
      this.messageDiagnostics.byTrace(
        item.row.traceId,
        aiState('sending', 'sending', item.row.reason, true, item.row.traceId),
      )
    this.log(
      automatic ? '自动模式放行' : '确认发送',
      item.proposal.text,
      item.row.storeId,
      item.row.uid,
      undefined,
      item.row.traceId,
    )
    // changed 回调可能触发模式变更或停止 AI；在向原发送 worker 放行前最后核对。
    const finalIssue = this.currentIssue(item, '放行前店铺、会话或发送模式已变化，未发送。')
    if (finalIssue) {
      this.finish(item, 'expired', finalIssue)
      return
    }
    item.resolve(true)
  }
  /** A final-text safety check can reject before creating or approving a candidate. */
  rejectFinalText(storeId: string, uid: string, reason: string) {
    this.log('候选未放行', reason, storeId, uid)
  }
  /** 已批准候选失效时结束“正在发送”显示；不产生发送结果，也不重发。 */
  cancelSending(storeId: string, uid: string, reason: string) {
    for (const row of this.replies)
      if (row.storeId === storeId && row.uid === uid && row.status === 'sending') {
        row.status = 'failed'
        row.reason = reason
        if (row.traceId)
          this.messageDiagnostics.byTrace(
            row.traceId,
            aiState('canceled', 'welcome_delay_cancelled', reason, null, row.traceId),
          )
        this.log('发送前复核取消', reason, storeId, uid)
      }
    this.changed()
  }
  dispose() {
    this.productRequests = []
    this.productReplyTraceIds.clear()
    this.closed = true
    for (const item of this.pending.values())
      this.finish(item, 'expired', '本地服务已关闭，不会发送')
    this.logs = []
    this.traces = []
    this.traceStarted.clear()
    this.messageDiagnostics.clear()
    this.replies = []
  }
}
