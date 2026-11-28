import { StringDecoder } from 'node:string_decoder'

/**
 * 京麦原生接收协议（JmMsg.dll → 127.0.0.1:19995）。
 *
 * 协议是 TCP + JSON + CRLFCRLF，不是 HTTP/WebSocket。分帧、身份/正文合并和正文解码
 * 都以交付包 docs/02、docs/03 的实测行为为基线；本文件只做纯计算，不建连接。
 */

export const JINGMAI_HANDSHAKE = '{"method":"getprocessid"}\r\n\r\n'

const FRAME_DELIMITER = '\r\n\r\n'
const MAX_BUFFER_CHARS = 4 * 1024 * 1024
const DEFAULT_MERGE_WINDOW_MS = 800

export interface JingmaiRawFrame {
  [key: string]: unknown
}

export interface JingmaiSession {
  buyerPin: string
  venderId: string
}

export type JingmaiMessageType = 'text' | 'image' | 'card'
export type JingmaiDecodedKind = 'text' | 'image' | 'video' | 'file' | 'emoji' | 'card' | 'unknown'

export interface JingmaiDecodedBody {
  type: JingmaiMessageType
  kind: JingmaiDecodedKind
  content: string
  imageUrl?: string
  goodsId?: string
  skuId?: string
  goodsTitle?: string
  orderId?: string
  orderStatus?: string
  cardKind?: 'goods' | 'order'
  rawType: string
}

export interface JingmaiIdentity {
  pushType: string
  pin: string
  msgId: string
  sessionId: string
  processId: number
  timestamp: number
  body: unknown
}

export interface JingmaiNotify {
  pushType: string
  sessionId: string
  msgId: string
  body: unknown
  processId: number
  timestamp: number
}

export interface JingmaiAssembledPush {
  key: string
  processId: number
  pushType: string
  sessionId: string
  buyerPin: string
  venderId: string
  msgId: string
  timestamp: number
  body: JingmaiDecodedBody | null
}

interface PendingSlots {
  identity?: JingmaiIdentity
  notify?: JingmaiNotify
  due: number
  order: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** type 字段既可能是数字也可能是字符串；统一成可比较的小写文本。 */
function typeOf(value: unknown): string {
  if (typeof value === 'string') return value.trim().toLowerCase()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function numberOr(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/**
 * 跨 chunk 的 UTF-8 解码 + 分隔符/花括号分帧。
 * 参考实现按 chunk 独立 toString，会截断汉字；这里用 StringDecoder 保留半个码点。
 */
export class FrameStream {
  readonly #decoder = new StringDecoder('utf8')
  #buffer = ''

  push(chunk: Buffer | string): JingmaiRawFrame[] {
    this.#buffer += Buffer.isBuffer(chunk) ? this.#decoder.write(chunk) : String(chunk)
    return this.#drain()
  }

  reset(): void {
    this.#buffer = ''
  }

  get remainder(): string {
    return this.#buffer
  }

  #drain(): JingmaiRawFrame[] {
    const frames: JingmaiRawFrame[] = []
    for (;;) {
      let buffer = this.#buffer.replace(/^[\s\0]+/, '')
      if (!buffer) {
        this.#buffer = ''
        return frames
      }
      const delimiter = buffer.indexOf(FRAME_DELIMITER)
      if (delimiter >= 0) {
        const prefix = buffer.slice(0, delimiter).trim()
        buffer = buffer.slice(delimiter + FRAME_DELIMITER.length)
        this.#buffer = buffer
        if (!prefix) continue
        const parsed = parseObject(prefix)
        if (parsed) frames.push(parsed)
        continue
      }
      if (!buffer.startsWith('{')) {
        const start = buffer.indexOf('{')
        if (start < 0) {
          this.#buffer = ''
          return frames
        }
        buffer = buffer.slice(start)
      }
      const end = findObjectEnd(buffer)
      if (end < 0) {
        // 无分隔符且对象未闭合：超限说明流已失去同步，丢弃到下一个对象起点。
        this.#buffer = buffer.length > MAX_BUFFER_CHARS ? buffer.slice(buffer.length - 2) : buffer
        return frames
      }
      this.#buffer = buffer.slice(end)
      const parsed = parseObject(buffer.slice(0, end))
      if (parsed) frames.push(parsed)
    }
  }
}

function parseObject(text: string): JingmaiRawFrame | null {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}

/** 花括号计数，尊重双引号字符串与反斜杠转义；返回对象结束后的下标。 */
function findObjectEnd(text: string): number {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return index + 1
    }
  }
  return -1
}

