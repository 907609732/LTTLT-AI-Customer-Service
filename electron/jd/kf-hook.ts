import type {
  JdKfEvent,
  JdKfFrameInfo,
  JdKfMerchantSent,
  JdKfMessage,
  JdKfOutboxEntry,
  JdKfPageApi,
  JdKfPageWindow,
  JdKfSendResult,
  JdKfShell,
  JdKfStatus,
  JdKfThread,
} from './kf-protocol'

/**
 * 注入源码。必须在页面建连之前执行：京东客服页自己 new 出来的 WebSocket 一旦建立，
 * 页面里就再也拿不到那个实例，晚注入只能等它重连。
 */
export function jdKfHookSource(): string {
  // 常量在函数体内重复一次是有意的：整段函数会被 toString() 后单独注入页面，不能引用模块作用域。
  return `(${installJdKfHook.toString()})(window)`
}

interface JdKfSocketLike {
  send(data: string): void
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void
  readyState: number
}

interface JdKfSocketCtor {
  new (url: string, protocols?: string | string[]): JdKfSocketLike
  prototype: unknown
}

interface JdKfThreadState {
  uid: string
  key: string
  username: string
  venderId: string
  messages: JdKfMessage[]
  /** 帧里出现过的会话标识（仅用于失败诊断，最多留 3 条）。 */
  sessions: string[]
}

interface JdKfSocketRecord {
  socket: JdKfSocketLike
  url: string
  open: boolean
}

interface JdKfEnvelopeHit {
  envelope: Record<string, unknown>
  wrapped: boolean
  rootKeys: string[]
  rootObj: Record<string, unknown> | null
}

interface JdKfEnvelopeInfo {
  buyer: string
  seller: string
  sender: string
  senderApp: string
  msgId: string
  content: string
  type: 'text' | 'unsupported'
  ts: number
  venderIds: string[]
  sessionIds: string[]
}

/**
 * 在页面主世界安装钩子。返回的 API 同时挂在 `window.__jdKf` 上，宿主通过 executeJavaScript 调用。
 *
 * 只做三件事：接管咚咚的 WebSocket（抓帧、识别会话与店号）、按源码信封发文本、
 * 用消息里的 id/pin 去重并维护待回复会话。不读 Cookie、不填 DOM、不点发送按钮。
 */
