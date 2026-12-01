import type { QianniuAccount } from '../../src/shared/contracts/qianniu'
import { QIANNIU_PLATFORM_ID } from '../../src/shared/contracts/qianniu'
import { QianniuAdapter } from './adapter'
import { QianniuService } from './service'

interface Store {
  id: string
  platform: string
  customerServiceId?: string
  mallId?: string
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

/** Owns only Lingtu's attachment; the user's 千牛 window and login stay in the native client. */
export class QianniuIntegration {
  private currentService?: QianniuService
  private registry: Registry | undefined
  private adapters = new Map<string, QianniuAdapter>()

  constructor(
    private readonly projectDir: string,
    private readonly dataDir: string,
    private readonly requireAccess: () => void,
  ) {}
  get service() {
    return (this.currentService ??= new QianniuService(
      this.projectDir,
      this.dataDir,
      this.requireAccess,
    ))
  }
  adapter(store: Store) {
    if (!store.customerServiceId) throw Error('千牛店铺尚未绑定客服账号，请重新添加')
    let adapter = this.adapters.get(store.id)
    if (!adapter) {
      adapter = new QianniuAdapter(store.customerServiceId, this.service, store.mallId)
      this.adapters.set(store.id, adapter)
    }
    return adapter
  }
  bind(storeId: string, account: QianniuAccount) {
    this.requireAccess()
    if (!this.registry) throw Error('店铺服务尚未就绪')
    this.registry.update(storeId, {
      customerServiceId: account.serviceId,
      customerServiceName: account.serviceId,
      mallId: account.mallId,
      aiEnabled: false,
    })
  }
  isBound(serviceId: string) {
    return (
      this.registry
        ?.list()
        .some(
          (store) =>
            store.platform === QIANNIU_PLATFORM_ID && store.customerServiceId === serviceId,
        ) ?? false
    )
  }
  wrap(delegate: Manager, deps: Record<string, unknown>): Manager {
    this.registry = deps.registry as Registry
    const own = (id: string) => this.registry?.get(id)?.platform === QIANNIU_PLATFORM_ID
    const adapter = (id: string) => {
      const store = this.registry?.get(id)
      if (!store) throw Error('店铺不存在')
      return this.adapter(store)
    }
    return {
      stateOf: (id) =>
        own(id)
          ? (this.adapters.get(id)?.state() ?? { open: false, online: false })
          : delegate.stateOf?.(id),
      open: async (id) => {
        if (!own(id)) return delegate.open?.(id)
        await this.service.ensure()
        const target = adapter(id)
        const result = await target.ensure()
        if (!result.ok) throw Error(result.detail)
        target.setOpen(true)
      },
      close: (id) => {
        if (own(id)) this.adapters.get(id)?.setOpen(false)
        else delegate.close?.(id)
      },
      closeAll: () => {
        for (const target of this.adapters.values()) target.setOpen(false)
        delegate.closeAll?.()
      },
      restartClient: (id) => {
        if (own(id)) return this.service.connect()
        return delegate.restartClient?.(id)
      },
    }
  }
  dispose() {
    for (const adapter of this.adapters.values()) adapter.setOpen(false)
    this.adapters.clear()
    this.currentService?.dispose()
    this.currentService = undefined
  }
}
