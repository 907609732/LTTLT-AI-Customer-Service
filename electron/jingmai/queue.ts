import type { JingmaiDecodedBody, JingmaiMessageType } from './protocol'
import { jingmaiBuyerKey, parseBuyerKey } from './protocol'

/**
 * 京麦接待队列。
 *
 * 交付包 docs/03 记录了云朵原实现的风险：单槽覆盖、discard 不带上界会把认领后
 * 新到的买家消息一起清掉、去重键不区分店铺。这里按 uid 建多槽，认领返回水位，
 * 完成时只清理水位以内的消息；新到的买家消息保留到下一轮。
 */

export interface JingmaiLocalMessage {
  msgId: string
  from: 'buyer' | 'seller'
  type: JingmaiMessageType
  content: string
  ts: number
  imageUrl?: string
}

export interface JingmaiQueuedMessage extends JingmaiLocalMessage {
  seq: number
}

export interface JingmaiMessageEvent {
  seq: number
  uid: string
  username: string
  from: 'buyer' | 'seller'
  type: string
  content: string
  msgId: string
  ts: number
}

export interface JingmaiPendingRow {
  uid: string
  username: string
  messages: JingmaiLocalMessage[]
  claimedAt: number
}

export interface JingmaiOutgoing {
  text: string
  at: number
  msgId?: string
}

export interface JingmaiQueueOptions {
  now?: () => number
  seenLimit?: number
  historyLimit?: number
  outgoingLimit?: number
  claimLeaseMs?: number
}

interface SessionState {
  uid: string
  buyerPin: string
  venderId: string
  username: string
  pending: Map<string, JingmaiQueuedMessage>
  claim: { at: number; watermark: number } | null
  history: JingmaiQueuedMessage[]
  historyKeys: Set<string>
  outgoing: JingmaiOutgoing[]
}

const GENERIC = (text: string) =>
  !text || text === '[消息]' || /^\[消息 type=\d+\]$/i.test(text) || /^\[卡片\]$/.test(text)

function messageEntry(message: JingmaiLocalMessage, seq: number): JingmaiQueuedMessage {
  return { ...message, seq }
}

export class JingmaiQueue {
  readonly #sessions = new Map<string, SessionState>()
  readonly #seen = new Map<string, true>()
  readonly #events: JingmaiMessageEvent[] = []
  readonly #merchantSent: { uid: string; message: JingmaiLocalMessage }[] = []
  readonly #now: () => number
  readonly #seenLimit: number
  readonly #historyLimit: number
  readonly #outgoingLimit: number
  readonly #claimLeaseMs: number
  #sequence = 0

  constructor(options: JingmaiQueueOptions = {}) {
    this.#now = options.now ?? Date.now
    this.#seenLimit = options.seenLimit ?? 5000
    this.#historyLimit = options.historyLimit ?? 30
    this.#outgoingLimit = options.outgoingLimit ?? 50
    this.#claimLeaseMs = options.claimLeaseMs ?? 60_000
  }

