import type { WebContents } from 'electron'
import { z } from 'zod'

const receiptSchema = z.object({
  uid: z.string().min(1).max(200),
  msgId: z.string().regex(/^\d{1,40}$/),
  startedAt: z.number().int().positive(),
  ts: z.number().int().positive(),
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
    reviewHistory(uid: string): { known: boolean; uid: string; page: string }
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
  const editorSelector = 'textarea,[contenteditable="true"]'
  const buttonSelector = 'button,[role="button"],[class*="send"],[class*="btn"]'
  const normalized = (value: string) => value.replace(/\r\n?/g, '\n').normalize('NFC').trim()
  const editorText = (node: HTMLElement) =>
    normalized(node instanceof HTMLTextAreaElement ? node.value : node.innerText || '')
  function expire(now: number, uid: string) {
    for (let index = attempts.length - 1; index >= 0; index--)
      if (attempts[index].uid !== uid || now - attempts[index].startedAt > maxAge)
        attempts.splice(index, 1)
  }

  function onInput(event: Event) {
    if (!event.isTrusted) return
    for (let index = attempts.length - 1; index >= 0; index--) {
      const attempt = attempts[index]
      if (!attempt.submitted && event.target === attempt.editor) attempts.splice(index, 1)
    }
  }

  function onSend(event: MouseEvent | KeyboardEvent) {
    if (!event.isTrusted || event.defaultPrevented || !(event.target instanceof Element)) return
    const target = event.target
    if (event instanceof KeyboardEvent) {
      if (
        event.key !== 'Enter' ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.shiftKey ||
        event.altKey ||
        !target.closest(editorSelector)
      )
        return
    } else {
      const send = target.closest<HTMLElement>(buttonSelector)
      if (
        !send ||
        event.button !== 0 ||
        !send.getClientRects().length ||
        send.matches(':disabled,[aria-disabled="true"]') ||
        !/^(发送|send)(?:\s*[(（][^()（）]*[)）])?$/i.test(
          (send.innerText || send.textContent || '').trim(),
        )
      )
        return
    }
    const editors = Array.from(document.querySelectorAll<HTMLElement>(editorSelector)).filter(
      (node) =>
        node.getClientRects().length &&
        !node.closest('[class*="sidebar"],[class*="search"]') &&
        !node.matches(':disabled,[aria-disabled="true"]'),
    )
    if (editors.length !== 1) return
    const [editor] = editors
    if (event instanceof KeyboardEvent && !editor.contains(target)) return
    const text = editorText(editor)
    if (!text || text.length > 2000) return
    const uid = bridge.currentUid()
    if (!uid) return
    const history = bridge.reviewHistory(uid)
    if (!history.known || history.uid !== uid || !history.page) return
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
      page: history.page,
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
    const history = bridge.reviewHistory(uid)
    if (history.uid !== uid || attempts.some((row) => row.page !== history.page)) {
      attempts.length = 0
      return []
    }
    if (!history.known) return []
    const { events } = bridge.drainEvents({ sinceSeq: attempts[0].seq })
    const visibleSellerRows = new Map<string, string>()
    for (const row of Array.from(document.querySelectorAll<HTMLElement>(`[id^="${rowPrefix}"]`))) {
      const id = row.id.slice(rowPrefix.length)
      const body = row.querySelector<HTMLElement>('.cs-item .msg-content-box')
      if (/^\d{1,40}$/.test(id) && body && row.getClientRects().length)
        visibleSellerRows.set(id, normalized(body.innerText || body.textContent || ''))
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
          visibleSellerRows.get(event.msgId) === attempt.text &&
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
        ([id, body]) => !attempt.existingIds.has(id) && body === attempt.text,
      )
      if (
        attempt.submitted &&
        matches[index].length === 1 &&
        newRowsWithText.length === 1 &&
        matches.filter((rows) => rows.some((row) => row.msgId === message.msgId)).length === 1
      )
        receipts.push({ uid, msgId: message.msgId, startedAt: attempt.startedAt, ts: message.ts })
      attempts.splice(index, 1)
    }
    return receipts
  }

  document.addEventListener('click', onSend, true)
  document.addEventListener('keydown', onSend, true)
  document.addEventListener('input', onInput, true)
  page.__lingtuManualReplyObserver = {
    bridge,
    read,
    remove() {
      document.removeEventListener('click', onSend, true)
      document.removeEventListener('keydown', onSend, true)
      document.removeEventListener('input', onInput, true)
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
      if (verifying || !page || page.isDestroyed() || !isPddChatPage(page.getURL())) return result
      const receipts = z
        .array(receiptSchema)
        .max(8)
        .parse(await page.executeJavaScript(script))
        .filter(eligible)
      const uid = receipts[0]?.uid
      if (
        uid &&
        !verifying &&
        page === getPage() &&
        !page.isDestroyed() &&
        isPddChatPage(page.getURL()) &&
        receipts.every((receipt) => receipt.uid === uid)
      )
        void verify(page, receipts, uid)
    } catch {
      // Navigation or missing source evidence must not interrupt the message monitor.
    }
    return result
  })
}
