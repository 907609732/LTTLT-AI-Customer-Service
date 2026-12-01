import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { qianniuAccountSchema, type QianniuAccount } from '../../src/shared/contracts/qianniu'

export interface QianniuClient {
  request(
    route: string,
    body?: Record<string, unknown> | null,
    options?: { timeoutMs: number; retries: 0; signal: AbortSignal },
  ): Promise<unknown>
  dispose(): void
}
const healthSchema = z.object({ ok: z.literal(true), service: z.literal('qnpy-sidecar') })
const rawAccount = z.object({
  serviceId: z.string().optional(),
  userName: z.string().optional(),
  name: z.string().optional(),
  storeId: z.union([z.string(), z.number()]).optional(),
  shopId: z.union([z.string(), z.number()]).optional(),
  nativeReady: z.boolean().default(false),
  online: z.boolean().optional(),
})

/** SDK and binaries are read from the user's local delivery; they are not redistributed. */
export class QianniuService {
  private client: QianniuClient | undefined
  private child: ChildProcess | undefined
  private controller = new AbortController()
  private starting: Promise<void> | undefined
  private connected = false
  private inFlight = 0
  private waiters: (() => void)[] = []
  private readonly sdkDir: string
  private readonly runtimeDir: string

  constructor(
    projectDir: string,
    private dataDir: string,
    private readonly requireAccess: () => void,
  ) {
    this.sdkDir = path.resolve(projectDir, '..', 'qianniu-delivery', 'sdk')
    this.runtimeDir = path.resolve(projectDir, '..', 'qianniu-re', 'runtime')
  }

  available() {
    return [
      path.join(this.sdkDir, 'src', 'sidecar.js'),
      path.join(this.runtimeDir, 'qnpy-service', 'qnpy-service.exe'),
      path.join(this.runtimeDir, 'qn.exe'),
      'C:/QN/AliWorkbench.exe',
    ].every((filename) => existsSync(filename))
  }

  async call(
    route: string,
    body: Record<string, unknown> | null = null,
    timeoutMs = 10000,
    isCurrent?: () => boolean,
  ) {
    this.requireAccess()
    if (!this.client || this.controller.signal.aborted) throw Error('千牛服务尚未连接')
    if (this.inFlight < 6) this.inFlight++
    else await new Promise<void>((resolve) => this.waiters.push(resolve))
    try {
      if (this.controller.signal.aborted) throw Error('千牛连接已关闭')
      this.requireAccess()
      // Waiting for a global request slot cannot outlive the candidate's mode/version lease.
      if (isCurrent && !isCurrent()) throw Error('千牛候选已失效，未提交')
      return await this.client.request(route, body, {
        timeoutMs,
        retries: 0,
        signal: this.controller.signal,
      })
    } finally {
      const next = this.waiters.shift()
      if (next) next()
      else this.inFlight--
    }
  }

  private async initialize() {
    if (!this.client) {
      const sdk = (await import(
        pathToFileURL(path.join(this.sdkDir, 'src', 'sidecar.js')).href
      )) as {
        SidecarClient: new (options: {
          controlUrl: string
          sendUrl: string
          fetchImpl: typeof fetch
        }) => QianniuClient
      }
      this.requireAccess()
      if (this.controller.signal.aborted) throw Error('千牛连接已关闭')
      this.client = new sdk.SidecarClient({
        controlUrl: 'http://127.0.0.1:31201',
        sendUrl: 'http://127.0.0.1:31200',
        fetchImpl: (input, init) => {
          const url = new URL(String(input))
          if (
            url.hostname !== '127.0.0.1' ||
            !['31201', '31200'].includes(url.port) ||
            url.username ||
            url.password ||
            url.search ||
            url.hash
          )
            throw Error('千牛接口只允许固定本机端口')
          return fetch(url, { ...init, redirect: 'error' })
        },
      })
    }
    try {
      healthSchema.parse(await this.call('control.health', null, 10000))
      return
    } catch {
      if (this.controller.signal.aborted) throw Error('千牛连接已关闭')
    }
    await fs.mkdir(path.join(this.dataDir, 'qianniu-logs'), { recursive: true })
    const binary = path.join(this.runtimeDir, 'qnpy-service', 'qnpy-service.exe')
    await fs.access(binary)
    if (this.controller.signal.aborted) throw Error('千牛连接已关闭')
    this.requireAccess()
    // The vendor runtime has a test-send path; it must stay disabled for real stores.
    this.child = spawn(binary, [], {
      cwd: path.dirname(binary),
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        QNPY_SKIP_TEST_SEND: '1',
        QN_INJECTOR_EXE: path.join(this.runtimeDir, 'qn.exe'),
        YUNDUO_QIANNIU_EXE: 'C:/QN/AliWorkbench.exe',
        YUNDUO_LOG_DIR: path.join(this.dataDir, 'qianniu-logs'),
      },
    })
    let launchError = false
    this.child.once('error', () => {
      launchError = true
    })
    const deadline = Date.now() + 60000
    while (Date.now() < deadline) {
      if (this.controller.signal.aborted || launchError || this.child.exitCode !== null)
        throw Error('千牛本机服务启动失败，请核对运行时文件和端口')
      try {
        healthSchema.parse(await this.call('control.health', null, 10000))
        return
      } catch {
        await delay(1000)
      }
    }
    throw Error('千牛服务未就绪，请稍后重试连接')
  }

  async ensure() {
    this.requireAccess()
    if (this.controller.signal.aborted) throw Error('千牛连接已关闭')
    if (this.connected) return
    if (!this.starting)
      this.starting = this.initialize()
        .then(() => {
          this.connected = true
        })
        .finally(() => {
          this.starting = undefined
        })
    await this.starting
  }

  async accounts(): Promise<QianniuAccount[]> {
    const raw = z
      .object({ accounts: z.array(rawAccount).max(100) })
      .parse(await this.call('control.accounts', null, 15000))
    return raw.accounts.map((account) =>
      qianniuAccountSchema.parse({
        serviceId: account.serviceId || account.userName,
        name: account.name || account.userName || account.serviceId || '',
        mallId: String(account.storeId || account.shopId || ''),
        nativeReady: account.nativeReady,
        online: account.online ?? account.nativeReady,
      }),
    )
  }

  async connect() {
    await this.ensure()
    const accounts = await this.accounts()
    if (!accounts.some((account) => account.nativeReady && account.online)) {
      await this.call('control.launch', { exe: 'C:/QN/AliWorkbench.exe', forceNew: false }, 30000)
      // Login is done by the user in the real client, never with captured passwords.
      await this.call('control.openReception', { waitNew: false, timeoutSec: 3 }, 6000).catch(
        () => {},
      )
      await this.call('control.bindAccounts', {}, 6000).catch(() => {})
    }
    return this.accounts()
  }

  dispose() {
    this.controller.abort()
    this.client?.dispose()
    // Only stop the child started by this instance; attached services and 千牛 remain open.
    this.child?.kill()
    this.child = undefined
  }
}