  /** 只有买家方向的消息进入认领队列；卖家方向只记历史与人工回复事件。 */
  ingestBuyer(input: {
    sessionId: string
    buyerPin: string
    venderId: string
    msgId: string
    body: JingmaiDecodedBody | null
    ts: number
  }): boolean {
    if (!input.buyerPin || !input.body) return false
    const seenKey = this.#seenKey(input.venderId, input.msgId)
    if (seenKey) {
      if (this.#seen.has(seenKey)) return false
      this.#seen.set(seenKey, true)
      this.#trimSeen()
    }
    const uid = jingmaiBuyerKey(input.buyerPin, input.venderId)
    const session = this.#session(uid, input.buyerPin, input.venderId, input.buyerPin)
    const key = input.msgId || `anon:${input.body.content}:${input.ts}:${this.#sequence}`
    if (session.pending.has(key)) return false
    const message = messageEntry(
      {
        msgId: input.msgId,
        from: 'buyer',
        type: input.body.type,
        content: input.body.content,
        ts: input.ts,
        ...(input.body.imageUrl ? { imageUrl: input.body.imageUrl } : {}),
      },
      ++this.#sequence,
    )
    session.pending.set(key, message)
    this.#recordEvent(uid, input.buyerPin, message)
    this.#remember(session, message)
    return true
  }

  /**
   * 卖家/客服方向：命中本地 outgoing（15 秒内、文本相同，或 8 秒内泛化正文）判为
   * AI 回声，不产生人工回复事件；其余作为 merchant-message 交给引擎做关键词接管。
   */
  ingestSeller(input: {
    buyerPin: string
    venderId: string
    msgId: string
    body: JingmaiDecodedBody | null
    ts: number
  }): { kind: 'ai-echo' | 'merchant-message' | 'ignored'; text: string } {
    if (!input.buyerPin) return { kind: 'ignored', text: '' }
    const uid = jingmaiBuyerKey(input.buyerPin, input.venderId)
    const session = this.#session(uid, input.buyerPin, input.venderId, input.buyerPin)
    let text = input.body?.content?.trim() ?? ''
    const echo = this.#matchOutgoing(session, text, input.msgId)
    if (GENERIC(text) && echo.text) text = echo.text
    text ||= input.body ? `[消息 ${input.body.type}]` : '[消息]'
    const message = messageEntry(
      {
        msgId: input.msgId,
        from: 'seller',
        type: 'text',
        content: text,
        ts: input.ts,
      },
      ++this.#sequence,
    )
    this.#remember(session, message)
    if (echo.ai) return { kind: 'ai-echo', text }
    this.#merchantSent.push({ uid, message })
    if (this.#merchantSent.length > 200) this.#merchantSent.splice(0, 100)
    this.#recordEvent(uid, input.buyerPin, message)
    return { kind: 'merchant-message', text }
  }

  /** 认领最早的未租约会话；不删除消息，watermark 用于完成时只清理已处理范围。 */
  popPending(): JingmaiPendingRow | null {
    const now = this.#now()
    for (const session of this.#sessions.values()) {
      if (!session.pending.size) continue
      if (session.claim && now - session.claim.at < this.#claimLeaseMs) continue
      const messages = [...session.pending.values()].sort((left, right) => left.seq - right.seq)
      const watermark = messages[messages.length - 1]?.seq ?? this.#sequence
      session.claim = { at: now, watermark }
      return {
        uid: session.uid,
        username: session.username,
        messages: messages.map(({ seq: _seq, ...message }) => message),
        claimedAt: now,
      }
    }
    return null
  }

  release(uid: string): void {
    const session = this.#sessions.get(uid)
    if (session) session.claim = null
  }

  discard(uid: string, watermark?: number): void {
    const session = this.#sessions.get(uid)
    if (!session) return
    const limit = watermark ?? session.claim?.watermark ?? Number.POSITIVE_INFINITY
    for (const [key, message] of session.pending) {
      if (message.seq <= limit) session.pending.delete(key)
    }
    session.claim = null
  }

  history(uid: string, limit = 20): JingmaiLocalMessage[] {
    const session = this.#sessions.get(uid)
    if (!session) return []
    const size = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 20
    return session.history.slice(-size).map(({ seq: _seq, ...message }) => message)
  }

  pendingSnapshot(): { count: number; uids: string[] } {
    const uids = [...this.#sessions.values()]
      .filter((session) => session.pending.size > 0)
      .map((session) => session.uid)
    return { count: uids.length, uids }
  }

  recordOutgoing(uid: string, text: string, msgId?: string): void {
    const parsed = parseBuyerKey(uid)
    const session = this.#session(uid, parsed.buyerPin, parsed.venderId, parsed.buyerPin || uid)
    session.outgoing.push({
      text: String(text).trim(),
      at: this.#now(),
      ...(msgId ? { msgId: String(msgId) } : {}),
    })
    if (session.outgoing.length > this.#outgoingLimit)
      session.outgoing.splice(0, session.outgoing.length - this.#outgoingLimit)
  }

  popMerchantSent(): { uid: string; message: JingmaiLocalMessage }[] {
    return this.#merchantSent.splice(0)
  }

  /** 页面桥明确拒绝时撤回刚记的 outgoing，避免把之后的人工同文消息误判成 AI 回声。 */
  forgetOutgoing(uid: string, text: string): void {
    const session = this.#sessions.get(uid)
    if (!session) return
    const target = String(text).trim()
    for (let index = session.outgoing.length - 1; index >= 0; index--) {
      if (session.outgoing[index]?.text === target) {
        session.outgoing.splice(index, 1)
        return
      }
    }
  }

  drainEvents(sinceSeq: number): JingmaiMessageEvent[] {
    return this.#events.filter((event) => event.seq > sinceSeq)
  }

  get seq(): number {
    return this.#events[this.#events.length - 1]?.seq ?? 0
  }

  stats(): { sessions: number; pending: number; queued: number } {
    let pending = 0
    let queued = 0
    for (const session of this.#sessions.values()) {
      if (session.pending.size) pending++
      queued += session.pending.size
    }
    return { sessions: this.#sessions.size, pending, queued }
  }

  clear(): void {
    this.#sessions.clear()
    this.#seen.clear()
    this.#events.splice(0)
    this.#merchantSent.splice(0)
    this.#sequence = 0
  }

  #session(uid: string, buyerPin: string, venderId: string, username: string): SessionState {
    let session = this.#sessions.get(uid)
    if (!session) {
      session = {
        uid,
        buyerPin,
        venderId,
        username: username || buyerPin,
        pending: new Map(),
        claim: null,
        history: [],
        historyKeys: new Set(),
        outgoing: [],
      }
      this.#sessions.set(uid, session)
    }
    return session
  }

  #seenKey(venderId: string, msgId: string): string {
    if (!msgId) return ''
    return `${venderId || '-'}|${msgId}`
  }

  #trimSeen(): void {
    while (this.#seen.size > this.#seenLimit) {
      const oldest = this.#seen.keys().next().value
      if (oldest === undefined) return
      this.#seen.delete(oldest)
    }
  }

  #remember(session: SessionState, message: JingmaiQueuedMessage): void {
    const key = message.msgId
      ? `${message.from}|${message.msgId}`
      : `${message.from}|${message.ts}|${message.content}`
    if (session.historyKeys.has(key)) return
    session.historyKeys.add(key)
    session.history.push(message)
    while (session.history.length > this.#historyLimit) {
      const removed = session.history.shift()
      if (!removed) break
      session.historyKeys.delete(
        removed.msgId
          ? `${removed.from}|${removed.msgId}`
          : `${removed.from}|${removed.ts}|${removed.content}`,
      )
    }
  }

  #recordEvent(uid: string, username: string, message: JingmaiQueuedMessage): void {
    this.#events.push({
      seq: message.seq,
      uid,
      username,
      from: message.from,
      type: message.type,
      content: message.content,
      msgId: message.msgId,
      ts: message.ts,
    })
    if (this.#events.length > 600) this.#events.splice(0, this.#events.length - 600)
  }

  #matchOutgoing(
    session: SessionState,
    text: string,
    msgId: string,
  ): { ai: boolean; text: string } {
    const now = this.#now()
    const recent = session.outgoing.filter((row) => now - row.at < 15_000)
    if (msgId && recent.some((row) => row.msgId && row.msgId === msgId)) return { ai: true, text }
    const clean = text.trim()
    if (clean && recent.some((row) => row.text && row.text.trim() === clean))
      return { ai: true, text: clean }
    if (GENERIC(clean)) {
      const last = recent.filter((row) => now - row.at < 8_000 && row.text).at(-1)
      if (last) return { ai: true, text: last.text }
    }
    return { ai: false, text: clean }
  }
}
