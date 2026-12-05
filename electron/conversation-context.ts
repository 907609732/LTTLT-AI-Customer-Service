import { messageSchema, type Conversation } from '../src/shared/contracts/backend'

interface ThreadInput {
  storeId: string
  uid: string
  rowMessages: unknown[]
  history: unknown[]
}

/** 归档是平台历史接口不可用时的上下文来源；必须同时匹配店铺和买家，不能只按用户 ID 查找。 */
type ConversationThreadMessage = Conversation['messages'][number] & { imageUrl?: string }

interface ConversationIdentityMessage {
  from: string
  type?: string
  content: string
  msgId?: string | number
  ts?: number
}

/** 老归档没有原生模板字段，只匹配已经确认的两条完整平台提示。 */
export function isPddPlatformNotice(
  message: Pick<ConversationIdentityMessage, 'from' | 'content'>,
) {
  if (message.from === 'system') return true
  const text = message.content.replace(/\s+/g, '')
  return (
    /^(?:\[商品\])?\[?当前用户来自商品详情页\]?$/.test(text) ||
    /^您接待过此消费者[，,]为避免插嘴[、，,]抢答[，,]机器人已暂停接待[，,](?:(?:&gt;|>){2})?点此【立即恢复接待】(?:(?:&lt;|<){2})?$/.test(
      text,
    )
  )
}

/** A buyer message already read from platform history may reach the local archive after generation starts. */
export function unobservedConversationMessages(
  archive: ConversationIdentityMessage[],
  captured: ConversationIdentityMessage[],
) {
  const content = (row: ConversationIdentityMessage) =>
    row.type === 'image' ? '[图片]' : row.content.replace(/\r\n?/g, '\n').normalize('NFC')
  const used = new Set<number>()
  const realId = (id?: string | number) => !!id && !/^(dom:|st:|ts:)/.test(String(id))
  return archive
    .filter((row) => {
      const index = captured.findIndex((known, i) => {
        if (
          used.has(i) ||
          known.from !== row.from ||
          (known.type || 'text') !== (row.type || 'text') ||
          content(known) !== content(row)
        )
          return false
        if (realId(known.msgId) && realId(row.msgId))
          return String(known.msgId) === String(row.msgId)
        return Math.abs((known.ts ?? 0) - (row.ts ?? 0)) < 8000
      })
      if (index < 0) return true
      used.add(index)
      return false
    })
    .map((row) => [row.from, row.type || 'text', content(row)])
}

export function createConversationThread(
  read: () => Conversation[],
  isPddStore: (storeId: string) => boolean = () => false,
) {
  return ({ storeId, uid, rowMessages, history }: ThreadInput): ConversationThreadMessage[] => {
    const archived = read().find((c) => c.storeId === storeId && c.uid === String(uid))
    const isPdd = isPddStore(storeId)
    const output: ConversationThreadMessage[] = []
    for (const raw of [...(archived?.messages ?? []), ...history, ...rowMessages]) {
      const parsed = messageSchema.safeParse(raw)
      if (!parsed.success || !['buyer', 'seller'].includes(parsed.data.from)) continue
      if (isPdd && isPddPlatformNotice(parsed.data)) continue
      const rawImageUrl =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? Reflect.get(raw, 'imageUrl')
          : undefined
      const message: ConversationThreadMessage = {
        ...parsed.data,
        type: parsed.data.type || 'text',
        ...(parsed.data.type === 'image' &&
        parsed.data.from === 'buyer' &&
        typeof rawImageUrl === 'string'
          ? { imageUrl: rawImageUrl }
          : {}),
      }
      const realId = (id?: string) => !!id && !/^(dom:|st:|ts:)/.test(id)
      const previous = output.find((m) => {
        if (m.from !== message.from) return false
        if (realId(m.msgId) && realId(message.msgId)) return m.msgId === message.msgId
        // DOM 与接口的临时 ID 不同；只能在短时间内合并同角色、同正文、同媒体类型的重复采集。
        return (
          m.content === message.content &&
          (m.type || 'text') === (message.type || 'text') &&
          Math.abs(m.ts - message.ts) < 8000
        )
      })
      if (previous) {
        if (!realId(previous.msgId) && realId(message.msgId)) previous.msgId = message.msgId
        if (previous.type === 'image' && !previous.imageUrl && message.imageUrl)
          previous.imageUrl = message.imageUrl
      } else output.push({ ...message })
    }
    // 不在这里截成最近 20 条；全部已保留原文交给统一的 16K/8K 压缩器计量。
    return output.sort((a, b) => a.ts - b.ts)
  }
}
