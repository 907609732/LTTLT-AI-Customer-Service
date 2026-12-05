/**
 * 京东客服网页版（dongdong.jd.com）的对话协议常量与类型。
 *
 * 页面钩子：收到消息、识别会话与店号、通过页面 UI 发送（选中会话 → 输入框 → 点「发送」）。
 *
 * 2026-12-05 用 CDP 抓到页面自己的发送帧并实发验证：
 * - 发送走页面自己的发送按钮，帧为裸信封（无外层包裹）：`ver:"4.3"`、`type:"chat_message"`、32 位十六进制 `id`；
 * - `from.pin` 是客服 pin，`from.clientType:"comet"`，`to.pin` 是买家 pin（全小写）；
 * - `aid` 取自 `window.session.aid`（8 位），`lang` 取自会话或 `zh_CN`；
 * - 店号在 `body.param.cusVenderId`，另见 `bu` / 会话标识末段；
 * - 服务端回 `type:"ack"`（`upid`=发送 id，带 `mid`），是唯一可靠的送达确认。
 *
 * 旧的 `ver:"4.2"` 与 `%id%/%aid%` 占位符不可用；发送也不自行拼帧，一律交给页面 UI。
 */

export const JD_KF_PLATFORM_ID = 'jd'
export const JD_KF_PLATFORM_NAME = '京麦'
export const JD_KF_CHAT_URL = 'https://dongdong.jd.com/'
export const JD_KF_CHAT_HOST = 'dongdong.jd.com'
/** 只把钩子装进咚咚域名；京麦后台（shop.jd.com）不承载客服 WebSocket。 */
export const JD_KF_HOST_RE = /^dongdong\.jd\.com$/
export const JD_KF_SOCKET_HOST_RE = /^(ws[0-9]*-dd\.jd\.com|dongdong\.jd\.com)$/
export const JD_KF_HOOK_GLOBAL = '__jdKf'
export const JD_KF_HOOK_VERSION = 1

export type JdKfFrom = 'buyer' | 'seller'
export type JdKfMessageType = 'text' | 'unsupported'

export interface JdKfMessage {
  msgId: string
  from: JdKfFrom
  type: JdKfMessageType
  content: string
  ts: number
}

export interface JdKfThread {
  /** 买家 pin（信封里的 from/to.pin），同一买家跨店可能不同，店号另存 venderId。 */
  uid: string
  username: string
  venderId: string
  /** 从帧里观察到的店号候选；多于一个时 venderId 为空且拒绝发送。 */
  venderCandidates?: string[]
  /** 帧里出现过的会话标识样本，仅用于诊断店号为何取不到。 */
  sessionIds?: string[]
  messages: JdKfMessage[]
}

export interface JdKfEvent {
  seq: number
  uid: string
  username: string
  from: JdKfFrom
  type: JdKfMessageType
  content: string
  msgId: string
  ts: number
}

/** 真实页面自己发出/收到的帧外壳；只有人工发过消息才能学到 send 外壳。 */
export interface JdKfShell {
  wrapped: boolean
  keys: string[]
}

export interface JdKfStatus {
  version: number
  url: string
  /** 当前客服 pin，取自 sessionStorage.waiter，其次 window.session.pin。 */
  waiter: string
  waiterSource: string
  account: string
  chatList: boolean
  socketOpen: number
  socketCount: number
  frames: number
  threads: number
  pending: number
  shell: { send: JdKfShell | null; recv: JdKfShell | null; verified: boolean }
  /** 已观察到的帧结构签名（只记字段名，不记内容），用于定位店号缺失。 */
  shapes: string[]
  ready: boolean
  missing: string[]
}

export type JdKfFailureCode =
  | 'input_invalid'
  | 'duplicate'
  | 'conversation_not_found'
  | 'ui_unavailable'
  | 'send_failed'

export type JdKfSendResult =
  | { ok: true; uid: string; venderId: string; at: number }
  | { ok: false; code: JdKfFailureCode; detail?: string }

export interface JdKfOutboxEntry {
  key: string
  uid: string
  text: string
  at: number
  venderId: string
  /** 页面信封的 id；服务端 ack 的 upid 与它相同。 */
  id: string
  confirmed: boolean
  msgId: string
}

export interface JdKfFrameInfo {
  i: number
  dir: 'send' | 'recv'
  t: number
  wrapped: boolean
  keys: string[]
}

export interface JdKfMerchantSent {
  uid: string
  message: JdKfMessage
}

/**
 * 页面钩子对外的唯一入口。所有方法都接收一个参数对象，宿主用 executeJavaScript 调用，
 * 不依赖 DOM 事件的返回时机；错误以 {ok:false, code} 表达，不抛给宿主。
 */
export interface JdKfPageApi {
  version: number
  status(args?: Record<string, unknown>): JdKfStatus
  pending(args?: Record<string, unknown>): { count: number; items: JdKfThread[] }
  threads(args?: Record<string, unknown>): { threads: JdKfThread[] }
  messages(args?: Record<string, unknown>): { uid: string; messages: JdKfMessage[] }
  sendText(args?: Record<string, unknown>): JdKfSendResult | Promise<JdKfSendResult>
  outbox(args?: Record<string, unknown>): { items: JdKfOutboxEntry[] }
  drain(args?: Record<string, unknown>): { seq: number; events: JdKfEvent[] }
  ack(args?: Record<string, unknown>): { acked: number }
  focus(args?: Record<string, unknown>): { ok: boolean; focused: boolean }
  merchantSent(args?: Record<string, unknown>): { items: JdKfMerchantSent[] }
  frames(args?: Record<string, unknown>): { frames: JdKfFrameInfo[] }
}

/** 页面主世界里钩子实际接触到的对象；测试用 jsdom window 满足同一形状。 */
export interface JdKfPageWindow {
  document: Document
  location: Location
  sessionStorage: Storage
  WebSocket: unknown
  session?: unknown
  store?: unknown
  console?: { log?: (...args: unknown[]) => void }
}
