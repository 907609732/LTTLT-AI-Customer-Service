import type { WebContents } from 'electron'
import { z } from 'zod'

const receiptSchema = z.object({
  uid: z.string().min(1).max(200),
  msgId: z.string().regex(/^\d{1,40}$/),
  startedAt: z.number().int().positive(),
  ts: z.number().int().positive(),
  statusConfirmed: z.boolean(),
})

export type PddManualReplyReceipt = z.infer<typeof receiptSchema>

/** Runs in the existing merchant page. No IPC bridge or send capability is exposed. */
export function readPddManualReplyReceipts(): PddManualReplyReceipt[] {
  type PageEvent = {
    seq: number
    uid: string
    from: string
    type: string
    content: string
    msgId: string
    ts: number
  }
  type Bridge = {
    currentUid(): string
    reviewHistory(uid: string): { known: boolean; uid: string; page: string; reason?: string }
    drainEvents(input: { sinceSeq: number }): { seq: number; events: PageEvent[] }
  }
  type Attempt = {
    uid: string
    page: string
    editor: HTMLElement
    text: string
    startedAt: number
    seq: number
    existingIds: Set<string>
    submitted: boolean
    lookedUp?: string
  }
  const page = window as Window & {
    __pddWeb?: Bridge
    __lingtuManualReplyObserver?: {
      bridge: Bridge
      read(): PddManualReplyReceipt[]
      remove(): void
    }
  }
  const candidateBridge = page.__pddWeb
  const current = page.__lingtuManualReplyObserver
  if (current && current.bridge === candidateBridge) return current.read()
  current?.remove()
  if (
    !candidateBridge?.currentUid ||
    !candidateBridge.reviewHistory ||
    !candidateBridge.drainEvents
  )
    return []
  const bridge = candidateBridge

  const attempts: Attempt[] = []
  const maxAge = 8000
  const rowPrefix = 'middlePanel_list_'
  const editorSelector = 'textarea,[contenteditable="true"],[contenteditable="plaintext-only"]'
  const buttonSelector = 'button,[role="button"],[class*="send"],[class*="btn"]'
  const bodySelector = '.msg-content-box,.msg-content .text,.msg-content .content'
  const normalized = (value: string) => value.replace(/\r\n?/g, '\n').normalize('NFC').trim()
  const editorText = (node: HTMLElement) =>
    normalized(
      node instanceof HTMLTextAreaElement ? node.value : node.innerText || node.textContent || '',
    )
  const visible = (node: HTMLElement) =>
    node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility === 'visible' &&
    !node.closest('[hidden],[aria-hidden="true"]')
  const isEditor = (node: Element | null): node is HTMLElement =>
    node instanceof HTMLElement &&
    visible(node) &&
    !node.closest('[class*="sidebar"],[class*="search"]') &&
    !node.matches(':disabled,[aria-disabled="true"]')
  let lastEditor: HTMLElement | undefined

  function conversationPage(uid: string) {
    const history = bridge.reviewHistory(uid)
    if (history.uid !== uid || !history.page) return ''
    if (
      history.known ||
      history.reason === 'role_unconfirmed' ||
      history.reason === 'messages_not_loaded'
    )
      return history.page
    if (history.reason !== 'conversation_identity_unconfirmed') return ''
    // The full-history check also rejects unindexed notices. Confirm the active conversation
    // independently and later require the specific new seller row and its own send confirmation.
    const app = document.querySelector('#app') as
      | (Element & {
          __vue__?: {
            $store?: {
              state?: {
                selectingChatUid?: string | number
                currentUserInfo?: { userInfo?: { uid?: string | number } }
              }
            }
          }
        })
      | null
    const state = app?.__vue__?.$store?.state
    const cleanUid = (value: unknown) =>
      String(value ?? '')
        .trim()
        .replace(/-\d+-reply$|-0-all$/g, '')
    const selected = document.querySelector(
      '.chat-item-box[data-random]:is(.active,.selected,[class*="active"])',
    )
    const activeUid = selected?.getAttribute('data-random')?.split('-')[0]
    return cleanUid(state?.selectingChatUid) === uid &&
      cleanUid(state?.currentUserInfo?.userInfo?.uid) === uid &&
      (!activeUid || activeUid === uid)
      ? history.page
      : ''
  }
  function expire(now: number, uid: string) {
    for (let index = attempts.length - 1; index >= 0; index--)
      if (attempts[index].uid !== uid || now - attempts[index].startedAt > maxAge)
        attempts.splice(index, 1)
  }

  function onInput(event: Event) {
    if (!event.isTrusted) return
    const editor = event.target instanceof Element ? event.target.closest(editorSelector) : null
    if (!isEditor(editor)) return
    lastEditor = editor
    for (let index = attempts.length - 1; index >= 0; index--) {
      const attempt = attempts[index]
      if (!attempt.submitted && editor === attempt.editor) attempts.splice(index, 1)
    }
  }

  function onFocus(event: FocusEvent) {
    const editor = event.target instanceof Element ? event.target.closest(editorSelector) : null
    if (isEditor(editor)) lastEditor = editor
  }

  function onPointerDown(event: PointerEvent) {
    if (!event.isTrusted) return
    const editor = document.activeElement?.closest(editorSelector) ?? null
    if (isEditor(editor)) lastEditor = editor
  }

  function onSend(event: MouseEvent | KeyboardEvent) {
    if (!event.isTrusted || event.defaultPrevented || !(event.target instanceof Element)) return
    const target = event.target
    let editor: HTMLElement
    if (event instanceof KeyboardEvent) {
      if (
        event.key !== 'Enter' ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.shiftKey ||
        event.altKey
      )
        return
      const focused = target.closest(editorSelector)
      if (!isEditor(focused)) return
      editor = focused
    } else {
      if (event.button !== 0) return
      let send = target.closest<HTMLElement>(buttonSelector)
      while (
        send &&
        !/^(发送|send)(?:\s*[(（][^()（）]*[)）])?$/i.test(
          (send.innerText || send.textContent || '').trim(),
        )
      )
        send = send.parentElement?.closest<HTMLElement>(buttonSelector) ?? null
      if (!send || !visible(send) || send.matches(':disabled,[aria-disabled="true"]')) return
      const editors = Array.from(document.querySelectorAll(editorSelector)).filter(
        (node): node is HTMLElement => isEditor(node) && Boolean(editorText(node)),
      )
      const focused = document.activeElement?.closest(editorSelector) ?? null
      if (isEditor(focused) && editors.includes(focused)) editor = focused
      else if (lastEditor && editors.includes(lastEditor)) editor = lastEditor
      else if (editors.length === 1) editor = editors[0]
      else return
    }
    const text = editorText(editor)
    if (!text || text.length > 2000) return
    const uid = bridge.currentUid()
    if (!uid) return
    const conversation = conversationPage(uid)
    if (!conversation) return
    const seq = bridge.drainEvents({ sinceSeq: Number.MAX_SAFE_INTEGER }).seq
    if (!Number.isSafeInteger(seq) || seq < 0) return
    const startedAt = Date.now()
    expire(startedAt, uid)
    if (attempts.some((prior) => prior.text === text && startedAt - prior.startedAt < 150)) return
    if (attempts.length >= 8) attempts.shift()
    const existingIds = new Set(
      Array.from(document.querySelectorAll(`[id^="${rowPrefix}"]`), (row) =>
        row.id.slice(rowPrefix.length),
      ),
    )
    const attempt = {
      uid,
      page: conversation,
      editor,
      text,
      startedAt,
      seq,
      existingIds,
      submitted: false,
    }
    attempts.push(attempt)
    // If the composer was left intact the shortcut/click may have been blocked by the platform.
    setTimeout(() => {
      attempt.submitted = editor.isConnected && !editorText(editor)
    }, 0)
  }

  function read(): PddManualReplyReceipt[] {
    if (!attempts.length) return []
    const now = Date.now()
    const uid = bridge.currentUid()
    expire(now, uid)
    if (!attempts.length) return []
    const conversation = conversationPage(uid)
    if (!conversation) return []
    if (attempts.some((row) => row.page !== conversation)) {
      attempts.length = 0
      return []
    }
    const { events } = bridge.drainEvents({ sinceSeq: attempts[0].seq })
    const visibleSellerRows = new Map<string, { text: string; statusConfirmed: boolean }>()
    for (const row of Array.from(document.querySelectorAll<HTMLElement>(`[id^="${rowPrefix}"]`))) {
      const id = row.id.slice(rowPrefix.length)
      const seller = row.querySelector<HTMLElement>('.cs-item')
      const body = seller?.querySelector<HTMLElement>(bodySelector)
      if (!/^\d{1,40}$/.test(id) || !seller || !body || !visible(row)) continue
      // The platform's read receipt is outside the message body and appears on accepted sends.
      const statusConfirmed = Array.from(row.querySelectorAll<HTMLElement>('span,div,p')).some(
        (node) =>
          !node.childElementCount &&
          !node.closest(bodySelector) &&
          /^(已读|未读)$/.test((node.textContent || '').trim()) &&
          visible(node),
      )
      visibleSellerRows.set(id, {
        text: normalized(body.innerText || body.textContent || ''),
        statusConfirmed,
      })
    }
    const matches = attempts.map((attempt) => {
      if (attempt.editor.isConnected && !editorText(attempt.editor)) attempt.submitted = true
      const unique = new Map<string, PageEvent>()
      for (const event of events) {
        if (
          event.seq > attempt.seq &&
          event.uid === uid &&
          event.from === 'seller' &&
          event.type === 'text' &&
          /^\d{1,40}$/.test(event.msgId) &&
          event.ts >= attempt.startedAt - 1000 &&
          event.ts <= now + 1000 &&
          !attempt.existingIds.has(event.msgId) &&
          visibleSellerRows.get(event.msgId)?.text === attempt.text &&
          normalized(event.content) === attempt.text
        )
          unique.set(event.msgId, event)
      }
      return [...unique.values()]
    })
    const receipts: PddManualReplyReceipt[] = []
    for (let index = attempts.length - 1; index >= 0; index--) {
      const attempt = attempts[index]
      const [message] = matches[index]
      if (!message || now - attempt.startedAt < 1000) continue
      const newRowsWithText = [...visibleSellerRows].filter(
        ([id, row]) => !attempt.existingIds.has(id) && row.text === attempt.text,
      )
      if (
        attempt.submitted &&
        matches[index].length === 1 &&
        newRowsWithText.length === 1 &&
        matches.filter((rows) => rows.some((row) => row.msgId === message.msgId)).length === 1
      ) {
        const statusConfirmed = visibleSellerRows.get(message.msgId)?.statusConfirmed === true
        if (statusConfirmed || !attempt.lookedUp) {
          receipts.push({
            uid,
            msgId: message.msgId,
            startedAt: attempt.startedAt,
            ts: message.ts,
            statusConfirmed,
          })
          attempt.lookedUp = message.msgId
        }
        if (statusConfirmed) attempts.splice(index, 1)
      } else if (matches[index].length > 1 || newRowsWithText.length > 1) {
        attempts.splice(index, 1)
      }
    }
    return receipts
  }

  document.addEventListener('click', onSend, true)
  document.addEventListener('keydown', onSend, true)
  document.addEventListener('input', onInput, true)
  document.addEventListener('focusin', onFocus, true)
  document.addEventListener('pointerdown', onPointerDown, true)
  page.__lingtuManualReplyObserver = {
    bridge,
    read,
    remove() {
      document.removeEventListener('click', onSend, true)
      document.removeEventListener('keydown', onSend, true)
      document.removeEventListener('input', onInput, true)
      document.removeEventListener('focusin', onFocus, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    },
  }
  return []
}

function isPddChatPage(url: string) {
  const parsed = URL.parse(url)
  return (
    parsed?.origin === 'https://mms.pinduoduo.com' &&
    parsed.pathname === '/chat-merchant/index.html'
  )
}

export function observePddManualReplies(
  adapter: object,
  getPage: () => WebContents | null | undefined,
  eligible: (receipt: PddManualReplyReceipt) => boolean,
  confirmed: (receipt: PddManualReplyReceipt) => void,
) {
  const drain: unknown = Reflect.get(adapter, 'drainEvents')
  const history: unknown = Reflect.get(adapter, 'conversationHistory')
  if (typeof drain !== 'function' || typeof history !== 'function') return
  const script = `(${readPddManualReplyReceipts.toString()})()`
  const historySchema = z.object({
    ok: z.literal(true),
    messages: z.array(z.object({ msgId: z.string(), from: z.string() })),
  })
  let verifying = false
  const verify = async (page: WebContents, receipts: PddManualReplyReceipt[], uid: string) => {
    verifying = true
    try {
      // Local bubbles can appear before delivery. Only platform history can confirm their IDs.
      const result = historySchema.safeParse(
        await Reflect.apply(history, adapter, [uid, { limit: 20 }]),
      )
      if (
        !result.success ||
        page !== getPage() ||
        page.isDestroyed() ||
        !isPddChatPage(page.getURL())
      )
        return
      const sellerIds = new Set(
        result.data.messages
          .filter((message) => message.from === 'seller')
          .map(({ msgId }) => msgId),
      )
      for (const receipt of receipts)
        if (sellerIds.has(receipt.msgId) && eligible(receipt)) confirmed(receipt)
    } catch {
      // Unavailable platform history leaves the source unconfirmed.
    } finally {
      verifying = false
    }
  }
  Reflect.set(adapter, 'drainEvents', async (...args: unknown[]) => {
    const result: unknown = await Reflect.apply(drain, adapter, args)
    try {
      const page = getPage()
      if (!page || page.isDestroyed() || !isPddChatPage(page.getURL())) return result
      const receipts = z
        .array(receiptSchema)
        .max(8)
        .parse(await page.executeJavaScript(script))
        .filter(eligible)
      if (page !== getPage() || page.isDestroyed() || !isPddChatPage(page.getURL())) return result
      for (const receipt of receipts) if (receipt.statusConfirmed) confirmed(receipt)
      const pending = receipts.filter((receipt) => !receipt.statusConfirmed)
      const uid = pending[0]?.uid
      if (uid && !verifying && pending.every((receipt) => receipt.uid === uid))
        void verify(page, pending, uid)
    } catch {
      // Navigation or missing source evidence must not interrupt the message monitor.
    }
    return result
  })
}
