import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { QIANNIU_PLATFORM_ID } from '../../src/shared/contracts/qianniu'
import type { QianniuService } from './service'

const rowSchema = z.object({
  uid: z.string().max(200).default(''),
  username: z.string().default(''),
  customerName: z.string().default(''),
  ccode: z.string().default(''),
  beforeTs: z.number().optional(),
  waitStartAt: z.number().optional(),
  messages: z.array(z.record(z.string(), z.unknown())).max(1000).default([]),
})
export interface QianniuMessage {
  from: 'buyer' | 'seller'
  type: 'text'
  content: string
  msgId: string
  nativeId?: string
  ts: number
}
interface Pending {
  uid: string
  username: string
  messages: QianniuMessage[]
  beforeTs?: number
  version: string
  claimed?: { version: string; beforeTs?: number }
}
interface MessageEvent extends QianniuMessage {
  uid: string
  username: string
  seq: number
}
export type QianniuPort = Pick<QianniuService, 'call' | 'accounts'>
const value = (input: unknown) => (typeof input === 'string' ? input : '')
const idValue = (input: unknown) => (typeof input === 'number' ? String(input) : value(input))
const ok = () => ({ ok: true as const })
const fail = (detail: string) => ({ ok: false as const, reason: 'hook_not_ready' as const, detail })

/** Unknown roles and media cannot be promoted to buyer text. */
export function qianniuMessages(rows: Record<string, unknown>[], fallbackTs = 0): QianniuMessage[] {
  return rows.flatMap((raw, index) => {
    const role = value(raw.role || raw.sender || raw.from).toLowerCase()
    if (['system', 'sys'].includes(role)) return []
    const from = ['assistant', 'cs', 'seller', 'mall_cs', '2'].includes(role)
      ? 'seller'
      : ['user', 'buyer', 'customer', 'peer', '1'].includes(role)
        ? 'buyer'
        : undefined
    if (!from) throw Error('千牛消息角色尚未识别，已暂停该批处理')
    const kind = value(raw.kind || raw.type)
    if (
      (kind && !['text', 'goods'].includes(kind)) ||
      raw._is_image ||
      raw._is_video ||
      raw._is_file
    )
      throw Error('千牛本轮仅支持文字接待，请人工处理媒体消息')
    const content = value(raw.msg ?? raw.content ?? raw.text ?? raw.recommendTitle).trim()
    if (!content) return []
    if (content.length > 10000) throw Error('千牛单条消息过长，请人工核对')
    const timestamp = Number(
      raw.receivedAt || raw.timestamp || raw.createTimeMs || raw.ts || fallbackTs,
    )
    const ts = timestamp > 1000000000 && timestamp < 100000000000 ? timestamp * 1000 : timestamp
    const msgId =
      idValue(raw.msgId || raw.messageId) ||
      createHash('sha256')
        .update(JSON.stringify([from, content, Number.isFinite(ts) ? ts : 0, index]))
        .digest('hex')
    return [
      {
        from,
        content,
        msgId,
        ...(idValue(raw.msgId || raw.messageId)
          ? { nativeId: idValue(raw.msgId || raw.messageId) }
          : {}),
        ts: Number.isFinite(ts) ? ts : 0,
        type: 'text' as const,
      },
    ]
  })
}

export class QianniuAdapter {
  readonly id = QIANNIU_PLATFORM_ID
  readonly accessMode = 'client-inject'
  private readonly page = randomUUID()
  private active = false
  private pending = new Map<string, Pending>()
  private completed = new Map<string, string>()
  private reviewed = new Map<string, string>()
  private events: MessageEvent[] = []
  private seen = new Set<string>()
  private seq = 0
  private collecting: Promise<void> | undefined
  private generation = 0
  private lastAccountAt = 0
  private authenticated = false

  constructor(
    readonly serviceId: string,
    private port: QianniuPort,
    private mallId = '',
  ) {}

