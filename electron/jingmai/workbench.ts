import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

/**
 * 京麦工作台 CDP 访问。
 *
 * 端口公式 = 10000 + 工作台 PID % 10000（交付包实测）。CEF 不支持
 * Target.createTarget，只能在已有 reception/chat 页上 evaluate。
 */

const runFile = promisify(execFile)
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]']

export interface JingmaiLogger {
  debug(message: string): void
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export const silentLogger: JingmaiLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

export type JingmaiTargetKind = 'reception' | 'chat' | 'goods' | 'other'

export interface JingmaiTarget {
  id: string
  url: string
  kind: JingmaiTargetKind
  webSocketDebuggerUrl: string
}

export function portForPid(pid: number): number {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new TypeError('工作台 PID 必须是正整数')
  return 10000 + (pid % 10000)
}

export function classifyTarget(target: { url?: unknown }): JingmaiTargetKind {
  let url = String(target?.url ?? '')
  try {
    url = decodeURIComponent(url)
  } catch {
    /* 保留原始 URL */
  }
  if (/chathtml(?:[_/]|\/index\.html|$)/i.test(url)) return 'chat'
  if (/receptionHtml/i.test(url) && !/chathtml/i.test(url)) return 'reception'
  if (url.includes('wares-jdm.jd.com')) return 'goods'
  return 'other'
}

function localHttpUrl(value: string): URL {
  const url = new URL(value)
  if (
    url.protocol !== 'http:' ||
    !LOCAL_HOSTS.includes(url.hostname) ||
    url.username ||
    url.password
  )
    throw new Error('京麦调试接口只允许本机地址')
  return url
}

function localWsUrl(value: string): URL {
  const url = new URL(value)
  if (
    !['ws:', 'wss:'].includes(url.protocol) ||
    !LOCAL_HOSTS.includes(url.hostname) ||
    url.username ||
    url.password
  )
    throw new Error('京麦调试接口只允许本机地址')
  return url
}

export async function discoverTargets(
  pid: number,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<JingmaiTarget[]> {
  const url = localHttpUrl(`http://127.0.0.1:${portForPid(pid)}/json`)
  const timeoutMs = options.timeoutMs ?? 2_000
  const fetchImpl = options.fetchImpl ?? fetch
  let response: Response
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
  } catch {
    throw new Error('京麦工作台调试端口未开放，请完成京麦登录并在咚咚接待窗口加载完成后重试')
  }
  if (!response.ok) throw new Error(`京麦工作台调试端口返回 HTTP ${response.status}`)
  const value: unknown = await response.json()
  if (!Array.isArray(value)) throw new Error('京麦工作台调试端口返回格式不正确')
  const targets = value.flatMap((item): JingmaiTarget[] => {
    if (!item || typeof item !== 'object') return []
    const record = item as Record<string, unknown>
    const webSocketDebuggerUrl =
      typeof record.webSocketDebuggerUrl === 'string' ? record.webSocketDebuggerUrl : ''
    if (!webSocketDebuggerUrl) return []
    try {
      localWsUrl(webSocketDebuggerUrl)
    } catch {
      return []
    }
    return [
      {
        id: typeof record.id === 'string' ? record.id : '',
        url: typeof record.url === 'string' ? record.url : '',
        kind: classifyTarget({ url: record.url }),
        webSocketDebuggerUrl,
      },
    ]
  })
  return targets
}

interface SocketEvent {
  data?: unknown
}

interface WebSocketLike {
  addEventListener(
    type: string,
    listener: (event: SocketEvent) => void,
    options?: { once?: boolean },
  ): void
  send(data: string): void
  close(): void
}

type WebSocketFactory = (url: string) => WebSocketLike

interface PendingCommand {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

function defaultWebSocket(url: string): WebSocketLike {
  const ctor = Reflect.get(globalThis, 'WebSocket')
  if (typeof ctor !== 'function') throw new Error('当前运行时不支持 WebSocket')
  return new (ctor as unknown as new (target: string) => WebSocketLike)(url)
}

/** 只连本机调试端点的极简 CDP 客户端；不做 target 创建，CEF 也不支持。 */
export class CdpConnection {
  readonly #socket: WebSocketLike
  readonly #pending = new Map<number, PendingCommand>()
  readonly #ready: Promise<void>
  readonly #timeoutMs: number
  #nextId = 1
  #closed = false

