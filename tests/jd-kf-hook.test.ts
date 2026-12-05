import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installJdKfHook, jdKfHookSource } from '../electron/jd/kf-hook'
import type { JdKfPageApi, JdKfPageWindow } from '../electron/jd/kf-protocol'

/**
 * 页面钩子的协议级测试：用假 WebSocket、假会话列表和假输入框复现网页版的真实路径。
 * 发送只走页面 UI（选中会话 → 输入 → 点发送），不直发 WebSocket 信封。
 */

type Listener = (event: { data?: unknown }) => void

class FakeSocket {
  static instances: FakeSocket[] = []
  readonly url: string
  readyState = 1
  readonly sent: string[] = []
  readonly listeners = new Map<string, Listener[]>()

  constructor(url: string) {
    this.url = url
    FakeSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  emit(type: string, event: { data?: unknown } = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  receive(envelope: unknown): void {
    this.emit('message', { data: JSON.stringify(envelope) })
  }
}

const page = window as unknown as Record<string, unknown>
let originalWebSocket: unknown
let currentPin = ''

function envelope(options: {
  id?: string
  from: string
  to: string
  content?: string
  seller?: boolean
  ts?: number
  venderId?: string
}): Record<string, unknown> {
  const buyerSide = { app: 'im.customer', clientType: '', pin: options.from }
  const sellerSide = { app: 'im.waiter', clientType: 'pc', pin: options.to }
  return {
    id: options.id ?? `m-${Math.random().toString(16).slice(2)}`,
    aid: '%aid%',
    from: options.seller ? { app: 'im.waiter', clientType: 'pc', pin: options.from } : buyerSide,
    to: options.seller ? { app: 'im.customer', clientType: '', pin: options.to } : sellerSide,
    body: { content: options.content ?? '在吗', type: 'text' },
    type: 'chat_message',
    ver: '4.2',
    timestamp: options.ts ?? Date.now(),
    ...(options.venderId ? { sessionId: `${options.from}:im.customer:${options.venderId}` } : {}),
  }
}

function api(): JdKfPageApi {
  const installed = page.__jdKf as JdKfPageApi | undefined
  if (!installed) throw new Error('钩子未安装')
  return installed
}

function openSocket(): FakeSocket {
  const Ctor = page.WebSocket as new (url: string) => FakeSocket
  const created = new Ctor('wss://ws1-dd.jd.com/?pin=kf_pin')
  created.emit('open')
  return created
}

function pageSendFrame(id: string): Record<string, unknown> {
  const editor = document.querySelector('[contenteditable=true]') as HTMLElement | null
  return {
    ver: '4.3',
    type: 'chat_message',
    from: { pin: 'kf_pin', app: 'im.waiter', clientType: 'comet' },
    to: { app: 'im.customer', pin: currentPin },
    id,
    lang: 'zh_CN',
    aid: 'N27ZuaYf',
    timestamp: Date.now(),
    readFlag: 0,
    body: {
      content: editor?.textContent ?? '',
      translated: false,
      param: { cusVenderId: '10086' },
      type: 'text',
    },
  }
}

beforeEach(() => {
  FakeSocket.instances = []
  originalWebSocket = page.WebSocket
  page.WebSocket = FakeSocket
  currentPin = ''
  document.body.innerHTML = `
    <div id="t-ulist_search"><span class="ulist-user">客服小兔</span></div>
    <div id="t-alluser-wrap">
      <div class="alluser-item" id="u_jd_buyer_pin" data-pin="buyer_pin"><span class="alluser-item-name">买家小张</span></div>
      <div class="alluser-item" id="u_jd_buyer_other" data-pin="buyer_other"><span class="alluser-item-name">买家小李</span></div>
    </div>
    <div class="EditorContent" contenteditable="true"></div>
    <span class="send-button">发送</span>`
  for (const item of document.querySelectorAll('.alluser-item')) {
    item.addEventListener('click', () => {
      currentPin = (item as HTMLElement).dataset.pin || ''
      for (const other of document.querySelectorAll('.alluser-item'))
        other.classList.remove('alluser-current')
      item.classList.add('alluser-current')
    })
  }
  document.querySelector('.send-button')?.addEventListener('click', () => {
    const editor = document.querySelector('[contenteditable=true]') as HTMLElement
    const socket = FakeSocket.instances.at(-1)
    if (!socket || !currentPin) return
    socket.send(JSON.stringify(pageSendFrame('ui-frame-1')))
    editor.textContent = ''
  })
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: (command: string, _show: boolean, value?: string) => {
      const editor = document.querySelector('[contenteditable=true]') as HTMLElement | null
      if (!editor) return false
      if (command === 'selectAll') {
        editor.textContent = ''
        return true
      }
      if (command === 'insertText') {
        editor.textContent = String(value ?? '')
        return true
      }
      return false
    },
  })
  window.sessionStorage.setItem('waiter', 'kf_pin')
  page.store = {
    getState: () => ({ session: { sessionList: [{ pin: 'buyer_pin', venderId: '10086' }] } }),
  }
  page.session = { pin: 'kf_pin', aid: 'N27ZuaYf', cusLang: 'zh_CN' }
})