  supports() {
    return ok()
  }
  async ensure() {
    try {
      const accounts = await this.port.accounts()
      this.authenticated = accounts.some(
        (row) =>
          row.serviceId === this.serviceId &&
          row.online &&
          row.nativeReady &&
          (!this.mallId || row.mallId === this.mallId),
      )
      this.lastAccountAt = Date.now()
      return this.authenticated ? ok() : fail('请在千牛登录该客服账号并打开接待中心')
    } catch {
      this.authenticated = false
      return fail('千牛本机服务暂不可用')
    }
  }
  setOpen(open: boolean) {
    this.active = open
    this.generation++
    if (!open) this.authenticated = false
  }
  state() {
    return {
      open: this.active,
      online: this.active && this.authenticated,
      authenticated: this.authenticated,
      awaitingClient: this.active && !this.authenticated,
      lastError: this.active && !this.authenticated ? '等待千牛账号和接待中心就绪' : '',
    }
  }
  async readIdentity() {
    const accounts = await this.port.accounts()
    const account = accounts.find(
      (row) =>
        row.serviceId === this.serviceId &&
        row.nativeReady &&
        row.online &&
        (!this.mallId || row.mallId === this.mallId),
    )
    return {
      authenticated: !!account,
      mallId: account?.mallId || '',
      customerServiceId: this.serviceId,
    }
  }
  private body(uid?: string) {
    return { nick: this.serviceId, serviceId: this.serviceId, ...(uid ? { uid } : {}) }
  }
  private record(uid: string, username: string, messages: QianniuMessage[]) {
    for (const message of messages) {
      const key = JSON.stringify([uid, message.from, message.msgId])
      if (this.seen.has(key)) continue
      this.seen.add(key)
      this.events.push({ ...message, uid, username, seq: ++this.seq })
    }
    this.events = this.events.slice(-600)
    while (this.seen.size > 3000) {
      const oldest = this.seen.values().next().value
      if (oldest === undefined) break
      this.seen.delete(oldest)
    }
  }
  private async collect() {
    if (!this.active) throw Error('千牛店铺已关闭')
    if (Date.now() - this.lastAccountAt > 5000 && !(await this.ensure()).ok)
      throw Error('千牛账号已断开')
    if (!this.authenticated) throw Error('千牛账号尚未连接')
    const generation = this.generation
    const row = rowSchema.parse(await this.port.call('control.popPending', this.body()))
    if (generation !== this.generation || !this.active) return
    if (!row.uid) return
    const messages = qianniuMessages(row.messages, row.waitStartAt || 0)
    const version = JSON.stringify(messages)
    if (this.completed.get(row.uid) === version) return
    const previous = this.pending.get(row.uid)
    if (this.pending.size >= 100 && !previous) {
      await this.port.call('control.release', this.body(row.uid))
      throw Error('千牛待审核会话已达上限，请先处理')
    }
    this.pending.set(row.uid, {
      uid: row.uid,
      username: row.username || row.customerName,
      messages,
      beforeTs: row.beforeTs,
      version,
      claimed: previous?.claimed,
    })
    this.record(row.uid, row.username || row.customerName, messages)
  }
  async drainEvents(cursor: { sinceSeq?: number } = {}) {
    if (!this.collecting)
      this.collecting = this.collect().finally(() => {
        this.collecting = undefined
      })
    await this.collecting
    return {
      ok: true,
      seq: this.seq,
      events: this.events.filter((row) => row.seq > (cursor.sinceSeq || 0)),
    }
  }
  async preparePending() {
    return ok()
  }
  async pendingSnapshot() {
    return { ok: true, count: this.pending.size, uids: [...this.pending.keys()] }
  }
  async popPending() {
    if (!this.active || !this.authenticated) throw Error('千牛账号已断开')
    for (const row of this.pending.values()) {
      if (row.claimed) continue
      row.claimed = { version: row.version, beforeTs: row.beforeTs }
      return { uid: row.uid, username: row.username, messages: row.messages, claimedAt: Date.now() }
    }
    return null
  }
  async release(uid: string) {
    const row = this.pending.get(uid)
    if (row) row.claimed = undefined
    if (this.active) await this.port.call('control.release', this.body(uid))
    return ok()
  }
  async discard(uid: string) {
    const row = this.pending.get(uid)
    if (!row?.claimed) return ok()
    // A newer batch must survive completion of the earlier approved reply.
    if (row.claimed.beforeTs !== undefined)
      await this.port.call('control.discard', { ...this.body(uid), beforeTs: row.claimed.beforeTs })
    if (row.version === row.claimed.version) {
      this.pending.delete(uid)
      this.completed.set(uid, row.version)
      while (this.completed.size > 500) {
        const oldest = this.completed.keys().next().value
        if (oldest === undefined) break
        this.completed.delete(oldest)
      }
    } else row.claimed = undefined
    return ok()
  }
  async conversationHistory(uid: string) {
    const result = z
      .object({ messages: z.array(z.record(z.string(), z.unknown())).max(1000) })
      .parse(await this.port.call('control.chatHistory', this.body(uid)))
    return { ok: true as const, messages: qianniuMessages(result.messages) }
  }
  async reviewHistory(uid: string) {
    try {
      if (!this.active || !(await this.ensure()).ok) throw Error('千牛账号已断开')
      const { messages } = await this.conversationHistory(uid)
      this.reviewed.set(uid, JSON.stringify(messages.map((row) => [row.from, row.content])))
      return {
        known: messages.length > 0,
        uid,
        page: this.page,
        messages: messages.map((row) => ({ from: row.from, content: row.content, media: [] })),
      }
    } catch {
      return { known: false, uid, page: '', messages: [], reason: '无法核对千牛当前会话' }
    }
  }
  async focusConversation(uid: string) {
    if (!this.active || !(await this.ensure()).ok) return fail('千牛账号未连接')
    await this.port.call('control.openChat', { ...this.body(uid), route: this.serviceId }, 12000)
    return ok()
  }
  async syncAiEnabled() {
    return ok()
  }
  async popMerchantSent() {
    return []
  }
  async sendImage() {
    return fail('千牛图片发送暂未接入')
  }
  async sendVideo() {
    return fail('千牛视频发送暂未接入')
  }