  constructor(
    url: string,
    options: { timeoutMs?: number; createWebSocket?: WebSocketFactory } = {},
  ) {
    localWsUrl(url)
    this.#timeoutMs = options.timeoutMs ?? 8_000
    this.#socket = (options.createWebSocket ?? defaultWebSocket)(url)
    this.#ready = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('连接京麦工作台调试端口超时')),
        this.#timeoutMs,
      )
      this.#socket.addEventListener(
        'open',
        () => {
          clearTimeout(timer)
          resolve()
        },
        { once: true },
      )
      this.#socket.addEventListener(
        'error',
        () => {
          clearTimeout(timer)
          reject(new Error('京麦工作台调试端口连接失败'))
        },
        { once: true },
      )
      this.#socket.addEventListener(
        'close',
        () => {
          clearTimeout(timer)
          reject(new Error('京麦工作台调试端口已关闭'))
          this.#rejectPending('京麦工作台调试端口已关闭')
        },
        { once: true },
      )
    })
    this.#socket.addEventListener('message', (event) => this.#onMessage(event.data))
  }

  get closed(): boolean {
    return this.#closed
  }

  async command<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    await this.#ready
    if (this.#closed) throw new Error('京麦工作台调试端口已关闭')
    const id = this.#nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`京麦调试命令 ${method} 超时`))
      }, this.#timeoutMs)
      this.#pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      })
      try {
        this.#socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async evaluate(expression: string, options: { awaitPromise?: boolean } = {}): Promise<unknown> {
    const result = await this.command<{
      exceptionDetails?: { exception?: { description?: string }; text?: string }
      result?: { value?: unknown }
    }>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: options.awaitPromise === true,
    })
    if (result.exceptionDetails)
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          '京麦页面脚本执行失败',
      )
    return result.result?.value
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#rejectPending('京麦工作台调试端口已关闭')
    try {
      this.#socket.close()
    } catch {
      /* 已关闭 */
    }
  }

  #onMessage(data: unknown): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(String(data))
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object') return
    const record = parsed as Record<string, unknown>
    const id = Number(record.id)
    const pending = this.#pending.get(id)
    if (!pending) return
    this.#pending.delete(id)
    clearTimeout(pending.timer)
    const error = record.error as { message?: string } | undefined
    if (error) pending.reject(new Error(error.message || '京麦调试命令失败'))
    else pending.resolve(record.result)
  }

  #rejectPending(message: string): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
    }
    this.#pending.clear()
  }
}

/** 只按进程名 + 当前 Windows 会话查询；镜像归属由签名校验和 DLL 连接复核。 */
export async function processIdsNamed(names: string[]): Promise<number[]> {
  if (process.platform !== 'win32' || !names.length) return []
  const powershell = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const quoted = names.map((name) => `'${name.replace(/'/g, "''")}'`).join(',')
  const script = `
    $ErrorActionPreference = 'Stop'
    $session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
    $ids = @()
    foreach ($process in (Get-Process -Name ${quoted} -ErrorAction SilentlyContinue)) {
      if ($process.SessionId -eq $session) { $ids += $process.Id }
    }
    [Console]::Write(($ids -join ','))
  `
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  try {
    const { stdout } = await runFile(
      powershell,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 8000, maxBuffer: 4096 },
    )
    return stdout
      .trim()
      .split(',')
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isSafeInteger(value) && value > 0)
  } catch {
    return []
  }
}

export function workbenchProcessIds(): Promise<number[]> {
  return processIdsNamed(['jdm_dd_workbench'])
}

export type JingmaiLoginState = 'logged-in' | 'login' | 'unknown'

/**
 * 只读取官方客户端窗口标题判断是否还停在登录页。
 * 登录页标题为「登录」；登录后主外壳标题是店铺账号。读不到窗口时返回 unknown。
 */
export async function jingmaiLoginState(): Promise<JingmaiLoginState> {
  if (process.platform !== 'win32') return 'unknown'
  const powershell = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const script = `
    $ErrorActionPreference = 'Stop'
    $session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
    $titles = @()
    foreach ($process in (Get-Process -Name 'JMAccountCenter','JMWorkStation' -ErrorAction SilentlyContinue)) {
      if ($process.SessionId -eq $session -and $process.MainWindowTitle) { $titles += $process.MainWindowTitle }
    }
    [Console]::Write(($titles -join '|'))
  `
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  try {
    const { stdout } = await runFile(
      powershell,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 8000, maxBuffer: 4096 },
    )
    const titles = stdout
      .split('|')
      .map((title) => title.trim())
      .filter(Boolean)
    if (!titles.length) return 'unknown'
    if (titles.some((title) => title === '登录')) return 'login'
    return 'logged-in'
  } catch {
    return 'unknown'
  }
}