/** sessionId = buyerPin:app:venderId；只有末段是纯数字时才认店号，保留前导零。 */
export function parseSessionId(sessionId: string): JingmaiSession {
  const value = String(sessionId ?? '').trim()
  if (!value) return { buyerPin: '', venderId: '' }
  const parts = value.split(':')
  if (parts.length >= 3) {
    const buyerPin = textOf(parts[0])
    const venderId = textOf(parts[parts.length - 1])
    return { buyerPin, venderId: /^\d+$/.test(venderId) ? venderId : '' }
  }
  return { buyerPin: textOf(parts[0]), venderId: '' }
}

/** uid 采用 buyerPin#venderId；店号不是纯数字时只用买家 pin，避免伪造复合键。 */
export function jingmaiBuyerKey(buyerPin: string, venderId: string): string {
  const pin = String(buyerPin ?? '').trim()
  const vender = String(venderId ?? '').trim()
  return pin && /^\d+$/.test(vender) ? `${pin}#${vender}` : pin
}

export function parseBuyerKey(key: string): JingmaiSession {
  const value = String(key ?? '').trim()
  const index = value.lastIndexOf('#')
  if (index > 0) {
    const pin = value.slice(0, index)
    const venderId = value.slice(index + 1)
    if (/^\d+$/.test(venderId)) return { buyerPin: pin, venderId }
  }
  return { buyerPin: value, venderId: '' }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

/** body 既可能是对象，也可能是 JSON 字符串；纯文本字符串按文本消息处理。 */
export function parseBody(value: unknown): Record<string, unknown> | string | null {
  if (value === null || value === undefined) return null
  if (isRecord(value)) return value
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  try {
    const parsed: unknown = JSON.parse(text)
    if (isRecord(parsed)) return parsed
    if (typeof parsed === 'string') return parsed
    return null
  } catch {
    return text.startsWith('{') || text.startsWith('[') ? null : text
  }
}

function joinedTexts(body: Record<string, unknown>): string {
  const nested = asRecord(body.body)
  const groups = [
    ...(Array.isArray(body.texts) ? body.texts : []),
    ...(nested && Array.isArray(nested.texts) ? nested.texts : []),
  ]
  return groups
    .map((item) => textOf(asRecord(item)?.content))
    .filter(Boolean)
    .join('\n')
    .trim()
}

function contentText(body: Record<string, unknown>): string {
  const nested = asRecord(body.body)
  for (const value of [body.content, nested?.content, body.msg, body.data]) {
    const text = textOf(value)
    if (text) return text
  }
  return ''
}

function walkStrings(
  value: unknown,
  visit: (record: Record<string, unknown>) => void,
  depth = 0,
): void {
  if (depth > 4 || value === null || value === undefined) return
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 8)) walkStrings(item, visit, depth + 1)
    return
  }
  const record = asRecord(value)
  if (!record) return
  visit(record)
  for (const key of [
    'productInfo',
    'template',
    'tplData',
    'data',
    'wares',
    'items',
    'chatinfo',
    'param',
  ]) {
    if (key in record) walkStrings(record[key], visit, depth + 1)
  }
}

function firstText(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = textOf(record[key])
    if (value) return value
  }
  return ''
}

