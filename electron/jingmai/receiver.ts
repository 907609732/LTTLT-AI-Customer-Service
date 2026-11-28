import net from 'node:net'
import { PushAssembler, FrameStream, JINGMAI_HANDSHAKE } from './protocol'
import type { JingmaiAssembledPush, JingmaiRawFrame } from './protocol'
import { silentLogger, type JingmaiLogger } from './workbench'

/**
 * 京麦原生接收服务：占用 127.0.0.1:19995，等待 JmMsg.dll 作为 TCP 客户端连入。
 *
 * 与云朵客服互斥：同一端口只能有一个监听者。DLL 断开后会自行重连（交付包实测 3 秒内），
 * 所以这里不主动结束进程，也不把连接断开当成店铺离线。
 */

export interface JingmaiReceiverStatus {
  listening: boolean
  port: number
  connections: { id: number; processId: number; remote: string; since: number }[]
  processIds: number[]
  lastFrameAt: number
  lastError: string
}

export interface JingmaiReceiverOptions {
  port?: number
  host?: string
  logger?: JingmaiLogger
  now?: () => number
  flushIntervalMs?: number
  /** 身份与正文合并窗口；生产固定 800ms，测试可缩短。 */
  mergeWindowMs?: number
}

type AssembledListener = (push: JingmaiAssembledPush, processId: number) => void
type BindListener = (processId: number, remote: string) => void

interface ConnectionState {
  id: number
  socket: net.Socket
  remote: string
  since: number
  processId: number
  sellerPin: string
  frames: FrameStream
  assembler: PushAssembler
  timer: NodeJS.Timeout
  askedUsername: boolean
}

export class JingmaiReceiver {
  readonly #port: number
  readonly #host: string
  readonly #logger: JingmaiLogger
  readonly #now: () => number
  readonly #flushIntervalMs: number
  readonly #mergeWindowMs: number
  readonly #connections = new Map<number, ConnectionState>()
  readonly #assembledListeners = new Set<AssembledListener>()
  readonly #bindListeners = new Set<BindListener>()
  #server: net.Server | undefined
  #starting: Promise<void> | undefined
  #lastFrameAt = 0
  #lastError = ''
  #sequence = 0

  constructor(options: JingmaiReceiverOptions = {}) {
    this.#port = options.port ?? 19995
    this.#host = options.host ?? '127.0.0.1'
    this.#logger = options.logger ?? silentLogger
    this.#now = options.now ?? Date.now
    this.#flushIntervalMs = options.flushIntervalMs ?? 100
    this.#mergeWindowMs = options.mergeWindowMs ?? 800
  }

  get port(): number {
    return this.#port
  }

  get listening(): boolean {
    return this.#server?.listening === true
  }

  /** 配置端口为 0 时返回系统分配的实际端口，便于离线验收避免占用 19995。 */
  get boundPort(): number {
    return this.#actualPort()
  }

  get processIds(): number[] {
    return [...new Set([...this.#connections.values()].map((row) => row.processId))].filter(
      (pid) => pid > 0,
    )
  }

  sellerPinFor(processId: number): string {
    for (const connection of this.#connections.values())
      if (connection.processId === processId) return connection.sellerPin
    return ''
  }

  onAssembled(listener: AssembledListener): () => void {
    this.#assembledListeners.add(listener)
    return () => this.#assembledListeners.delete(listener)
  }

  onBind(listener: BindListener): () => void {
    this.#bindListeners.add(listener)
    return () => this.#bindListeners.delete(listener)
  }

  async start(): Promise<void> {
    if (this.listening) return
    if (this.#starting) return this.#starting
    this.#starting = this.#listen().finally(() => {
      this.#starting = undefined
    })
    return this.#starting
  }

  async stop(): Promise<void> {
    for (const connection of [...this.#connections.values()]) this.#dropConnection(connection)
    const server = this.#server
    this.#server = undefined
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      // 保留连接时 close 会等待；上面的 drop 已经销毁所有 socket。
      setTimeout(resolve, 500).unref?.()
    })
  }

  status(): JingmaiReceiverStatus {
    return {
      listening: this.listening,
      port: this.#actualPort(),
      connections: [...this.#connections.values()].map((connection) => ({
        id: connection.id,
        processId: connection.processId,
        remote: connection.remote,
        since: connection.since,
      })),
      processIds: this.processIds,
      lastFrameAt: this.#lastFrameAt,
      lastError: this.#lastError,
    }
  }

