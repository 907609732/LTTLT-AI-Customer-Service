import type { Conversation, QualityRecord } from '@/shared/contracts/backend'
const upset =
  /投诉|差评|骗子|骗人|垃圾|举报|生气|太差|恶心|坑人|什么玩意|12315|工商|不满意|气死|退钱|曝光|无语/
export function priorityReasons(
  messages: Conversation['messages'],
  signals: QualityRecord['riskSignals'],
) {
  const reasons = new Set<string>()
  if (!messages.length) return []
  const start = messages[0].ts - 60000,
    end = messages[messages.length - 1].ts + 3600000
  for (const s of signals || [])
    if (s.ts >= start && s.ts <= end)
      reasons.add({ transfer: '转人工', missed: '漏接', holding: '系统垫话' }[s.kind])
  for (const m of messages) {
    if (m.from === 'buyer' && upset.test(m.content)) reasons.add('买家不满')
    if (
      m.from === 'seller' &&
      m.replySource === 'ai' &&
      /\[\[转人工(?::[^\]]*)?\]\]/.test(m.content)
    )
      reasons.add('AI 请求转人工')
    if (m.from === 'seller' && m.type === 'holding') reasons.add('系统垫话')
  }
  return [...reasons]
}