/** 卡片/商品/订单字段散落在不同层级；只提取接待需要的稳定字段，顺带保留原始结构。 */
function cardFields(body: Record<string, unknown>): Partial<JingmaiDecodedBody> {
  const fields: Partial<JingmaiDecodedBody> = {}
  walkStrings(body, (record) => {
    if (!fields.goodsId) {
      const goods = firstText(record, ['goodsId', 'goods_id', 'spuId', 'wareId', 'productId'])
      if (goods) fields.goodsId = goods
    }
    if (!fields.skuId) {
      const sku = firstText(record, ['skuId', 'sku', 'wareSkuId', 'pid'])
      if (sku) fields.skuId = sku
    }
    if (!fields.goodsTitle) {
      const title = firstText(record, ['goodsTitle', 'wareName', 'productName', 'name', 'title'])
      if (title) fields.goodsTitle = title
    }
    if (!fields.orderId) {
      const order = firstText(record, ['orderId', 'order_id', 'orderSn'])
      if (order) fields.orderId = order
    }
    if (!fields.orderStatus) {
      const status = firstText(record, ['orderStatus', 'orderStateName', 'stateName'])
      if (status) fields.orderStatus = status
    }
  })
  return fields
}

const TYPE_LABELS: Record<number, string> = {
  256: '在吗？',
}

/**
 * 数字 type 表来自交付包实测：1 文本、2/6 卡片、3 图片、4 文件、5 表情、7/8 视频、
 * 256「在吗？」。结构化 chat_message 与 texts[] 优先，避免把卡片正文当纯文本。
 */
export function decodeBody(value: unknown): JingmaiDecodedBody | null {
  const body = parseBody(value)
  if (body === null) return null
  if (typeof body === 'string') {
    return body
      ? { type: 'text', kind: 'text', content: body.slice(0, 2000), rawType: 'text' }
      : null
  }
  const nested = asRecord(body.body)
  const envelopeContent = body.type === 'chat_message' ? textOf(nested?.content) : ''
  const texts = joinedTexts(body)
  const content = contentText(body)
  const rawType = typeOf(body.type ?? nested?.type ?? body.subType)
  const numeric = Number(rawType)
  const card = cardFields(body)

  if (envelopeContent) {
    const kind = typeOf(nested?.type)
    if (kind === 'image') return imageBody(body, numeric || 3)
    if (kind === 'video')
      return { type: 'text', kind: 'video', content: '[视频]', rawType: kind || 'video' }
    return { type: 'text', kind: 'text', content: envelopeContent, rawType: kind || 'text' }
  }
  if (texts) return { type: 'text', kind: 'text', content: texts, rawType: rawType || 'text' }

  if (numeric === 1) {
    return content ? { type: 'text', kind: 'text', content, rawType: '1' } : null
  }
  if (numeric === 3 || rawType === 'image') return imageBody(body, numeric)
  if (numeric === 4 || rawType === 'file') {
    const name = firstText(body, ['name', 'fileName'])
    return {
      type: 'text',
      kind: 'file',
      content: name ? `[文件] ${name}` : '[文件]',
      rawType: rawType || '4',
    }
  }
  if (numeric === 5 || rawType === 'emoji' || rawType === 'emotion') {
    return { type: 'text', kind: 'emoji', content: '[表情]', rawType: rawType || '5' }
  }
  if (numeric === 7 || numeric === 8 || rawType === 'video') {
    return { type: 'text', kind: 'video', content: '[视频]', rawType: rawType || String(numeric) }
  }
  if (numeric === 2 || numeric === 6 || rawType === 'template' || rawType === 'card') {
    return cardBody(card, content, rawType)
  }
  if (numeric === 256 || rawType === '256') {
    return { type: 'text', kind: 'text', content: '在吗？', rawType: '256' }
  }
  if (content) return { type: 'text', kind: 'text', content, rawType: rawType || 'text' }
  if (Object.keys(card).length) return cardBody(card, '', rawType)
  if (rawType && numeric !== 0 && !Number.isFinite(numeric)) {
    return { type: 'text', kind: 'unknown', content: `[消息 type=${rawType}]`, rawType }
  }
  if (numeric > 0) {
    const label = TYPE_LABELS[numeric] ?? `[消息 type=${numeric}]`
    return { type: 'text', kind: 'unknown', content: label, rawType: String(numeric) }
  }
  return null
}

