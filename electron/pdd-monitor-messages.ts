/** Serialized into the store page. Only explicitly identified seller robot rows are projected. */
export function readPddMonitorMessages(uid: string) {
  if (location.origin !== 'https://mms.pinduoduo.com') return []
  type Row = Record<string, unknown>
  const obj = (value: unknown): Row => (value && typeof value === 'object' ? (value as Row) : {})
  const root = document.querySelector('#app') as
    | (Element & { __vue__?: { $store?: { state: Row } } })
    | null
  const state = root?.__vue__?.$store?.state
  if (!state) return []
  const result = new Map<string, { msgId: string; content: string; ts: number }>()
  for (const list of [
    state.todayChatList,
    state.chatList,
    state.searchChatList,
    [state.currentUserInfo],
  ]) {
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      const conv = obj(entry)
      if (String(obj(conv.userInfo).uid ?? '').replace(/-\d+-reply$|-0-all$/, '') !== uid) continue
      const messages = Array.isArray(conv.messageList) ? conv.messageList.slice(-100) : []
      for (const raw of [...messages, conv.lastMessage]) {
        const m = obj(raw)
        if (!/^(mall_cs|mall|merchant|seller|cs|kefu)$/.test(String(obj(m.from ?? m.sender).role)))
          continue
        if (
          !(
            m.is_aut === true ||
            m.is_aut === 1 ||
            m.is_aut === '1' ||
            m.show_auto === true ||
            /^mall_robot_/i.test(String(m.template_name ?? '')) ||
            obj(m.biz_context).robot_msg_id
          )
        )
          continue
        const msgId = String(m.msg_id ?? m.msgId ?? m.message_id ?? '')
        const time = Number(m.ts ?? m.time ?? m.timestamp)
        const content =
          typeof m.content === 'string'
            ? m.content.slice(0, 10000)
            : String(obj(m.info).title ?? '').slice(0, 10000)
        if (msgId && msgId.length <= 200 && content && Number.isFinite(time) && time > 0)
          result.set(msgId, { msgId, content, ts: time < 1e12 ? time * 1000 : time })
      }
    }
  }
  return [...result.values()].sort((a, b) => a.ts - b.ts).slice(-100)
}
