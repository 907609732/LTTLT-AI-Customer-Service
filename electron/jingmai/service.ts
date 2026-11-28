import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { verifiedJingmaiAccountCenterPath } from '../jingmai-client'
import { JingmaiQueue } from './queue'
import { JingmaiReceiver } from './receiver'
import type { JingmaiAssembledPush } from './protocol'
import { findJingmaiShop, queryJingmaiProducts } from './sff'
import type { JingmaiProductPage, JingmaiShopAccount } from './sff'
import {
  CdpConnection,
  discoverTargets,
  processIdsNamed,
  silentLogger,
  workbenchProcessIds,
  type JingmaiLogger,
  type JingmaiTarget,
  type JingmaiTargetKind,
} from './workbench'
import { ensureJingmaiWebCookies } from './cookies'
import type { JingmaiCookieBridgeResult } from './cookies'

const runFile = promisify(execFile)

/**
 * 京麦运行服务：19995 接收、工作台/CDP 发现、Cookie 桥、页面桥发送和只读业务查询。
 *
 * 与云朵客服互斥（19995 只能有一个监听者）。京麦工作台由注入器启动时才带 JmMsg.dll；
 * 本服务不结束用户进程，也不在未确认注入的情况下猜测 CDP 端口。
 */

const INJECTOR_NAME = 'Inject.exe'
const DLL_NAME = 'JmMsg.dll'
const KNOWN_HASHES: Record<string, string> = {
  [INJECTOR_NAME]: 'bfa7f72dd0e5f95d0dc46a4a344c241846ab6b6290acee7d1956deb62fdc8599',
  [DLL_NAME]: '0805ca1015f4da74d5c9ca58bbe367011dcbcc1e14067deec3b013e577a15424',
}
const LOGIN_TTL_MS = 30_000

export interface JingmaiComponentStatus {
  available: boolean
  componentDir: string
  installDir: string
  injector: boolean
  dll: boolean
  installed: boolean
  hashes: Record<string, string>
  hashesMatch: boolean
  versions: string[]
}

export interface JingmaiPageState {
  pid: number
  kind: JingmaiTargetKind
  url: string
  cdp: CdpConnection
}

export interface JingmaiConnectResult {
  ok: boolean
  authenticated: boolean
  processId: number
  venderId: string
  shopName: string
  shopKind: JingmaiShopAccount['shopKind']
  waiterPin: string
  cookieNames: string[]
  bridged: boolean
  bridgedProfiles: number
  detail: string
}

export interface JingmaiSendResult {
  ok: boolean
  waiter: string
  venderId: string
  error: string
}

interface CachedLogin {
  at: number
  cookieMap: Record<string, string>
  bridge: JingmaiCookieBridgeResult
}

export interface JingmaiServiceOptions {
  projectDir: string
  dataDir: string
  logger?: JingmaiLogger
  port?: number
  componentDir?: string
  installDir?: string
  now?: () => number
  /** 测试注入：替换工作台进程查询与注入式启动。 */
  listWorkbenches?: () => Promise<number[]>
  launch?: () => Promise<void>
  createPage?: (pid: number) => Promise<JingmaiPageState>
}

export class JingmaiService {
  readonly receiver: JingmaiReceiver
  readonly #projectDir: string
  readonly #logger: JingmaiLogger
  readonly #now: () => number
  readonly #componentDir: string
  readonly #installDir: string
  readonly #listWorkbenches: () => Promise<number[]>
  readonly #createPage: ((pid: number) => Promise<JingmaiPageState>) | undefined
  readonly #launchOverride: (() => Promise<void>) | undefined
  readonly #queues = new Map<string, JingmaiQueue>()
  readonly #watched = new Set<string>()
  readonly #logins = new Map<number, CachedLogin>()
  readonly #pages = new Map<number, JingmaiPageState>()
  readonly #shops = new Map<number, JingmaiShopAccount & { waiterPin: string }>()
  readonly #pidByVender = new Map<string, number>()
  readonly #injectedShellPids = new Set<number>()
  #injectedAt = 0
  #disposed = false
  #starting: Promise<void> | undefined