export function installJdKfHook(win: JdKfPageWindow): JdKfPageApi | undefined {
  const holder = win as unknown as Record<string, unknown>
  const installed = holder.__jdKf
  if (installed && typeof installed === 'object' && Reflect.get(installed, 'version') === 1)
    return installed as JdKfPageApi

  const VERSION = 1
  const CHAT_HOST = 'dongdong.jd.com'
  const MAX_FRAMES = 200
  const MAX_EVENTS = 2000
  const MAX_THREAD_MESSAGES = 200
  const MAX_SEEN = 5000
  const OUTBOX_LIMIT = 100
  const ADAPTER_SEND_WINDOW_MS = 30_000
  const DEDUPE_WINDOW_MS = 15_000
  const CONFIRM_WINDOW_MS = 120_000
  const DUPLICATE_SEND_WINDOW_MS = 15_000

  const threads = new Map<string, JdKfThreadState>()
  const venderByBuyer = new Map<string, Set<string>>()
  const seen = new Set<string>()
  const seenOrder: string[] = []
  const acked = new Set<string>()
  const ackOrder: string[] = []
  const frames: JdKfFrameInfo[] = []
  const events: JdKfEvent[] = []
  const outbox: JdKfOutboxEntry[] = []
  const uiSends: { key: string; text: string; at: number; entry: JdKfOutboxEntry }[] = []
  const merchantSent: JdKfMerchantSent[] = []
  const sockets: JdKfSocketRecord[] = []
  const shell: { send: JdKfShell | null; recv: JdKfShell | null } = { send: null, recv: null }
  const shapes = new Set<string>()
  let seq = 0
  let frameIndex = 0

  const textOf = (value: unknown): string =>
    typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''

  const objectOf = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null

  const numericText = (value: unknown): string => {
    const text = textOf(value).trim()
    return /^\d+$/.test(text) ? text : ''
  }

  const nameMap = (): Map<string, string> => {
    const names = new Map<string, string>()
    try {
      const nodes = win.document.querySelectorAll('#t-alluser-wrap .alluser-item')
      for (let index = 0; index < nodes.length && index < 500; index += 1) {
        const node = nodes[index] as HTMLElement | undefined
        if (!node || typeof node.id !== 'string') continue
        if (!node.id.startsWith('u_jd_')) continue
        const nameNode = node.querySelector('.alluser-item-name')
        const name = typeof nameNode?.textContent === 'string' ? nameNode.textContent.trim() : ''
        if (name) names.set(node.id.slice('u_jd_'.length).toLowerCase(), name)
      }
    } catch {
      /* 列表尚未渲染时没有昵称，不影响协议本身。 */
    }
    return names
  }

  const accountName = (): string => {
    try {
      const node = win.document.querySelector('#t-ulist_search .ulist-user')
      return typeof node?.textContent === 'string' ? node.textContent.trim() : ''
    } catch {
      return ''
    }
  }

  const chatListPresent = (): boolean => {
    try {
      return Boolean(win.document.querySelector('#t-alluser-wrap'))
    } catch {
      return false
    }
  }

  const waiter = (): { pin: string; source: string } => {
    try {
      const stored = win.sessionStorage ? win.sessionStorage.getItem('waiter') : null
      if (stored && stored.trim()) return { pin: stored.trim(), source: 'sessionStorage' }
    } catch {
      /* 分区存储被禁用时退回 window.session。 */
    }
    const pageSession = objectOf(win.session)
    const pin = pageSession ? textOf(pageSession.pin).trim() : ''
    return { pin, source: pin ? 'session' : '' }
  }

  const reduxRows = (): Record<string, unknown>[] => {
    const rows: Record<string, unknown>[] = []
    const candidate = holder.store
    if (!candidate || typeof candidate !== 'object') return rows
    const getState = Reflect.get(candidate, 'getState')
    if (typeof getState !== 'function') return rows
    let state: unknown
    try {
      state = Reflect.apply(getState, candidate, [])
    } catch {
      return rows
    }
    const stateObject = objectOf(state)
    if (!stateObject) return rows
    const sessionValue = stateObject.session
    const session = objectOf(sessionValue)
    const lists: unknown[] = [session?.allList, session?.sessionList, session?.exclusiveList]
    if (Array.isArray(sessionValue)) lists.push(sessionValue)
    for (const list of lists) {
      if (!Array.isArray(list)) continue
      for (const row of list.slice(0, 1000)) {
        const record = objectOf(row)
        if (record) rows.push(record)
      }
    }
    return rows
  }

  const noteVender = (buyerKey: string, ids: string[]) => {
    if (!buyerKey || !ids.length) return
    let set = venderByBuyer.get(buyerKey)
    if (!set) {
      set = new Set<string>()
      venderByBuyer.set(buyerKey, set)
    }
    for (const id of ids) set.add(id)
  }

  /**
   * 会话列表项 id 形如 `u_jd_<buyer>imcustomer<店号>`；整个列表只出现一个店号时
   * 它就是本店店号（页面本身只登录这一家店）。多个不同店号时不猜。
   */
  const domVenderId = (): string => {
    try {
      const nodes = win.document.querySelectorAll('#t-alluser-wrap .alluser-item')
      const found = new Set<string>()
      for (let index = 0; index < nodes.length && index < 500; index += 1) {
        const id = (nodes[index] as HTMLElement | undefined)?.id || ''
        const match = /imcustomer(\d+)\s*$/i.exec(id)
        if (match && match[1]) found.add(match[1])
      }
      return found.size === 1 ? ([...found][0] as string) : ''
    } catch {
      return ''
    }
  }

  const venderIdOf = (uid: string): string => {
    const key = uid.toLowerCase()
    const found = new Set<string>()
    const add = (value: unknown) => {
      const candidate = numericText(value)
      if (candidate) found.add(candidate)
    }
    const thread = threads.get(key)
    if (thread) add(thread.venderId)
    const known = venderByBuyer.get(key)
    if (known) for (const candidate of known) add(candidate)
    for (const row of reduxRows()) {
      const uidObject = objectOf(row.uid)
      const pin = textOf(row.pin) || textOf(uidObject?.pin) || textOf(row.buyerPin)
      if (!pin || pin.toLowerCase() !== key) continue
      add(row.venderId)
      add(row.vender_id)
      add(uidObject?.venderId)
    }
    // 同一买家可能挂多家店：命中多个不同店号时不猜，返回空让宿主拒绝发送。
    if (found.size === 1) return [...found][0] as string
    // 帧里还没有店号时，会话列表项 id 是页面自己的店号（仅当全列表只有一个店号）。
    return domVenderId()
  }

  const hostOf = (url: string): string => {
    try {
      return new URL(url).hostname.toLowerCase()
    } catch {
      return ''
    }
  }

  const isKfSocket = (url: string): boolean => {
    const host = hostOf(url)
    return (
      host === CHAT_HOST || /^ws[0-9]*-dd\.jd\.com$/.test(host) || /(^|\.)dd\.jd\.com$/.test(host)
    )
  }

  const isEnvelope = (node: Record<string, unknown>): boolean =>
    textOf(node.type) === 'chat_message' &&
    objectOf(node.body) !== null &&
    (objectOf(node.from) !== null || objectOf(node.to) !== null)

  const findEnvelope = (root: unknown): JdKfEnvelopeHit | null => {
    const rootObj = objectOf(root)
    const rootKeys = rootObj ? Object.keys(rootObj) : []
    const queue: { node: unknown; depth: number }[] = [{ node: root, depth: 0 }]
    let guard = 0
    while (queue.length && guard < 200) {
      guard += 1
      const item = queue.shift()
      if (!item || item.depth > 4) continue
      if (Array.isArray(item.node)) {
        for (const child of item.node.slice(0, 20))
          queue.push({ node: child, depth: item.depth + 1 })
        continue
      }
      const record = objectOf(item.node)
      if (!record) continue
      if (isEnvelope(record))
        return { envelope: record, wrapped: item.depth > 0, rootKeys, rootObj }
      for (const key of Object.keys(record).slice(0, 30))
        queue.push({ node: record[key], depth: item.depth + 1 })
    }
    return null
  }

  const collectVenderIds = (
    node: Record<string, unknown> | null,
    out: string[],
    buyer: string,
    depth = 0,
    seen = new Set<unknown>(),
  ) => {
    if (!node || depth > 3) return
    if (seen.has(node)) return
    seen.add(node)
    // 逆向文档：店号取会话自己的 `body.bu` 或会话标识末段，不用工作台全局 session.venderId。
    // 真实网页帧：店号在 `body.param.cusVenderId`，也可能在 bu/会话标识里。
    for (const key of ['bu', 'venderId', 'vendorId', 'vender_id', 'cusVenderId']) {
      const value = numericText(node[key])
      if (value && !out.includes(value)) out.push(value)
    }
    // 真实网页帧用 `body.sid` 承载会话标识（不是 sessionId）：`pin:im.customer:店号` 或 `pin#店号`。
    for (const key of ['sessionId', 'sid']) {
      const session = textOf(node[key])
      if (!session) continue
      const im = /:im\.customer:(\d+)\s*$/.exec(session)
      if (im && im[1] && !out.includes(im[1])) out.push(im[1])
      const aggregate = /^([^#]+)#(\d+)\s*$/.exec(session)
      // `pin#店号` 只在 pin 确实是本会话买家时采用，避免把别人的会话号当店号。
      if (
        aggregate &&
        aggregate[1] &&
        aggregate[2] &&
        buyer &&
        aggregate[1].toLowerCase() === buyer.toLowerCase() &&
        !out.includes(aggregate[2])
      )
        out.push(aggregate[2])
    }
    // 店号还可能藏在 param/requestData 等字段里（对象或 JSON 字符串）；只认字段名，不扫聊天正文。
    for (const key of Object.keys(node).slice(0, 40)) {
      if (key === 'content') continue
      const value = node[key]
      if (typeof value === 'string') {
        const raw = value.trim()
        if (raw.length > 1 && raw.length < 4000 && raw.startsWith('{')) {
          try {
            const parsed = objectOf(JSON.parse(raw))
            if (parsed) collectVenderIds(parsed, out, buyer, depth + 1, seen)
          } catch {
            /* 不是 JSON 的参数原样忽略。 */
          }
        }
        continue
      }
      if (Array.isArray(value)) {
        for (const item of value.slice(0, 5)) {
          const record = objectOf(item)
          if (record) collectVenderIds(record, out, buyer, depth + 1, seen)
        }
        continue
      }
      const record = objectOf(value)
      if (record) collectVenderIds(record, out, buyer, depth + 1, seen)
    }
  }

  const readEnvelope = (hit: JdKfEnvelopeHit): JdKfEnvelopeInfo => {
    const envelope = hit.envelope
    const from = objectOf(envelope.from) ?? {}
    const to = objectOf(envelope.to) ?? {}
    const body = objectOf(envelope.body) ?? {}
    const fromPin = textOf(from.pin).trim()
    const toPin = textOf(to.pin).trim()
    const fromApp = textOf(from.app)
    const toApp = textOf(to.app)
    let buyer = ''
    let seller = ''
    if (fromApp === 'im.waiter') {
      seller = fromPin
      buyer = toPin
    } else if (toApp === 'im.waiter') {
      seller = toPin
      buyer = fromPin
    } else if (fromApp === 'im.customer') {
      buyer = fromPin
      seller = toPin
    } else if (toApp === 'im.customer') {
      buyer = toPin
      seller = fromPin
    } else if (body && fromPin) {
      buyer = fromPin
      seller = toPin
    }
    const type = textOf(body.type) === 'text' ? 'text' : 'unsupported'
    const content = type === 'text' ? textOf(body.content) : textOf(body.url)
    const rawTs = Number(envelope.timestamp)
    const ts = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : Date.now()
    const venderIds: string[] = []
    collectVenderIds(envelope, venderIds, buyer)
    collectVenderIds(body, venderIds, buyer)
    if (hit.rootObj && hit.rootObj !== envelope) collectVenderIds(hit.rootObj, venderIds, buyer)
    const sessionIds = [textOf(body.sid), textOf(body.sessionId), textOf(envelope.sessionId)]
      .map((value) => value.trim())
      .filter((value) => Boolean(value))
      .slice(0, 3)
    return {
      buyer,
      seller,
      sender: fromPin,
      senderApp: fromApp,
      msgId: textOf(envelope.id).trim(),
      content,
      type,
      ts,
      venderIds,
      sessionIds,
    }
  }

  const remember = (msgId: string) => {
    if (seen.has(msgId)) return
    seen.add(msgId)
    seenOrder.push(msgId)
    if (seenOrder.length > MAX_SEEN) {
      const oldest = seenOrder.shift()
      if (oldest) seen.delete(oldest)
    }
  }

  const freshBuyerMessages = (thread: JdKfThreadState): JdKfMessage[] => {
    let lastSeller = -1
    for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
      if (thread.messages[index]?.from === 'seller') {
        lastSeller = index
        break
      }
    }
    return thread.messages
      .slice(lastSeller + 1)
      .filter((message) => message.from === 'buyer' && !acked.has(message.msgId))
  }

  const pushEvent = (thread: JdKfThreadState, message: JdKfMessage) => {
    seq += 1
    events.push({
      seq,
      uid: thread.uid,
      username: thread.username || nameMap().get(thread.key) || '',
      from: message.from,
      type: message.type,
      content: message.content,
      msgId: message.msgId,
      ts: message.ts,
    })
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS)
  }

  const compactText = (value: string): string => value.replace(/\s+/g, '')

  const storeMessage = (info: JdKfEnvelopeInfo, dir: 'send' | 'recv', viaAdapter: boolean) => {
    // 页面自己的发送帧用的是全小写 pin；来信的 from.pin 可能是混合大小写。
    // 统一按小写归档与发送，否则同一买家会被拆成两个会话、回复也落错会话。
    const key = info.buyer.toLowerCase()
    if (!key) return
    const uid = key
    const names = nameMap()
    let thread = threads.get(key)
    if (!thread) {
      thread = {
        uid,
        key,
        username: names.get(key) ?? '',
        venderId: '',
        messages: [],
        sessions: [],
      }
      threads.set(key, thread)
    }
    for (const session of info.sessionIds) {
      if (!thread.sessions.includes(session) && thread.sessions.length < 3)
        thread.sessions.push(session)
    }
    noteVender(key, info.venderIds)
    if (info.venderIds.length === 1 && !thread.venderId) thread.venderId = info.venderIds[0] ?? ''
    const pageWaiter = waiter().pin.toLowerCase()
    // 判断“谁发的”要看发送方，而不是收件方：买家来信的 to 也是我方客服 pin。
    const side: 'buyer' | 'seller' =
      info.senderApp === 'im.waiter' ||
      (pageWaiter && info.sender.toLowerCase() === pageWaiter) ||
      dir === 'send'
        ? 'seller'
        : 'buyer'
    const content = info.content
    // 只有服务端回显才算确认；自己写出去的帧只证明“页面接受了这封信封”。
    if (side === 'seller' && content && dir === 'recv') {
      for (let index = outbox.length - 1; index >= 0; index -= 1) {
        const entry = outbox[index]
        if (!entry || entry.confirmed || entry.key !== key) continue
        if (compactText(entry.text) !== compactText(content)) continue
        if (Date.now() - entry.at > CONFIRM_WINDOW_MS) continue
        entry.confirmed = true
        if (info.msgId && info.msgId !== '%id%') entry.msgId = info.msgId
        break
      }
    }
    const msgId =
      info.msgId && info.msgId !== '%id%' && info.msgId !== '%aid%'
        ? info.msgId
        : `fb:${key}:${side}:${info.ts}:${content.slice(0, 40)}`
    if (seen.has(msgId)) return
    const duplicate = thread.messages
      .slice(-20)
      .some(
        (message) =>
          message.from === side &&
          message.type === info.type &&
          compactText(message.content) === compactText(content) &&
          Math.abs(message.ts - info.ts) < DEDUPE_WINDOW_MS,
      )
    if (duplicate) {
      remember(msgId)
      return
    }
    const message: JdKfMessage = { msgId, from: side, type: info.type, content, ts: info.ts }
    thread.messages.push(message)
    if (thread.messages.length > MAX_THREAD_MESSAGES)
      thread.messages.splice(0, thread.messages.length - MAX_THREAD_MESSAGES)
    if (!thread.username) thread.username = names.get(key) ?? ''
    remember(msgId)
    pushEvent(thread, message)
    // 页面（人工客服）自己发出的消息要交给引擎做“人工已回复”判断；本适配器发出的不算。
    if (dir === 'send' && !viaAdapter && side === 'seller') {
      merchantSent.push({ uid: thread.uid, message })
      if (merchantSent.length > 200) merchantSent.splice(0, merchantSent.length - 200)
    }
  }

  /** 页面 UI 发送后，用页面自己发出去的那一帧回填 outbox 的 id，后续 ack 才能对上。 */
  const takeOwnSend = (info: JdKfEnvelopeInfo): boolean => {
    if (!info.buyer || !info.content) return false
    const key = info.buyer.toLowerCase()
    for (let index = uiSends.length - 1; index >= 0; index -= 1) {
      const pending = uiSends[index]
      if (!pending) continue
      if (pending.key !== key || compactText(pending.text) !== compactText(info.content)) continue
      if (Date.now() - pending.at > ADAPTER_SEND_WINDOW_MS) continue
      uiSends.splice(index, 1)
      if (!pending.entry.id && info.msgId) pending.entry.id = info.msgId
      return true
    }
    return false
  }

  const recordFrame = (dir: 'send' | 'recv', hit: JdKfEnvelopeHit) => {
    frameIndex += 1
    frames.push({ i: frameIndex, dir, t: Date.now(), wrapped: hit.wrapped, keys: hit.rootKeys })
    if (frames.length > MAX_FRAMES) frames.splice(0, frames.length - MAX_FRAMES)
  }

  const capture = (dir: 'send' | 'recv', data: unknown) => {
    if (typeof data !== 'string') return
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      return
    }
    // 回执不是聊天帧，但它是唯一可靠的送达确认。
    if (dir === 'recv' && noteAck(parsed)) return
    const hit = findEnvelope(parsed)
    if (!hit) return
    const info = readEnvelope(hit)
    const viaAdapter = dir === 'send' ? takeOwnSend(info) : false
    recordFrame(dir, hit)
    const signature = `${dir}|${hit.rootKeys.join(',')}|${Object.keys(hit.envelope).join(',')}|${Object.keys(objectOf(hit.envelope.body) ?? {}).join(',')}`
    shapes.add(signature)
    if (shapes.size > 20) {
      const oldest = shapes.values().next().value
      if (oldest) shapes.delete(oldest)
    }
    // 只有真实页面自己（人工发送）的帧才能作为外壳证据；适配器自发的帧不能自证。
    if (!viaAdapter) {
      if (dir === 'send' && !shell.send) shell.send = { wrapped: hit.wrapped, keys: hit.rootKeys }
      if (dir === 'recv' && !shell.recv) shell.recv = { wrapped: hit.wrapped, keys: hit.rootKeys }
    }
    storeMessage(info, dir, viaAdapter)
  }

  const attach = (socket: JdKfSocketLike, url: string) => {
    const marked = socket as unknown as Record<string, unknown>
    if (marked.__jdKfHooked) return
    marked.__jdKfHooked = true
    const record: JdKfSocketRecord = { socket, url, open: socket.readyState === 1 }
    sockets.push(record)
    if (sockets.length > 8) sockets.shift()
    socket.addEventListener('open', () => {
      record.open = true
    })
    socket.addEventListener('close', () => {
      record.open = false
    })
    socket.addEventListener('message', (event) => {
      try {
        capture('recv', event?.data)
      } catch {
        /* 抓帧失败不能影响页面收消息。 */
      }
    })
    const nativeSend = socket.send
    socket.send = function send(data: string) {
      try {
        capture('send', data)
      } catch {
        /* 抓帧失败不能影响发送。 */
      }
      nativeSend.call(socket, data)
    }
  }

  const Native = win.WebSocket as JdKfSocketCtor | undefined
  if (typeof Native === 'function' && !holder.__jdKfWrapped) {
    const Hooked = function (this: unknown, url: string | URL, protocols?: string | string[]) {
      const target = String(url)
      const socket = protocols === undefined ? new Native(target) : new Native(target, protocols)
      if (isKfSocket(target)) attach(socket, target)
      return socket
    } as unknown as JdKfSocketCtor
    Hooked.prototype = Native.prototype
    for (const name of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) {
      const value = Reflect.get(Native, name)
      if (value !== undefined) Reflect.set(Hooked, name, value)
    }
    holder.__jdKfWrapped = true
    holder.WebSocket = Hooked
  }

  const status = (): JdKfStatus => {
    const identity = waiter()
    const open = sockets.filter((record) => record.open || record.socket.readyState === 1).length
    const account = accountName()
    const chatList = chatListPresent()
    let pending = 0
    for (const thread of threads.values()) if (freshBuyerMessages(thread).length) pending += 1
    const missing: string[] = []
    if (!chatList) missing.push('京东客服会话列表未加载')
    if (!account) missing.push('未取得京麦客服登录身份')
    if (!identity.pin) missing.push('未取得客服 pin（sessionStorage.waiter）')
    if (!open) missing.push('咚咚 WebSocket 未连接')
    return {
      version: VERSION,
      url: (() => {
        try {
          return win.location.href
        } catch {
          return ''
        }
      })(),
      waiter: identity.pin,
      waiterSource: identity.source,
      account,
      chatList,
      socketOpen: open,
      socketCount: sockets.length,
      frames: frames.length,
      threads: threads.size,
      pending,
      shell: { send: shell.send, recv: shell.recv, verified: Boolean(shell.send) },
      shapes: [...shapes],
      ready: chatList && Boolean(account) && Boolean(identity.pin) && open > 0,
      missing,
    }
  }

  const viewOf = (thread: JdKfThreadState): JdKfThread => ({
    uid: thread.uid,
    username: nameMap().get(thread.key) || thread.username,
    venderId: thread.venderId || venderIdOf(thread.uid),
    venderCandidates: [...(venderByBuyer.get(thread.key) ?? [])],
    sessionIds: thread.sessions,
    messages: thread.messages.slice(-100),
  })

  const pending = (): { count: number; items: JdKfThread[] } => {
    const items: JdKfThread[] = []
    for (const thread of threads.values()) {
      if (!freshBuyerMessages(thread).length) continue
      items.push(viewOf(thread))
    }
    return { count: items.length, items }
  }

  const messagesOf = (
    args: Record<string, unknown> | undefined,
  ): { uid: string; messages: JdKfMessage[] } => {
    const uid = textOf(args?.uid).trim()
    const limit = Number(args?.limit)
    const thread = uid ? threads.get(uid.toLowerCase()) : undefined
    const rows = thread
      ? thread.messages.slice(-(Number.isFinite(limit) && limit > 0 ? Math.min(limit, 200) : 50))
      : []
    return { uid, messages: rows }
  }

  /** 会话列表项 id 形如 `u_jd_<pin>imcustomer<店号>`；同一会话可能有两条。 */
  const conversationItem = (uid: string): HTMLElement | null => {
    try {
      const key = uid.toLowerCase().replace(/[^a-z0-9]/g, '')
      if (!key) return null
      const candidates = new Set<string>([key])
      if (key.startsWith('jd')) candidates.add(key.slice(2))
      const nodes = win.document.querySelectorAll('#t-alluser-wrap .alluser-item')
      for (let index = 0; index < nodes.length && index < 500; index += 1) {
        const node = nodes[index] as HTMLElement | undefined
        if (!node || typeof node.id !== 'string') continue
        const id = node.id.toLowerCase()
        if (!id.startsWith('u_jd_')) continue
        const tail = id.slice('u_jd_'.length).replace(/[^a-z0-9]/g, '')
        for (const candidate of candidates) {
          if (candidate && tail.startsWith(candidate)) return node
        }
      }
    } catch {
      /* 列表不可读时按未找到处理。 */
    }
    return null
  }

  const selectConversation = (uid: string): HTMLElement | null => {
    const item = conversationItem(uid)
    if (!item) return null
    try {
      item.click()
    } catch {
      return null
    }
    return item
  }

  const editorElement = (): HTMLElement | null => {
    const node =
      win.document.querySelector('.EditorContent[contenteditable="true"]') ||
      win.document.querySelector('[contenteditable="true"]')
    return (node as HTMLElement | null) ?? null
  }

  const sendButtonElement = (): HTMLElement | null =>
    (win.document.querySelector('.send-button') as HTMLElement | null) ?? null

  /** 服务端回执：`type:"ack"` 的 upid 就是我们发出去的 id，带 mid 与送达确认。 */
  const noteAck = (root: unknown): boolean => {
    const record = objectOf(root)
    if (!record || textOf(record.type) !== 'ack') return false
    const upid = textOf(record.upid) || textOf(record.id)
    if (!upid) return false
    for (let index = outbox.length - 1; index >= 0; index -= 1) {
      const entry = outbox[index]
      if (!entry || entry.confirmed || entry.id !== upid) continue
      entry.confirmed = true
      const body = objectOf(record.body) ?? {}
      const mid = textOf(body.mid) || textOf(record.mid)
      if (mid) entry.msgId = mid
      return true
    }
    return false
  }

  const sendText = async (args: Record<string, unknown> | undefined): Promise<JdKfSendResult> => {
    // 走页面自己的发送路径：选中会话 → 等页面切换完成 → 输入框写正文 → 点「发送」。
    // 不拼 WebSocket 信封；平台看到的是一次正常的客服界面发送。
    const uid = textOf(args?.uid).trim().toLowerCase()
    const content = textOf(args?.text).trim()
    if (!uid || !content) return { ok: false, code: 'input_invalid', detail: '缺少买家或正文' }
    if (!waiter().pin) return { ok: false, code: 'ui_unavailable', detail: '页面没有客服身份' }
    const at = Date.now()
    if (
      outbox.some(
        (entry) =>
          entry.key === uid &&
          compactText(entry.text) === compactText(content) &&
          at - entry.at < DUPLICATE_SEND_WINDOW_MS,
      )
    )
      return { ok: false, code: 'duplicate', detail: '15 秒内已发送相同内容' }
    const item = selectConversation(uid)
    if (!item) return { ok: false, code: 'conversation_not_found', detail: '会话列表里没有该买家' }
    // 页面切换会话时会重建输入框；不等这一步，文字会落在上一会话的编辑器里。
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 350)
    })
    if (!conversationItem(uid))
      return { ok: false, code: 'conversation_not_found', detail: '会话已从列表消失' }
    const editor = editorElement()
    const button = sendButtonElement()
    if (!editor || !button)
      return { ok: false, code: 'ui_unavailable', detail: '页面输入框或发送按钮不可用' }
    try {
      editor.focus()
      win.document.execCommand('selectAll', false)
      win.document.execCommand('insertText', false, content)
    } catch (error) {
      return {
        ok: false,
        code: 'ui_unavailable',
        detail: error instanceof Error ? error.message : String(error),
      }
    }
    const written = (editor.innerText || editor.textContent || '').replace(/\s+/g, '')
    if (!written.includes(compactText(content)))
      return { ok: false, code: 'ui_unavailable', detail: '页面输入框没有接受文本' }
    const venderId = venderIdOf(uid)
    const entry: JdKfOutboxEntry = {
      key: uid,
      uid,
      text: content,
      at,
      venderId,
      id: '',
      confirmed: false,
      msgId: '',
    }
    outbox.push(entry)
    if (outbox.length > OUTBOX_LIMIT) outbox.splice(0, outbox.length - OUTBOX_LIMIT)
    uiSends.push({ key: uid, text: content, at, entry })
    if (uiSends.length > OUTBOX_LIMIT) uiSends.splice(0, uiSends.length - OUTBOX_LIMIT)
    try {
      button.click()
    } catch (error) {
      return {
        ok: false,
        code: 'send_failed',
        detail: error instanceof Error ? error.message : String(error),
      }
    }
    return { ok: true, uid, venderId, at }
  }

  const drain = (
    args: Record<string, unknown> | undefined,
  ): { seq: number; events: JdKfEvent[] } => {
    const since = Number(args?.sinceSeq)
    const from = Number.isFinite(since) && since > 0 ? since : 0
    return { seq, events: events.filter((event) => event.seq > from).slice(0, 200) }
  }

  const ack = (args: Record<string, unknown> | undefined): { acked: number } => {
    const ids = Array.isArray(args?.msgIds) ? (args?.msgIds as unknown[]) : []
    let added = 0
    for (const value of ids) {
      const msgId = textOf(value).trim()
      if (!msgId || acked.has(msgId)) continue
      acked.add(msgId)
      ackOrder.push(msgId)
      added += 1
    }
    while (ackOrder.length > MAX_SEEN) {
      const oldest = ackOrder.shift()
      if (oldest) acked.delete(oldest)
    }
    return { acked: added }
  }

  const focus = (args: Record<string, unknown> | undefined): { ok: boolean; focused: boolean } => {
    const uid = textOf(args?.uid).trim().toLowerCase()
    if (!uid) return { ok: false, focused: false }
    const item = selectConversation(uid)
    if (!item) return { ok: false, focused: false }
    return { ok: true, focused: item.className.includes('alluser-current') }
  }

  const api: JdKfPageApi = {
    version: VERSION,
    status: () => status(),
    pending: () => pending(),
    threads: () => ({ threads: [...threads.values()].map(viewOf) }),
    messages: (args?: Record<string, unknown>) => messagesOf(args),
    sendText: (args?: Record<string, unknown>) => sendText(args),
    outbox: () => ({ items: outbox.map((entry) => ({ ...entry })) }),
    drain: (args?: Record<string, unknown>) => drain(args),
    ack: (args?: Record<string, unknown>) => ack(args),
    focus: (args?: Record<string, unknown>) => focus(args),
    merchantSent: () => {
      const items = merchantSent.splice(0, merchantSent.length)
      return { items }
    },
    frames: (args?: Record<string, unknown>) => {
      const limit = Number(args?.limit)
      const size = Number.isFinite(limit) && limit > 0 ? Math.min(limit, MAX_FRAMES) : 50
      return { frames: frames.slice(-size) }
    },
  }

  holder.__jdKf = api
  if (typeof win.console?.log === 'function') win.console.log('[jd-kf] hook installed v1')
  return api
}