function imageBody(body: Record<string, unknown>, numeric: number): JingmaiDecodedBody {
  const nested = asRecord(body.body)
  const url = firstText(body, ['url', 'imageUrl', 'image', 'thumbnail']) || textOf(nested?.url)
  return {
    type: 'image',
    kind: 'image',
    content: '[图片]',
    ...(url ? { imageUrl: url } : {}),
    rawType: String(numeric || 'image'),
  }
}

function cardBody(
  card: Partial<JingmaiDecodedBody>,
  content: string,
  rawType: string,
): JingmaiDecodedBody {
  if (card.orderId) {
    return {
      type: 'card',
      kind: 'card',
      content: `[订单] ${card.orderId}`,
      ...card,
      cardKind: 'order',
      rawType: rawType || 'card',
    }
  }
  if (card.goodsTitle || card.goodsId) {
    return {
      type: 'card',
      kind: 'card',
      content: `[商品] ${card.goodsTitle || card.goodsId}`,
      ...card,
      cardKind: 'goods',
      rawType: rawType || 'card',
    }
  }
  return {
    type: 'card',
    kind: 'card',
    content: content || '[卡片]',
    ...card,
    rawType: rawType || 'card',
  }
}

function notifyIdentity(
  frame: JingmaiRawFrame,
  body: unknown,
): { sessionId: string; msgId: string } {
  const nested = asRecord(parseBody(body))
  const envelope = asRecord(nested?.body)
  return {
    sessionId:
      textOf(frame.sessionId) || textOf(nested?.sessionId) || textOf(envelope?.sessionId) || '',
    msgId:
      textOf(frame.msgId) ||
      textOf(nested?.msgId) ||
      textOf(nested?.id) ||
      textOf(envelope?.msgId) ||
      '',
  }
}

const IDENTITY_TYPES = new Set(['onRecvMessage', 'onSendMessage'])
const NOTIFY_TYPE = 'onRecvNotifyMessage'

/**
 * 身份帧与正文帧合并（800ms，重置式）。
 *
 * 交付包指出的原实现缺陷是「单槽覆盖」和「跨 pid 串键」。这里按
 * (pid, sessionId, msgId) 建多槽，并在正文先到时先存 notify 槽；identity 后到会合并
 * 到同一槽，不把同一会话的多条消息互相覆盖。
 */
export class PushAssembler {
  readonly #pending = new Map<string, PendingSlots>()
  readonly #mergeWindowMs: number
  #sequence = 0

  constructor(options: { mergeWindowMs?: number } = {}) {
    this.#mergeWindowMs = options.mergeWindowMs ?? DEFAULT_MERGE_WINDOW_MS
  }

  get size(): number {
    return this.#pending.size
  }

  feed(processId: number, frame: JingmaiRawFrame, now = Date.now()): string | null {
    const pid = Number(processId) || 0
    const pushType = textOf(frame.push_type)
    const sessionId = textOf(frame.sessionId)
    const msgId = textOf(frame.msgId)
    const order = ++this.#sequence

    if (IDENTITY_TYPES.has(pushType)) {
      if (!sessionId && !msgId) return null
      const identity: JingmaiIdentity = {
        pushType,
        pin: textOf(frame.pin),
        msgId,
        sessionId,
        processId: pid,
        timestamp: numberOr(frame.timestamp, now),
        body: frame.body,
      }
      const existing = this.#findNotifyOnly(pid, sessionId, msgId)
      if (existing) {
        const slots = this.#pending.get(existing)
        if (slots) {
          slots.identity = identity
          slots.due = now + this.#mergeWindowMs
          return existing
        }
      }
      const key = this.#keyFor('i', pid, sessionId, msgId, order)
      const slots = this.#pending.get(key)
      if (slots) {
        slots.identity = identity
        slots.due = now + this.#mergeWindowMs
        return key
      }
      this.#pending.set(key, { identity, due: now + this.#mergeWindowMs, order })
      return key
    }

    if (pushType !== NOTIFY_TYPE) return null
    const ids = notifyIdentity(frame, frame.body)
    const notify: JingmaiNotify = {
      pushType,
      sessionId: ids.sessionId || sessionId,
      msgId: ids.msgId || msgId,
      body: frame.body,
      processId: pid,
      timestamp: numberOr(frame.timestamp, now),
    }
    const target = this.#matchNotifyTarget(pid, notify)
    if (target) {
      const slots = this.#pending.get(target)
      if (slots) {
        slots.notify = notify
        slots.due = now + this.#mergeWindowMs
        return target
      }
    }
    const key = this.#keyFor('n', pid, notify.sessionId, notify.msgId, order)
    this.#pending.set(key, { notify, due: now + this.#mergeWindowMs, order })
    return key
  }