afterEach(() => {
  page.WebSocket = originalWebSocket
  window.sessionStorage.clear()
  delete page.__jdKf
  delete page.__jdKfWrapped
  delete page.store
  delete page.session
})

describe('京东客服页面钩子', () => {
  it('注入源码保持自包含，并可从 window 取回同一份 API', () => {
    const source = jdKfHookSource()
    expect(source.startsWith('(function installJdKfHook')).toBe(true)
    const created = installJdKfHook(window as unknown as JdKfPageWindow)
    expect(created?.version).toBe(1)
    expect(page.__jdKf).toBe(created)
  })

  it('接管咚咚连接、解析买家消息并按会话保存', () => {
    installJdKfHook(window as unknown as JdKfPageWindow)
    const ws = openSocket()
    ws.receive(envelope({ from: 'buyer_pin', to: 'kf_pin', content: '在吗' }))

    const status = api().status()
    expect(status.ready).toBe(true)
    expect(status.waiter).toBe('kf_pin')
    expect(status.socketOpen).toBe(1)
    expect(status.pending).toBe(1)
    const thread = api().pending().items[0]
    expect(thread).toMatchObject({
      uid: 'buyer_pin',
      username: '买家小张',
      venderId: '10086',
      messages: [{ from: 'buyer', type: 'text', content: '在吗' }],
    })
  })

  it('走页面 UI 发送：选中会话、写入输入框、由页面自己发出帧，再由 ack 确认', async () => {
    installJdKfHook(window as unknown as JdKfPageWindow)
    const ws = openSocket()
    ws.receive(envelope({ from: 'buyer_pin', to: 'kf_pin', venderId: '10086' }))

    expect(await api().sendText({ uid: 'buyer_pin', text: '在的' })).toMatchObject({
      ok: true,
      uid: 'buyer_pin',
      venderId: '10086',
    })
    expect(document.getElementById('u_jd_buyer_pin')?.className).toContain('alluser-current')
    expect(ws.sent).toHaveLength(1)
    const frame = JSON.parse(ws.sent[0] as string) as Record<string, unknown>
    expect(frame).toMatchObject({
      ver: '4.3',
      type: 'chat_message',
      from: { pin: 'kf_pin', app: 'im.waiter', clientType: 'comet' },
      to: { app: 'im.customer', pin: 'buyer_pin' },
      body: { content: '在的', param: { cusVenderId: '10086' } },
    })
    expect(api().outbox().items[0]).toMatchObject({ id: 'ui-frame-1', confirmed: false })

    ws.receive({
      ver: '4.0',
      type: 'ack',
      upid: 'ui-frame-1',
      id: 'ui-frame-1',
      from: { app: 'im.customer', pin: '@im.jd.com' },
      to: { app: 'im.waiter', clientType: 'comet', pin: 'kf_pin' },
      body: { upid: 'ui-frame-1', mid: 406691959, type: 'chat_message' },
      timestamp: Date.now(),
    })
    expect(api().outbox().items[0]).toMatchObject({ confirmed: true, msgId: '406691959' })
  })

  it('找不到会话、15 秒内重复、输入框不可用都拒绝发送', async () => {
    installJdKfHook(window as unknown as JdKfPageWindow)
    const ws = openSocket()
    ws.receive(envelope({ from: 'buyer_pin', to: 'kf_pin', venderId: '10086' }))

    expect(await api().sendText({ uid: 'nobody', text: '你好' })).toMatchObject({
      ok: false,
      code: 'conversation_not_found',
    })
    expect(await api().sendText({ uid: 'buyer_pin', text: '你好' })).toMatchObject({ ok: true })
    expect(await api().sendText({ uid: 'buyer_pin', text: '你好' })).toMatchObject({
      ok: false,
      code: 'duplicate',
    })
    document.querySelector('[contenteditable=true]')?.remove()
    expect(await api().sendText({ uid: 'buyer_pin', text: '换一句' })).toMatchObject({
      ok: false,
      code: 'ui_unavailable',
    })
    expect(ws.sent).toHaveLength(1)
  })

  it('人工发送帧作为外壳证据，并只交给人工已发队列一次', () => {
    installJdKfHook(window as unknown as JdKfPageWindow)
    const ws = openSocket()
    ws.receive(envelope({ from: 'buyer_pin', to: 'kf_pin', venderId: '10086' }))
    ws.send(
      JSON.stringify(
        envelope({
          id: 'manual-1',
          from: 'kf_pin',
          to: 'buyer_pin',
          seller: true,
          content: '人工回复',
        }),
      ),
    )

    expect(api().status().shell.verified).toBe(true)
    expect(api().merchantSent().items).toMatchObject([
      { uid: 'buyer_pin', message: { msgId: 'manual-1', from: 'seller', content: '人工回复' } },
    ])
    expect(api().merchantSent().items).toHaveLength(0)
  })

  it('服务端回显插入空白时按正文去重，不重复入档', async () => {
    installJdKfHook(window as unknown as JdKfPageWindow)
    const ws = openSocket()
    ws.receive(envelope({ from: 'buyer_pin', to: 'kf_pin', venderId: '10086' }))
    expect(
      await api().sendText({ uid: 'buyer_pin', text: '您好，请问您想了解哪方面呢？' }),
    ).toMatchObject({
      ok: true,
    })
    ws.receive({
      ...pageSendFrame('echo-1'),
      timestamp: Date.now() + 1000,
      body: {
        content: '您好，请问您 想了解哪方面呢？',
        translated: false,
        param: { cusVenderId: '10086' },
        type: 'text',
      },
    })
    const sellerMessages =
      api()
        .threads()
        .threads[0]?.messages.filter((message) => message.from === 'seller') ?? []
    expect(sellerMessages).toHaveLength(1)
    expect(api().outbox().items[0]?.confirmed).toBe(true)
  })

  it('没有来帧店号时，会话列表项 id 的 imcustomer 店号作为唯一来源', () => {
    delete page.store
    const item = document.getElementById('u_jd_buyer_pin')
    if (!item) throw new Error('缺少会话项')
    item.id = 'u_jd_buyer_pinimcustomer279216267'
    installJdKfHook(window as unknown as JdKfPageWindow)
    const ws = openSocket()
    ws.receive(envelope({ from: 'buyer_pin', to: 'kf_pin' }))
    expect(api().threads().threads[0]).toMatchObject({ venderId: '279216267' })
  })

  it('从 body.bu 或 body.sid 取这条会话自己的店号', () => {
    delete page.store
    installJdKfHook(window as unknown as JdKfPageWindow)
    const ws = openSocket()
    ws.receive({
      id: 'bu-1',
      from: { app: 'im.customer', pin: 'buyer_pin' },
      to: { app: 'im.waiter', pin: 'kf_pin' },
      body: { content: '在吗', type: 'text', bu: 200002 },
      type: 'chat_message',
      ver: '4.2',
      timestamp: Date.now(),
    })
    expect(api().threads().threads[0]).toMatchObject({ venderId: '200002' })

    ws.receive({
      id: 'sid-1',
      from: { app: 'im.customer', pin: 'buyer_other' },
      to: { app: 'im.waiter', pin: 'kf_pin' },
      body: { content: '在吗', type: 'text', sid: 'buyer_other#200003' },
      type: 'chat_message',
      ver: '4.2',
      timestamp: Date.now(),
    })
    const other = api()
      .threads()
      .threads.find((thread) => thread.uid === 'buyer_other')
    expect(other?.venderId).toBe('200003')
  })

  it('确认过的买家消息不再进入待回复，事件按 seq 递增', () => {
    installJdKfHook(window as unknown as JdKfPageWindow)
    const ws = openSocket()
    ws.receive(envelope({ id: 'm1', from: 'buyer_pin', to: 'kf_pin', content: '第一句' }))
    ws.receive(envelope({ id: 'm2', from: 'buyer_pin', to: 'kf_pin', content: '第二句' }))

    const first = api().drain({ sinceSeq: 0 })
    expect(first.events.map((event) => event.content)).toEqual(['第一句', '第二句'])
    expect(first.events[0]?.seq).toBeLessThan(first.events[1]?.seq ?? 0)
    expect(api().drain({ sinceSeq: first.seq }).events).toHaveLength(0)

    const ids =
      api()
        .pending()
        .items[0]?.messages.map((message) => message.msgId) ?? []
    expect(api().ack({ uid: 'buyer_pin', msgIds: ids }).acked).toBe(2)
    expect(api().pending().count).toBe(0)
  })
})