  constructor(options: JingmaiServiceOptions) {
    this.#projectDir = options.projectDir
    this.#logger = options.logger ?? silentLogger
    this.#now = options.now ?? Date.now
    this.#componentDir =
      options.componentDir ?? process.env.LINGTU_JINGMAI_COMPONENT_DIR ?? 'C:\\JM'
    this.#installDir =
      options.installDir ?? path.join(`${process.env.SystemDrive || 'C:'}\\`, 'JMWorkStation')
    this.#listWorkbenches = options.listWorkbenches ?? workbenchProcessIds
    this.#createPage = options.createPage
    this.#launchOverride = options.launch
    this.receiver = new JingmaiReceiver({
      port: options.port,
      logger: this.#logger,
      now: this.#now,
    })
    this.receiver.onAssembled((push) => this.#ingest(push))
    this.receiver.onBind((pid) => this.#logger.info(`京麦工作台 ${pid} 已接入`))
  }

  get projectDir(): string {
    return this.#projectDir
  }

  available(): boolean {
    if (process.platform !== 'win32') return false
    return (
      existsSync(path.join(this.#componentDir, INJECTOR_NAME)) &&
      existsSync(path.join(this.#componentDir, DLL_NAME)) &&
      existsSync(this.#installDir)
    )
  }

  async componentStatus(): Promise<JingmaiComponentStatus> {
    const hashes: Record<string, string> = {}
    for (const name of [INJECTOR_NAME, DLL_NAME]) {
      const file = path.join(this.#componentDir, name)
      try {
        hashes[name] = createHash('sha256')
          .update(await readFile(file))
          .digest('hex')
      } catch {
        hashes[name] = ''
      }
    }
    const versions = await readdir(this.#installDir, { withFileTypes: true })
      .then((entries) =>
        entries
          .filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+){3}$/.test(entry.name))
          .map((entry) => entry.name)
          .sort((left, right) => right.localeCompare(left, 'en', { numeric: true })),
      )
      .catch(() => [])
    const injector = existsSync(path.join(this.#componentDir, INJECTOR_NAME))
    const dll = existsSync(path.join(this.#componentDir, DLL_NAME))
    const installed =
      versions.length > 0 || existsSync(path.join(this.#installDir, 'JMWorkStation.exe'))
    return {
      available: process.platform === 'win32' && injector && dll && installed,
      componentDir: this.#componentDir,
      installDir: this.#installDir,
      injector,
      dll,
      installed,
      hashes,
      hashesMatch:
        hashes[INJECTOR_NAME] === KNOWN_HASHES[INJECTOR_NAME] &&
        hashes[DLL_NAME] === KNOWN_HASHES[DLL_NAME],
      versions,
    }
  }

  queueFor(venderId: string): JingmaiQueue {
    const key = String(venderId || '').trim()
    if (!key) throw new Error('京麦店铺尚未绑定数字店号')
    let queue = this.#queues.get(key)
    if (!queue) {
      queue = new JingmaiQueue({ now: this.#now })
      this.#queues.set(key, queue)
    }
    this.#watched.add(key)
    return queue
  }

  unwatch(venderId: string): void {
    this.#watched.delete(String(venderId || '').trim())
  }

  async startReceiver(): Promise<void> {
    if (this.#disposed) throw new Error('京麦服务已关闭')
    if (!this.#starting)
      this.#starting = this.receiver
        .start()
        .catch((error) => {
          this.#logger.warn(`京麦接收服务未启动：${error instanceof Error ? error.message : error}`)
          throw error
        })
        .finally(() => {
          this.#starting = undefined
        })
    return this.#starting
  }

  /** 找到可作为接入对象的工作台：DLL 必须绑定在工作台进程，而不是主外壳。 */
  async ensureWorkbench(
    options: { launch?: boolean; restart?: boolean; venderId?: string } = {},
  ): Promise<number> {
    await this.startReceiver()
    const mapped = options.venderId ? this.#pidByVender.get(options.venderId) : undefined
    const bound = this.receiver.processIds
    const workbenches = await this.#listWorkbenches()
    if (mapped && bound.includes(mapped) && workbenches.includes(mapped)) return mapped
    const boundWorkbenches = workbenches.filter((pid) => bound.includes(pid))
    if (boundWorkbenches.length === 1) return boundWorkbenches[0]
    if (boundWorkbenches.length > 1)
      throw new Error('检测到多个京麦工作台，请只保留一个咚咚接待窗口后重试')

    const shells = await processIdsNamed(['JMWorkStation', 'JMAccountCenter'])
    const injected = this.#isInjected(shells)
    if (workbenches.length || shells.length) {
      // 已注入的客户端在桥重启后数秒内重连；先给一个短窗口，避免把「正在重连」判成未注入。
      const reconnect = Date.now() + 8_000
      while (Date.now() < reconnect) {
        const pids = this.receiver.processIds
        const current = await this.#listWorkbenches()
        const hit = current.filter((pid) => pids.includes(pid))
        if (hit.length === 1) return hit[0]
        if (hit.length > 1) throw new Error('检测到多个京麦工作台，请只保留一个咚咚接待窗口')
        await delay(500)
      }
      // CDP 端口只在 DLL 成功 hook cef_initialize 后开放；能连上就说明该工作台已注入。
      // 此时即使 DLL 还没重新连上 19995，也可以先用 CDP 完成登录态/店铺读取。
      const cdpOpen: number[] = []
      for (const pid of workbenches) {
        try {
          if ((await discoverTargets(pid, { timeoutMs: 1_000 })).length) cdpOpen.push(pid)
        } catch {
          /* 未注入或仍在启动 */
        }
      }
      if (cdpOpen.length === 1) return cdpOpen[0]
      if (cdpOpen.length > 1)
        throw new Error('检测到多个已注入的京麦工作台，请只保留一个咚咚接待窗口')
      if (injected) {
        // 已由本程序注入主外壳：DLL 会接管后续启动的咚咚工作台，等待绑定即可。
        const settle = Date.now() + 15_000
        while (Date.now() < settle) {
          const pids = this.receiver.processIds
          const current = await this.#listWorkbenches()
          const hit = current.filter((pid) => pids.includes(pid))
          if (hit.length === 1) return hit[0]
          if (hit.length > 1) throw new Error('检测到多个京麦工作台，请只保留一个咚咚接待窗口')
          await delay(500)
        }
        throw new Error('京麦已启动，请完成登录并打开咚咚接待后再点「连接京麦店铺」')
      }
      if (!options.restart)
        throw new Error(
          '京麦已在运行但未注入接入组件。请在「添加店铺 → 京麦店铺」点「连接京麦店铺」重启京麦（会请求管理员权限），或手动完全退出京麦后重试。',
        )
      await this.launchInjected({ restart: true })
    } else {
      if (!options.launch) throw new Error('请先打开京麦客户端并登录咚咚接待')
      await this.launchInjected()
    }
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      if (this.#disposed) throw new Error('京麦服务已关闭')
      const pids = this.receiver.processIds
      const current = await this.#listWorkbenches()
      const hit = current.filter((pid) => pids.includes(pid))
      if (hit.length === 1) return hit[0]
      if (hit.length > 1) throw new Error('检测到多个京麦工作台，请只保留一个咚咚接待窗口')
      await delay(500)
    }
    throw new Error('京麦已启动，请完成登录并打开咚咚接待后再点「连接京麦店铺」')
  }

  /**
   * 用管理员权限运行本机 Inject，把 JmMsg.dll 注入京麦主外壳。
   * DLL 自身负责创建/接管咚咚工作台并 hook cef_initialize；单独启动工作台会被京麦拒绝。
   * restart=true 时先关闭当前未注入的京麦窗口，再以注入方式重启。
   */
  async launchInjected(options: { restart?: boolean } = {}): Promise<void> {
    if (this.#launchOverride) {
      await this.#launchOverride()
      this.#injectedAt = this.#now()
      return
    }
    if (process.platform !== 'win32') throw new Error('京麦接入只支持 Windows 桌面版')
    const injector = path.join(this.#componentDir, INJECTOR_NAME)
    const dll = path.join(this.#componentDir, DLL_NAME)
    if (!existsSync(injector) || !existsSync(dll))
      throw new Error('未找到京麦接入组件（C:\\JM\\Inject.exe 与 JmMsg.dll）')
    const shells = await processIdsNamed(['JMWorkStation', 'JMAccountCenter'])
    if (!options.restart) {
      if ((await this.#listWorkbenches()).length)
        throw new Error('京麦咚咚工作台已在运行但未注入；请退出京麦后重新连接')
      if (shells.length) {
        if (this.#isInjected(shells)) return
        throw new Error('京麦已在运行但未注入接入组件；请退出京麦后重新连接')
      }
    } else if (this.#isInjected(shells)) {
      return
    }
    const target = await verifiedJingmaiAccountCenterPath(this.#installDir)
    this.#injectedShellPids.clear()
    await runElevatedInjector({ injector, target, dll, cwd: this.#componentDir })
    this.#injectedAt = this.#now()
    // 记录被注入的外壳 PID：外壳被用户重启后不能沿用旧的注入事实。
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const pids = await processIdsNamed(['JMWorkStation'])
      if (pids.length) {
        for (const pid of pids) this.#injectedShellPids.add(pid)
        break
      }
      await delay(500)
    }
    this.#logger.info('已请求以管理员权限启动京麦并注入接入组件')
  }

  #isInjected(shells: number[]): boolean {
    if (!this.#injectedAt) return false
    if (this.#injectedShellPids.size) {
      const alive = shells.some((pid) => this.#injectedShellPids.has(pid))
      if (!alive) {
        this.#injectedAt = 0
        this.#injectedShellPids.clear()
        return false
      }
      return true
    }
    // 外壳启动较慢时没有拿到 PID，只在本进程会话内短期信任本次注入。
    return this.#now() - this.#injectedAt < 15 * 60_000
  }

  async pageFor(pid: number): Promise<JingmaiPageState> {
    const cached = this.#pages.get(pid)
    if (cached && !cached.cdp.closed) return cached
    if (cached) this.#pages.delete(pid)
    const page = this.#createPage ? await this.#createPage(pid) : await this.#openPage(pid)
    this.#pages.set(pid, page)
    return page
  }

  async #openPage(pid: number): Promise<JingmaiPageState> {
    // 工作台进程刚启动时调试端口先出现、接待页随后才加载；等待一小段窗口而不是立即失败。
    const deadline = Date.now() + 30_000
    for (;;) {
      const targets = await discoverTargets(pid)
      const page = pickPage(targets)
      if (page) {
        const cdp = new CdpConnection(page.webSocketDebuggerUrl)
        return { pid, kind: page.kind, url: page.url, cdp }
      }
      if (Date.now() >= deadline)
        throw new Error('未找到京麦接待页或聊天页，请在京麦打开咚咚接待工作台后重试')
      await delay(500)
    }
  }

  async pageCapabilities(pid: number): Promise<Record<string, unknown>> {
    const page = await this.pageFor(pid)
    const value = await this.#evaluate(page, CAPABILITY_EXPRESSION)
    return typeof value === 'string' ? (parseRecord(value) ?? {}) : {}
  }

  async ensureLogin(pid: number): Promise<JingmaiCookieBridgeResult> {
    const cached = this.#logins.get(pid)
    if (cached && this.#now() - cached.at < LOGIN_TTL_MS && !cached.bridge.missing.length)
      return cached.bridge
    const page = await this.pageFor(pid)
    await page.cdp.command('Network.enable', {})
    const bridge = await ensureJingmaiWebCookies(page.cdp)
    this.#logins.set(pid, { at: this.#now(), cookieMap: bridge.cookieMap, bridge })
    return bridge
  }

  async connect(
    options: { launch?: boolean; restart?: boolean } = {},
  ): Promise<JingmaiConnectResult> {
    await this.startReceiver()
    const pid = await this.ensureWorkbench({
      launch: options.launch === true,
      restart: options.restart === true,
    })
    const page = await this.pageFor(pid)
    const capabilities = await this.#evaluate(page, CAPABILITY_EXPRESSION)
    const capability = (typeof capabilities === 'string' ? parseRecord(capabilities) : {}) ?? {}
    const bridge = await this.ensureLogin(pid)
    if (bridge.missing.length)
      return {
        ok: false,
        authenticated: false,
        processId: pid,
        venderId: '',
        shopName: '',
        shopKind: 'unknown',
        waiterPin: '',
        cookieNames: bridge.names,
        bridged: bridge.bridged,
        bridgedProfiles: bridge.profiles,
        detail: bridge.error || '京麦登录态不完整，请重新登录京麦',
      }
    if (capability.request !== true)
      return {
        ok: false,
        authenticated: false,
        processId: pid,
        venderId: '',
        shopName: '',
        shopKind: 'unknown',
        waiterPin: '',
        cookieNames: bridge.names,
        bridged: bridge.bridged,
        bridgedProfiles: bridge.profiles,
        detail: '京麦接待页尚未加载完成，请打开咚咚接待窗口后重试',
      }
    const shop = await findJingmaiShop(bridge.cookieMap, {
      projectDir: this.#projectDir,
      timeoutMs: 20_000,
    })
    if (!shop.account)
      return {
        ok: false,
        authenticated: true,
        processId: pid,
        venderId: '',
        shopName: '',
        shopKind: 'unknown',
        waiterPin: typeof capability.waiter === 'string' ? capability.waiter : '',
        cookieNames: bridge.names,
        bridged: bridge.bridged,
        bridgedProfiles: bridge.profiles,
        detail: shop.error || '无法读取京麦店铺信息',
      }
    const waiterPin =
      (typeof capability.waiter === 'string' && capability.waiter.trim()) ||
      this.receiver.sellerPinFor(pid)
    this.#rememberShop(pid, shop.account, waiterPin)
    return {
      ok: true,
      authenticated: true,
      processId: pid,
      venderId: shop.account.venderId,
      shopName: shop.account.shopName,
      shopKind: shop.account.shopKind,
      waiterPin,
      cookieNames: bridge.names,
      bridged: bridge.bridged,
      bridgedProfiles: bridge.profiles,
      detail: '',
    }
  }

  async identityFor(pid: number, venderId: string): Promise<JingmaiConnectResult> {
    const cached = this.#shops.get(pid)
    if (cached && cached.venderId === venderId) {
      const bridge = this.#logins.get(pid)
      return {
        ok: true,
        authenticated: true,
        processId: pid,
        venderId: cached.venderId,
        shopName: cached.shopName,
        shopKind: cached.shopKind,
        waiterPin: cached.waiterPin,
        cookieNames: bridge?.bridge.names ?? [],
        bridged: false,
        bridgedProfiles: 0,
        detail: '',
      }
    }
    return this.connect()
  }

  async sendText(input: {
    venderId: string
    buyerPin: string
    text: string
    waiter?: string
  }): Promise<JingmaiSendResult> {
    const venderId = String(input.venderId ?? '').trim()
    if (!/^\d+$/.test(venderId))
      return { ok: false, waiter: '', venderId, error: 'vender_must_be_numeric' }
    const pid = await this.ensureWorkbench({ venderId })
    const page = await this.pageFor(pid)
    const expression = sendExpression({
      buyerPin: input.buyerPin,
      venderId,
      text: input.text,
      waiter: input.waiter ?? '',
    })
    let value: unknown
    try {
      value = await this.#evaluate(page, expression, false, false)
    } catch (error) {
      // 已提交到调试端口但没拿到结果：标记为未知，调用方不得自动重发。
      return {
        ok: false,
        waiter: '',
        venderId,
        error: `send_result_unknown:${error instanceof Error ? error.message : String(error)}`,
      }
    }
    const result = typeof value === 'string' ? parseRecord(value) : null
    if (!result) return { ok: false, waiter: '', venderId, error: '京麦页面桥没有返回结果' }
    return {
      ok: result.ok === true,
      waiter: typeof result.waiter === 'string' ? result.waiter : '',
      venderId,
      error: typeof result.error === 'string' ? result.error : '',
    }
  }

  async focusConversation(input: {
    venderId: string
    buyerPin: string
  }): Promise<{ ok: boolean; error: string }> {
    const venderId = String(input.venderId ?? '').trim()
    if (!/^\d+$/.test(venderId)) return { ok: false, error: 'vender_must_be_numeric' }
    const pid = await this.ensureWorkbench({ venderId })
    const page = await this.pageFor(pid)
    const value = await this.#evaluate(
      page,
      `(function(){
        try {
          if (!window.JOnlineClientPluginApp || typeof JOnlineClientPluginApp.RequestDataByTypeEx !== 'function')
            return JSON.stringify({ ok: false, error: 'bridge_missing' });
          JOnlineClientPluginApp.RequestDataByTypeEx('101','RequestSwitchSession',{
            pin: ${JSON.stringify(String(input.buyerPin))},
            appid: 'im.customer',
            venderId: ${JSON.stringify(venderId)}
          });
          return JSON.stringify({ ok: true, error: '' });
        } catch (error) {
          return JSON.stringify({ ok: false, error: String((error && error.message) || error) });
        }
      })()`,
    )
    const result = typeof value === 'string' ? parseRecord(value) : null
    return {
      ok: result?.ok === true,
      error: typeof result?.error === 'string' ? result.error : '京麦切会话未返回结果',
    }
  }

  /** 接待页订单能力；返回空数组可能是页面未就绪，不能据此判断买家没有订单。 */
  async buyerOrders(
    pid: number,
    buyerPin: string,
  ): Promise<{ ok: boolean; orders: Record<string, unknown>[]; error: string }> {
    const page = await this.pageFor(pid)
    const value = await this.#evaluate(
      page,
      `(async function(){
        for (let attempt = 0; attempt < 8; attempt++) {
          if (typeof window.getCustomerOrders === 'function') {
            try {
              const rows = await window.getCustomerOrders(${JSON.stringify(buyerPin)}, 0);
              if (Array.isArray(rows)) return JSON.stringify({ ok: true, orders: rows.slice(0, 50), error: '' });
            } catch (error) { /* 页面未就绪 */ }
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        return JSON.stringify({ ok: false, orders: [], error: 'orders_not_ready' });
      })()`,
      true,
    )
    const result = typeof value === 'string' ? parseRecord(value) : null
    const orders = Array.isArray(result?.orders)
      ? result.orders.filter(
          (row): row is Record<string, unknown> => typeof row === 'object' && row !== null,
        )
      : []
    return {
      ok: result?.ok === true,
      orders,
      error: typeof result?.error === 'string' ? result.error : '京麦订单接口未返回结果',
    }
  }

  async products(
    input: { keyword?: string; page?: number; size?: number } = {},
  ): Promise<JingmaiProductPage & { venderId: string }> {
    const pid = await this.ensureWorkbench({})
    const bridge = await this.ensureLogin(pid)
    if (bridge.missing.length)
      return {
        ok: false,
        rows: [],
        total: 0,
        code: 0,
        error: bridge.error || '京麦登录态不完整，无法查询商品',
        venderId: '',
      }
    const page = await queryJingmaiProducts(bridge.cookieMap, {
      ...input,
      projectDir: this.#projectDir,
    })
    const shop = this.#shops.get(pid)
    return { ...page, venderId: shop?.venderId ?? '' }
  }

  async status(): Promise<{
    receiver: ReturnType<JingmaiReceiver['status']>
    shops: (JingmaiShopAccount & { waiterPin: string; processId: number })[]
    logins: { processId: number; names: string[]; missing: string[] }[]
  }> {
    return {
      receiver: this.receiver.status(),
      shops: [...this.#shops.entries()].map(([processId, shop]) => ({ ...shop, processId })),
      logins: [...this.#logins.entries()].map(([processId, login]) => ({
        processId,
        names: login.bridge.names,
        missing: login.bridge.missing,
      })),
    }
  }

  /** 适配器用：把已确认的店铺身份注册到店号 → 工作台路由表。 */
  rememberShop(pid: number, shop: JingmaiShopAccount, waiterPin: string): void {
    this.#rememberShop(pid, shop, waiterPin)
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    for (const page of this.#pages.values()) page.cdp.close()
    this.#pages.clear()
    for (const queue of this.#queues.values()) queue.clear()
    this.#queues.clear()
    this.#logins.clear()
    this.#shops.clear()
    this.#pidByVender.clear()
    await this.receiver.stop()
  }

  #rememberShop(pid: number, shop: JingmaiShopAccount, waiterPin: string): void {
    this.#shops.set(pid, { ...shop, waiterPin })
    this.#pidByVender.set(shop.venderId, pid)
  }

  async #evaluate(
    page: JingmaiPageState,
    expression: string,
    awaitPromise = false,
    retry = true,
  ): Promise<unknown> {
    try {
      return await page.cdp.evaluate(expression, { awaitPromise })
    } catch (error) {
      // 发送一旦提交就不能重放：结果未知时交回上层标记 send_unconfirmed，绝不自动重发。
      if (!retry) throw error
      // 页面重载/工作台重启后旧连接会失效；丢弃缓存并按 PID 重新发现一次。
      page.cdp.close()
      this.#pages.delete(page.pid)
      const fresh = await this.pageFor(page.pid)
      return fresh.cdp.evaluate(expression, { awaitPromise })
    }
  }

  #ingest(push: JingmaiAssembledPush): void {
    if (!push.venderId) {
      if (push.body) this.#logger.debug(`京麦消息缺少数字店号，已忽略（${push.sessionId}）`)
      return
    }
    if (!this.#watched.has(push.venderId)) return
    const queue = this.queueFor(push.venderId)
    if (push.pushType === 'onSendMessage') {
      const result = queue.ingestSeller({
        buyerPin: push.buyerPin,
        venderId: push.venderId,
        msgId: push.msgId,
        body: push.body,
        ts: push.timestamp,
      })
      if (result.kind === 'merchant-message')
        this.#logger.info(`京麦检测到人工/其他端回复（${push.venderId}）`)
      return
    }
    if (push.pushType !== 'onRecvMessage' && push.pushType !== 'onRecvNotifyMessage') return
    if (!push.body) return
    queue.ingestBuyer({
      sessionId: push.sessionId,
      buyerPin: push.buyerPin,
      venderId: push.venderId,
      msgId: push.msgId,
      body: push.body,
      ts: push.timestamp,
    })
  }
}

/**
 * 京麦主外壳要求管理员权限；普通进程直接 CreateProcess 会 EACCES。
 * 用 ShellExecute 的 RunAs 启动本机 Inject，再由已提权的 Inject 启动外壳并加载 DLL。
 */
async function runElevatedInjector(input: {
  injector: string
  target: string
  dll: string
  cwd: string
}): Promise<void> {
  const powershell = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const quote = (value: string) => `'${value.replace(/'/g, "''")}'`
  // 这段在管理员 PowerShell 内执行：先关闭未注入的京麦 UI（不动 JMCoreService 等服务），
  // 再由已提权的 Inject 启动主外壳并加载 DLL。普通权限的 PowerShell 杀不掉京麦。
  const inner = `
    $ErrorActionPreference = 'Stop'
    $names = 'jdm_dd_workbench','JMWorkStation','JMAccountCenter','JMControlCenter','JMCefSubProcess'
    Get-Process -Name $names -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 1500
    Start-Process -FilePath ${quote(input.injector)} -ArgumentList ${quote(input.target)},${quote(input.dll)} -WorkingDirectory ${quote(input.cwd)}
    [Console]::Write('injected')
  `
  const innerEncoded = Buffer.from(inner, 'utf16le').toString('base64')
  const outer = `
    $ErrorActionPreference = 'Stop'
    $arguments = @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand',$env:LINGTU_JINGMAI_INNER)
    $process = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe') -ArgumentList $arguments -Verb RunAs -PassThru -WindowStyle Hidden
    [Console]::Write([string]$process.Id)
  `
  const encoded = Buffer.from(outer, 'utf16le').toString('base64')
  try {
    await runFile(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      env: { ...process.env, LINGTU_JINGMAI_INNER: innerEncoded },
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 4096,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(
      `启动京麦接入需要管理员确认，请在 Windows 提权提示中允许后重试（${message.slice(0, 120)}）`,
    )
  }
}

function pickPage(targets: JingmaiTarget[]): JingmaiTarget | null {
  return (
    targets.find((target) => target.kind === 'reception') ??
    targets.find((target) => target.kind === 'chat') ??
    null
  )
}

function parseRecord(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const CAPABILITY_EXPRESSION = `JSON.stringify((function(){
    var app = window.JOnlineClientPluginApp;
    var waiter = '';
    try { waiter = String((window.sessionStorage && sessionStorage.waiter) || (window.session && window.session.pin) || ''); } catch (error) {}
    return {
      bridge: typeof app !== 'undefined',
      request: !!(app && typeof app.RequestDataByTypeEx === 'function'),
      searchProduct: typeof window.searchProduct === 'function',
      orders: typeof window.getCustomerOrders === 'function',
      user: typeof window.getCurrentUser === 'function',
      injected: window.__yunduo_dd_im === 1,
      waiter: waiter
    };
  })())`

function sendExpression(input: {
  buyerPin: string
  venderId: string
  text: string
  waiter: string
}): string {
  return `(function(){
    var buyer = ${JSON.stringify(String(input.buyerPin))};
    var venderId = ${JSON.stringify(String(input.venderId))};
    var text = ${JSON.stringify(String(input.text))};
    var expectWaiter = ${JSON.stringify(String(input.waiter))};
    if (!/^\\d+$/.test(venderId)) return JSON.stringify({ ok: false, error: 'vender_must_be_numeric', waiter: '' });
    if (!buyer) return JSON.stringify({ ok: false, error: 'buyer_pin_missing', waiter: '' });
    var pageWaiter = '';
    try { pageWaiter = String((window.sessionStorage && sessionStorage.waiter) || (window.session && window.session.pin) || ''); } catch (error) {}
    if (expectWaiter && pageWaiter && pageWaiter.toLowerCase() !== expectWaiter.toLowerCase())
      return JSON.stringify({ ok: false, error: 'waiter_mismatch:' + pageWaiter, waiter: pageWaiter });
    var pin = pageWaiter || expectWaiter;
    if (!pin) return JSON.stringify({ ok: false, error: 'waiter_missing', waiter: '' });
    var app = window.JOnlineClientPluginApp;
    if (!app || typeof app.RequestDataByTypeEx !== 'function')
      return JSON.stringify({ ok: false, error: 'bridge_missing', waiter: pin });
    var envelope = {
      id: '%id%', aid: '%aid%',
      from: { app: 'im.waiter', clientType: 'pc', pin: pin },
      to: { app: 'im.customer', clientType: '', pin: buyer },
      body: { content: text, type: 'text' },
      type: 'chat_message', ver: '4.2', timestamp: Date.now()
    };
    try {
      app.RequestDataByTypeEx('101', 'RequestSendRawMsg', {
        askType: 'o2o', isCallWaiter: 'false', isShow: 'false',
        msg: JSON.stringify(envelope), source: '101_客服助手_RequestSendMsg', venderId: venderId
      });
      return JSON.stringify({ ok: true, error: '', waiter: pin });
    } catch (error) {
      return JSON.stringify({ ok: false, error: String((error && error.message) || error), waiter: pin });
    }
  })()`
}