  /** 到期合并；没有正文的身份帧也在这里出队，由上层判断是否可入队。 */
  flushDue(now = Date.now()): JingmaiAssembledPush[] {
    const due = [...this.#pending.entries()]
      .filter(([, slots]) => slots.due <= now)
      .sort((left, right) => left[1].order - right[1].order)
      .map(([key]) => key)
    const out: JingmaiAssembledPush[] = []
    for (const key of due) {
      const assembled = this.flush(key)
      if (assembled) out.push(assembled)
    }
    return out
  }

  flush(key: string): JingmaiAssembledPush | null {
    const slots = this.#pending.get(key)
    if (!slots) return null
    this.#pending.delete(key)
    return assemble(key, slots)
  }

  clear(): void {
    this.#pending.clear()
    this.#sequence = 0
  }

  #keyFor(prefix: string, pid: number, sessionId: string, msgId: string, order: number): string {
    const suffix = msgId || `#${order}`
    return `${pid}|${prefix}|${sessionId}|${suffix}`
  }

  #findNotifyOnly(pid: number, sessionId: string, msgId: string): string | null {
    for (const [key, slots] of this.#pending) {
      if (slots.identity || !slots.notify) continue
      if (slots.notify.processId !== pid) continue
      if (msgId && slots.notify.msgId === msgId) return key
      if (sessionId && slots.notify.sessionId === sessionId) return key
    }
    return null
  }

  #matchNotifyTarget(pid: number, notify: JingmaiNotify): string | null {
    const identities: [string, PendingSlots][] = []
    for (const entry of this.#pending) {
      if (entry[1].identity && entry[1].identity.processId === pid) identities.push(entry)
    }
    identities.sort((left, right) => left[1].order - right[1].order)
    if (notify.msgId) {
      const hit = identities.find(
        ([, slots]) => !slots.notify && slots.identity?.msgId === notify.msgId,
      )
      if (hit) return hit[0]
    }
    if (notify.sessionId) {
      const hit = identities.find(
        ([, slots]) => !slots.notify && slots.identity?.sessionId === notify.sessionId,
      )
      if (hit) return hit[0]
    }
    if (!notify.sessionId && !notify.msgId) {
      // 匿名正文只认卖家方向最后一条未完成的身份帧（交付包原实现同一启发式）。
      const sellers = identities.filter(
        ([, slots]) => !slots.notify && slots.identity?.pushType === 'onSendMessage',
      )
      if (sellers.length) return sellers[sellers.length - 1][0]
    }
    return null
  }
}

/** DLL 时间戳单位未文档化：秒/毫秒/微秒都归一到毫秒，避免回显窗口判定错位。 */
function normalizeMessageTimestamp(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return Date.now()
  if (value < 100_000_000_000) return Math.round(value * 1000)
  if (value > 100_000_000_000_000) return Math.round(value / 1000)
  return Math.round(value)
}

function assemble(key: string, slots: PendingSlots): JingmaiAssembledPush | null {
  const identity = slots.identity
  const notify = slots.notify
  if (!identity && !notify) return null
  const sessionId = identity?.sessionId || notify?.sessionId || ''
  const { buyerPin, venderId } = parseSessionId(sessionId)
  const msgId = identity?.msgId || notify?.msgId || ''
  const rawBody = notify?.body ?? identity?.body
  return {
    key,
    processId: identity?.processId || notify?.processId || 0,
    pushType: identity?.pushType || notify?.pushType || '',
    sessionId,
    buyerPin: buyerPin || identity?.pin || '',
    venderId,
    msgId,
    timestamp: normalizeMessageTimestamp(identity?.timestamp || notify?.timestamp || 0),
    body: decodeBody(rawBody),
  }
}
