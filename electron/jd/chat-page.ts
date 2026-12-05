export const jdChatUrl = 'https://dongdong.jd.com/'

export function isJdChatUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.href === jdChatUrl
  } catch {
    return false
  }
}

export interface JdChatMessage {
  msgId: string
  from: 'buyer' | 'seller' | 'system'
  type: 'text' | 'unsupported'
  content: string
}

export interface JdChatView {
  documentId: number
  operator: string
  thread: { uid: string; username: string; messages: JdChatMessage[] } | null
}

export interface JdChatSubmission {
  documentId: number
  operator: string
  uid: string
  lastId: string
  text: string
}

export type JdChatPageResult =
  | { ok: true; view: JdChatView }
  | { ok: true; clicked: true }
  | { ok: false; reason: 'hook_not_ready' | 'input_not_found' | 'input_busy' }

/** The jd-cs read/write/commit operations use this single document guard inside Electron. */
export function jdChatPage(url: string, submission?: JdChatSubmission): JdChatPageResult {
  const fail = (reason: 'hook_not_ready' | 'input_not_found' | 'input_busy') =>
    ({ ok: false, reason }) as const
  if (location.href !== url || window !== window.top) return fail('hook_not_ready')

  const single = (root: ParentNode, selector: string) => {
    const nodes = root.querySelectorAll<HTMLElement>(selector)
    return nodes.length === 1 ? nodes[0] : undefined
  }
  const plain = (element?: Element) => element?.textContent?.trim() ?? ''
  const account = () => plain(single(document, '#t-ulist_search .ulist-user'))
  const documentId = performance.timeOrigin
  const operator = account()
  const list = single(document, '#t-alluser-wrap')
  if (!operator || !list) return fail('hook_not_ready')

  const identify = () => {
    if (!single(list, '.c_tabs-tab_check[title="正在咨询"]')) return null
    const item = single(
      list,
      '.c_tabs-content > .c_tabs-tabpane:not(.c_tabs-tab_inactive) .alluser-item.alluser-item_check.alluser-current',
    )
    if (!item || !/^u_jd_[\w.-]+$/.test(item.id)) return null
    // The same list also contains internal chats and offline messages. Only act in the verified buyer group.
    let group = item.closest('.c_stream-item-w')?.previousElementSibling
    while (group?.classList.contains('c_stream-item-w')) group = group.previousElementSibling
    if (!group?.classList.contains('c_cas-head') || !/^正在咨询[（(]/.test(plain(group)))
      return null
    const chat = single(document, '.chat-wrap')
    const username = plain(single(item, '.alluser-item-name'))
    if (
      !chat ||
      !username ||
      plain(single(chat, '.chat-head-name > span:first-child')) !== username
    )
      return null
    const scroll = single(chat, '#t-chat-scroll')
    if (!scroll) return null
    return { uid: item.id, username, chat, scroll }
  }
  const messages = (scroll: Element): JdChatMessage[] =>
    Array.from(scroll.querySelectorAll('.message_left, .message_right'))
      .slice(-100)
      .map((row) => {
        const left = row.classList.contains('message_left')
        const right = row.classList.contains('message_right')
        const content = plain(single(row, 'pre.message__text .message__content'))
        return {
          msgId: row.id,
          from: left === right ? 'system' : left ? 'buyer' : 'seller',
          type: content ? 'text' : 'unsupported',
          content,
        }
      })
  const active = identify()
  if (!submission) {
    const thread = active
      ? { uid: active.uid, username: active.username, messages: messages(active.scroll) }
      : null
    return { ok: true, view: { documentId, operator, thread } }
  }
  const matches = (current: ReturnType<typeof identify>) =>
    current &&
    current.uid === submission.uid &&
    documentId === submission.documentId &&
    account() === submission.operator &&
    messages(current.scroll).at(-1)?.msgId === submission.lastId
  if (!active || !submission.lastId || !matches(active)) return fail('input_not_found')
  const editorSelector = '.chat-foot .EditorContent[contenteditable="true"]'
  const sendSelector = '.chat-foot .SendButtonGroup .send-button'
  const editor = single(active.chat, editorSelector)
  const button = single(active.chat, sendSelector)
  const canClick = () =>
    button && plain(button) === '发送' && !button.matches(':disabled, [aria-disabled="true"]')
  if (!editor || !canClick()) return fail('input_not_found')
  const editorText = () => (editor.innerText ?? editor.textContent ?? '').trim()
  if (editorText() || editor.querySelector('img,video,[contenteditable="false"]'))
    return fail('input_busy')

  editor.focus()
  if (!matches(identify()) || document.activeElement !== editor || editorText())
    return fail('input_busy')
  if (!document.execCommand('insertText', false, submission.text)) return fail('input_not_found')
  // Focus / input handlers can rerender or switch the active conversation synchronously.
  const after = identify()
  if (
    !after ||
    !matches(after) ||
    single(after.chat, editorSelector) !== editor ||
    single(after.chat, sendSelector) !== button ||
    editorText() !== submission.text ||
    !canClick()
  )
    return fail('input_busy')
  button!.click()
  return { ok: true, clicked: true }
}
