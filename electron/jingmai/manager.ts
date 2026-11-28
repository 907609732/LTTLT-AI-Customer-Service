import { JingmaiAdapter } from './adapter'
import { JingmaiService, type JingmaiServiceOptions } from './service'
import type { JingmaiConnectResult } from './service'

/**
 * 京麦接入的宿主侧装配：一个服务实例（19995 + CDP + Cookie 桥）服务多个店铺适配器。
 * 店铺由用户显式打开，适配器只接管本店店号；其他店的咚咚消息不会进入本店 AI。
 */

interface Store {
  id: string
  platform: string
  storeName?: string
  mallId?: string
  customerServiceId?: string
  aiEnabled?: boolean
}

interface Registry {
  get(id: string): Store | null
  list(): Store[]
  update(id: string, patch: Record<string, unknown>): unknown
}

interface Manager {
  stateOf?(id: string): Record<string, unknown> | undefined
  open?(id: string): Promise<unknown> | unknown
  close?(id: string): void
  closeAll?(): void
  restartClient?(id: string): Promise<unknown> | unknown
}

export interface JingmaiAccount {
  venderId: string
  shopName: string
  waiterPin: string
}

export class JingmaiIntegration {
  readonly service: JingmaiService
  private registry: Registry | undefined
  private readonly adapters = new Map<string, JingmaiAdapter>()

  constructor(options: JingmaiServiceOptions) {
    this.service = new JingmaiService(options)
  }

  available(): boolean {
    return this.service.available()
  }

  adapter(store: Store): JingmaiAdapter {
    const mallId = String(store.mallId ?? '').trim()
    if (!/^\d+$/.test(mallId)) throw Error('京麦店铺尚未绑定数字店号，请重新添加店铺')
    let adapter = this.adapters.get(store.id)
    if (!adapter) {
      adapter = new JingmaiAdapter({ store: { ...store, mallId }, service: this.service })
      this.adapters.set(store.id, adapter)
    }
    return adapter
  }

  bind(storeId: string, account: JingmaiAccount): void {
    if (!this.registry) throw Error('店铺服务尚未就绪')
    this.registry.update(storeId, {
      mallId: account.venderId,
      storeName: account.shopName || account.venderId,
      customerServiceName: account.shopName || account.venderId,
      customerServiceId: account.waiterPin || account.venderId,
      aiEnabled: false,
    })
  }

  isBound(venderId: string): boolean {
    return (
      this.registry
        ?.list()
        .some((store) => store.platform === 'jingmai' && store.mallId === venderId) ?? false
    )
  }

  async connect(): Promise<JingmaiConnectResult> {
    // 添加店铺是用户显式动作：允许提权重启当前未注入的京麦实例。
    return this.service.connect({ launch: true, restart: true })
  }

  async status() {
    return this.service.status()
  }

  wrap(delegate: Manager, deps: Record<string, unknown>): Manager {
    this.registry = deps.registry as Registry
    const own = (id: string) => this.registry?.get(id)?.platform === 'jingmai'
    const store = (id: string) => {
      const row = this.registry?.get(id)
      if (!row) throw Error('店铺不存在')
      return row
    }
    return {
      stateOf: (id) =>
        own(id)
          ? (this.adapters.get(id)?.state() ?? {
              open: false,
              online: false,
              authenticated: null,
              awaitingClient: false,
              lastError: '',
            })
          : delegate.stateOf?.(id),
      open: async (id) => {
        if (!own(id)) return delegate.open?.(id)
        const adapter = this.adapter(store(id))
        // 打开店铺=显式接入：客户端未启动时允许通过注入器启动；登录态缺失则返回可操作错误。
        const result = await adapter.ensure()
        if (!result.ok) {
          adapter.setOpen(false)
          throw Error(result.detail)
        }
        adapter.setOpen(true)
        return null
      },
      close: (id) => {
        if (own(id)) this.adapters.get(id)?.setOpen(false)
        else delegate.close?.(id)
      },
      closeAll: () => {
        for (const adapter of this.adapters.values()) adapter.setOpen(false)
        delegate.closeAll?.()
      },
      restartClient: async (id) => {
        if (!own(id)) return delegate.restartClient?.(id)
        const row = store(id)
        const adapter = this.adapter(row)
        adapter.setOpen(false)
        await this.service.launchInjected()
        const result = await adapter.ensure()
        adapter.setOpen(result.ok)
        return result.ok ? { ok: true } : result
      },
    }
  }

  async dispose(): Promise<void> {
    for (const adapter of this.adapters.values()) adapter.dispose()
    this.adapters.clear()
    await this.service.dispose()
  }
}