  #actualPort(): number {
    const address = this.#server?.address()
    return typeof address === 'object' && address ? address.port : this.#port
  }

  async #listen(): Promise<void> {
    const server = net.createServer((socket) => this.#accept(socket))
    this.#server = server
    server.on('error', (error: NodeJS.ErrnoException) => {
      this.#lastError = error.message
      this.#logger.error(`京麦接收服务异常：${error.message}`)
    })
    await new Promise<void>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening)
        this.#server = undefined
        if (error.code === 'EADDRINUSE') {
          reject(new Error('端口 19995 已被占用（通常是云朵客服或另一个京麦接入端），请退出后重试'))
          return
        }
        reject(new Error(`京麦接收服务无法启动：${error.message}`))
      }
      const onListening = () => {
        server.removeListener('error', onError)
        server.on('error', (error: NodeJS.ErrnoException) => {
          this.#lastError = error.message
          this.#logger.error(`京麦接收服务异常：${error.message}`)
        })
        this.#logger.info(`京麦接收服务已监听 ${this.#host}:${this.#port}`)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen({ host: this.#host, port: this.#port, exclusive: true })
    })
    server.unref?.()
  }

  #accept(socket: net.Socket): void {
    const id = ++this.#sequence
    const connection: ConnectionState = {
      id,
      socket,
      remote: `${socket.remoteAddress ?? ''}:${socket.remotePort ?? 0}`,
      since: this.#now(),
      processId: 0,
      sellerPin: '',
      frames: new FrameStream(),
      assembler: new PushAssembler({ mergeWindowMs: this.#mergeWindowMs }),
      timer: setInterval(() => this.#flush(connection), this.#flushIntervalMs),
      askedUsername: false,
    }
    connection.timer.unref?.()
    this.#connections.set(id, connection)
    socket.setNoDelay(true)
    socket.setKeepAlive(true, 30_000)
    socket.write(JINGMAI_HANDSHAKE)
    this.#logger.info(`京麦接入组件已连接（${connection.remote}）`)
    socket.on('data', (chunk) => this.#onData(connection, chunk))
    socket.on('error', (error) => {
      this.#lastError = error.message
      this.#logger.warn(`京麦接入组件连接异常：${error.message}`)
    })
    socket.on('close', () => {
      this.#dropConnection(connection)
      this.#logger.info(`京麦接入组件连接已关闭（${connection.remote}）`)
    })
  }

  #onData(connection: ConnectionState, chunk: Buffer): void {
    this.#lastFrameAt = this.#now()
    let frames: JingmaiRawFrame[]
    try {
      frames = connection.frames.push(chunk)
    } catch (error) {
      this.#lastError = error instanceof Error ? error.message : String(error)
      this.#logger.warn(`京麦原生帧解析失败：${this.#lastError}`)
      return
    }
    for (const frame of frames) this.#onFrame(connection, frame)
  }

  #onFrame(connection: ConnectionState, frame: JingmaiRawFrame): void {
    const result = typeof frame.result === 'string' ? frame.result : ''
    if (result === 'success') {
      const processId = Number(frame.processId)
      if (Number.isSafeInteger(processId) && processId > 0) {
        if (connection.processId !== processId) {
          connection.processId = processId
          this.#logger.info(`京麦接入组件已绑定工作台 PID ${processId}`)
          for (const listener of this.#bindListeners) listener(processId, connection.remote)
        }
        if (!connection.askedUsername) {
          connection.askedUsername = true
          connection.socket.write('{"method":"getusername"}\r\n\r\n')
        }
      }
      const username = typeof frame.username === 'string' ? frame.username.trim() : ''
      if (username) connection.sellerPin = username
      return
    }
    const pushType = typeof frame.push_type === 'string' ? frame.push_type : ''
    if (
      pushType !== 'onRecvMessage' &&
      pushType !== 'onRecvNotifyMessage' &&
      pushType !== 'onSendMessage'
    )
      return
    connection.assembler.feed(connection.processId, frame, this.#now())
  }

  #flush(connection: ConnectionState): void {
    if (!this.#connections.has(connection.id)) return
    for (const push of connection.assembler.flushDue(this.#now())) {
      if (!push.sessionId && !push.msgId) continue
      for (const listener of this.#assembledListeners) listener(push, connection.processId)
    }
  }

  #dropConnection(connection: ConnectionState): void {
    if (!this.#connections.has(connection.id)) return
    clearInterval(connection.timer)
    connection.assembler.clear()
    this.#connections.delete(connection.id)
    try {
      connection.socket.destroy()
    } catch {
      /* 已关闭 */
    }
  }
}