  async sendText(uid: string, text: string, review?: { isCurrent(): boolean }) {
    if (!review?.isCurrent() || !this.active) return fail('候选未获批准或已失效')
    const before = await this.conversationHistory(uid)
    if (
      !before.messages.length ||
      this.reviewed.get(uid) !==
        JSON.stringify(before.messages.map((row) => [row.from, row.content]))
    )
      return fail('千牛会话消息已变化，请重新生成')
    const ref = z
      .object({ ccode: z.string().min(1), username: z.string().optional() })
      .parse(await this.port.call('control.chatRef', this.body(uid), 3000))
    if (!review.isCurrent() || !this.active || !(await this.ensure()).ok)
      return fail('复核期间店铺或会话已变化')
    const latest = await this.conversationHistory(uid)
    // chatRef/account lookups can wait; buyer or manual replies arriving there must cancel this send.
    if (
      JSON.stringify(latest.messages.map((message) => [message.from, message.content])) !==
      JSON.stringify(before.messages.map((message) => [message.from, message.content]))
    )
      return fail('发送前千牛会话消息已变化，请重新生成')
    if (!review.isCurrent() || !this.active) return fail('发送前候选已失效')
    // No retry: once submitted, any missing or ambiguous receipt belongs to manual review.
    try {
      await this.port.call(
        'send.textToSend',
        {
          nick: this.serviceId,
          ccode: ref.ccode,
          buyer_nick: ref.username || '',
          text,
        },
        30000,
        () => this.active && review.isCurrent(),
      )
      const known = new Set(before.messages.map((message) => message.nativeId).filter(Boolean))
      for (let attempt = 0; attempt < 12; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 400))
        const after = await this.conversationHistory(uid)
        const receipt = after.messages.find(
          (message) =>
            message.from === 'seller' &&
            message.content === text &&
            message.nativeId &&
            !known.has(message.nativeId),
        )
        if (receipt) {
          this.record(uid, ref.username || '', [receipt])
          return { ok: true as const, msgId: receipt.msgId }
        }
      }
    } catch {
      /* An accepted request cannot be safely resent after a timeout. */
    }
    return {
      ok: false as const,
      reason: 'send_unconfirmed' as const,
      detail: '未取得千牛卖家消息回显，请人工核对',
    }
  }
}
