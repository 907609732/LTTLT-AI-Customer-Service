import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { BrowserWindow, Session, WebContents } from 'electron'
import { z } from 'zod'
import { jdDetailScript } from './page-fields'
import { approvedJdLocation, jdEditLocation, jdListScript, jdOnSaleListUrl, jdOnSaleLocation, jdShopHeaderScript } from './page-script'

const itemId = z.string().regex(/^\d{1,100}$/)
const link = z.string().max(8000)
const documentSchema = z.object({ started: z.number().finite() })
const shopNameSchema = z.object({ name: z.string().trim().min(1).max(60) })
const listItemSchema = z.object({
  itemId,
  title: z.string().trim().min(1).max(500),
  merchantCode: z.string().trim().max(200),
  editUrl: link.nullable(),
  expectedSkuCount: z.number().int().min(0).max(9999),
  images: z.array(link).max(1),
})
const listPageSchema = documentSchema.extend({
  page: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  last: z.boolean(),
  products: z.array(listItemSchema).max(1000),
})
const field = z.object({ name: z.string().min(1).max(200), value: z.string().min(1).max(1000) })
const detailSchema = z.object({
  itemId,
  title: z.string().trim().min(1).max(500),
  merchantCode: z.string().trim().max(200),
  description: z.string().max(20000),
  attributes: z.array(field).max(200),
  services: z.array(field).max(100),
  freightTemplate: z.string().max(500).nullable(),
  carousel: z.array(link).max(200),
  detailImages: z.array(link).max(500),
  videoUrls: z.array(link).max(100),
  skus: z.array(z.object({
    id: itemId,
    price: z.string().max(100).regex(/^\d+(?:\.\d+)?$/),
    specs: z.array(field).max(30),
    images: z.array(link).max(100),
  })).min(1).max(1000),
})
type ListItem = z.infer<typeof listItemSchema>
export type JdPageDetail = z.infer<typeof detailSchema>

/** 所选单件的修改页未完整读取；调用方须保留旧资料。 */
export class JdItemReadError extends Error {}

function navigationTarget(href: string) {
  // 只记录固定分类。京麦旧版入口的路径本身也可能含账号标识，不能只去掉查询参数。
  try {
    const url = new URL(href)
    if (url.origin === 'https://ware.shop.jd.com' && url.pathname.startsWith('/rest/shop/ware/publish3/'))
      return '京麦旧版修改入口'
    if (url.origin === 'https://wares-jdm.jd.com') {
      if (/^\/(popPublish|newPublish)\/?$/.test(url.pathname)) return '京麦修改页'
      if (url.pathname === '/ware/wareList') return '京麦商品列表'
      return '其他京麦商品管理页面'
    }
  } catch {
    return '无有效地址的页面'
  }
  return '非采集站点'
}

function bounded<T>(operation: () => Promise<T>, signal: AbortSignal, timeoutMs: number): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => finish(() => reject(signal.reason))
    const timer = setTimeout(() => finish(() => reject(Error('京麦页面读取超时'))), timeoutMs)
    function finish(settle: () => void) {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      settle()
    }
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve().then(() => {
      signal.throwIfAborted()
      return operation()
    }).then((value) => finish(() => resolve(value)), (error: unknown) => finish(() => reject(error)))
  })
}

export function createJdPageReader(
  getPage: (storeId: string) => WebContents | undefined,
  createReadWindow: (session: Session) => BrowserWindow,
) {
  type Owner = { page: WebContents; key: string; href: string; started: number; frameToken: string }
  type Catalog = { owner: Owner; products: Map<string, ListItem> }
  // 目录及修改入口只在本次手动后台窗口的寿命内有效，不是平台店铺 ID。
  const owners = new WeakMap<WebContents, Owner>()
  const catalogs = new WeakMap<WebContents, Catalog>()

  function assertOwner(storeId: string, owner: Owner, signal: AbortSignal) {
    signal.throwIfAborted()
    const { page } = owner
    if (page.isDestroyed() || getPage(storeId) !== page || owners.get(page) !== owner || page.getURL() !== owner.href || page.mainFrame.frameToken !== owner.frameToken)
      throw Error('京麦后台窗口或页面已变化，请重新读取商品目录')
  }

  async function evaluate(page: WebContents, script: string, signal: AbortSignal, timeoutMs: number, allowed: (url: string) => boolean) {
    signal.throwIfAborted()
    if (page.isDestroyed()) throw Error('京麦页面已关闭')
    const frame = page.mainFrame
    const href = frame.url
    const token = frame.frameToken
    const check = () => {
      signal.throwIfAborted()
      if (page.isDestroyed() || frame.detached || page.mainFrame !== frame || frame.frameToken !== token || frame.url !== href || page.getURL() !== href || !allowed(href))
        throw Error('京麦页面地址或文档已变化')
    }
    check()
    const value: unknown = await bounded(() => frame.executeJavaScript(script), signal, timeoutMs)
    check()
    return value
  }

  async function identity(storeId: string, report?: (text: string) => void, signal = new AbortController().signal) {
    const page = getPage(storeId)
    if (!page || page.isDestroyed()) throw Error('未打开本店的京麦商品列表')
    const href = page.getURL()
    const frameToken = page.mainFrame.frameToken
    if (!approvedJdLocation(href)) {
      report?.('当前页面不在认可的京麦商品管理站点；未读取页面内容')
      throw Error('请登录本店京麦后台并打开「商品列表」')
    }
    const result = documentSchema.safeParse(await evaluate(page, jdListScript('probe'), signal, 5000, approvedJdLocation))
    if (!result.success) {
      report?.('京麦商品列表尚未就绪；未读取店铺 ID 或商品数据')
      throw Error('请登录本店京麦后台并打开「商品列表」，等待列表加载完成')
    }
    let owner = owners.get(page)
    if (!owner || owner.href !== href || owner.started !== result.data.started || owner.frameToken !== frameToken) {
      owner = { page, href, frameToken, started: result.data.started, key: randomUUID() }
      owners.set(page, owner)
      catalogs.delete(page)
    }
    assertOwner(storeId, owner, signal)
    report?.('京麦商品列表已就绪；使用当前窗口的登录会话')
    return owner.key
  }

  async function ownerFor(storeId: string, expected: string, signal: AbortSignal) {
    if (await identity(storeId, undefined, signal) !== expected)
      throw Error('京麦后台窗口或页面已变化，请重新读取商品目录')
    const page = getPage(storeId)
    const owner = page && owners.get(page)
    if (!owner || owner.key !== expected) throw Error('当前京麦后台窗口已更换')
    return owner
  }

  async function isolated<T>(
    storeId: string,
    owner: Owner,
    signal: AbortSignal,
    startUrl: string,
    allowNavigation: (url: string) => boolean,
    read: (page: WebContents, check: () => void, signal: AbortSignal) => Promise<T>,
    detailId?: string,
  ) {
    assertOwner(storeId, owner, signal)
    if (!allowNavigation(startUrl)) throw Error('京麦页面目标未通过校验')
    const window = createReadWindow(owner.page.session)
    const page = window.webContents
    const controller = new AbortController()
    const stop = () => {
      controller.abort(Error('京麦采集已取消或后台窗口已关闭'))
      if (!window.isDestroyed()) window.destroy()
    }
    let blockedTarget: string | undefined
    let upgraded = false
    let httpsTarget: string | undefined
    const restart = Symbol('restart over HTTPS')
    const guard = (event: { url: string; isMainFrame: boolean; preventDefault(): void }) => {
      if (allowNavigation(event.url)) return
      event.preventDefault()
      if (!event.isMainFrame || blockedTarget) return
      if (detailId && !upgraded && !httpsTarget) {
        const target = URL.parse(event.url)
        // 京麦旧入口可能返回 HTTP 修改页；只重开同一商品已核验的 HTTPS 详情，不发送 HTTP 请求。
        if (target?.protocol === 'http:' && !target.port) {
          target.protocol = 'https:'
          if (jdEditLocation(target.href, detailId)) {
            httpsTarget = target.href
            return
          }
        }
      }
      blockedTarget = navigationTarget(event.url)
    }
    try {
      signal.addEventListener('abort', stop, { once: true })
      owner.page.once('destroyed', stop)
      page.on('will-navigate', guard)
      page.on('will-redirect', guard)
      page.setWindowOpenHandler(() => ({ action: 'deny' }))
      const check = () => {
        assertOwner(storeId, owner, controller.signal)
        if (blockedTarget) throw Error(`京麦页面跳转被拦截：目标为${blockedTarget}，未通过采集范围校验。`)
        if (httpsTarget) throw restart
      }
      const load = async (url: string) => {
        try {
          await bounded(() => window.loadURL(url), controller.signal, 25000)
        } catch (cause) {
          check()
          const browserError = cause instanceof Error
            ? /^ERR_[A-Z0-9_]+ \(-\d{1,5}\)(?=\s|$)/.exec(cause.message)?.[0]
            : undefined
          // 京麦修改页可在 HTTPS 文档提交后再加载同商品文档，此时首个 loadURL 会报中止。
          if (browserError === 'ERR_ABORTED (-3)' && detailId && jdEditLocation(page.getURL(), detailId)) return
          const reason = browserError ?? (cause instanceof Error && cause.message === '京麦页面读取超时' ? '等待页面加载超时' : '浏览器未能加载页面')
          throw Error(`京麦页面加载失败：入口为${navigationTarget(url)}；${reason}；未观察到主页面跳转被拦截。`)
        }
      }
      let url = startUrl
      for (;;) {
        try {
          check()
          await load(url)
          check()
          try {
            return await read(page, check, controller.signal)
          } finally {
            check()
          }
        } catch (cause) {
          if (cause !== restart || !httpsTarget) throw cause
          url = httpsTarget
          httpsTarget = undefined
          upgraded = true
        }
      }
    } finally {
      signal.removeEventListener('abort', stop)
      owner.page.removeListener('destroyed', stop)
      stop()
    }
  }

  /** 只读顶栏店名，供登录核验后命名店铺卡片；失败返回空串，不影响身份核验。 */
  async function shopName(storeId: string) {
    const page = getPage(storeId)
    if (!page || page.isDestroyed()) return ''
    const result = shopNameSchema.safeParse(
      await evaluate(page, jdShopHeaderScript(), new AbortController().signal, 3000, approvedJdLocation),
    )
    return result.success ? result.data.name : ''
  }

  async function list(storeId: string, sessionKey: string, signal: AbortSignal) {
    const owner = await ownerFor(storeId, sessionKey, signal)
    const { products, declared } = await isolated(storeId, owner, signal, jdOnSaleListUrl, jdOnSaleLocation, async (page, check, active) => {
      const products = new Map<string, ListItem>()
      let declared: number | undefined
      let started: number | undefined
      for (let index = 1; index <= 100; index++) {
        const deadline = Date.now() + 15000
        let current: z.infer<typeof listPageSchema> | undefined
        while (Date.now() < deadline) {
          check()
          const parsed = listPageSchema.safeParse(await evaluate(page, jdListScript('read'), active, 5000, jdOnSaleLocation))
          if (parsed.success && parsed.data.page === index && parsed.data.products.every((row) => !products.has(row.itemId))) {
            current = parsed.data
            break
          }
          await wait(150, undefined, { signal: active })
        }
        if (!current) throw Error(`京麦在售目录第 ${index} 页未加载或结构已变化`)
        declared ??= current.total
        started ??= current.started
        if (current.total !== declared || current.started !== started) throw Error('京麦目录范围或文档已变化，请重读')
        for (const row of current.products) {
          if (products.has(row.itemId)) throw Error('京麦目录返回重复商品编号，请重读')
          products.set(row.itemId, row)
        }
        if (products.size > declared || (!current.last && products.size === declared))
          throw Error('京麦列表总数与分页不一致')
        if (current.last || products.size >= 10000 || index === 100) break
        const moved = await evaluate(page, jdListScript(index), active, 5000, jdOnSaleLocation)
        if (!documentSchema.safeParse(moved).success) throw Error('未能切换到下一页京麦商品')
      }
      return { products, declared: declared ?? null }
    })
    assertOwner(storeId, owner, signal)
    if (await identity(storeId, undefined, signal) !== sessionKey) throw Error('京麦后台页面已更换')
    catalogs.set(owner.page, { owner, products })
    // 修改链接只供主进程打开临时窗口，不出现在预览或持久资料中。
    return { products: [...products.values()].map(({ editUrl: _edit, expectedSkuCount: _count, ...row }) => row), declared }
  }

  async function detail(storeId: string, sessionKey: string, id: string, signal: AbortSignal) {
    const owner = await ownerFor(storeId, sessionKey, signal)
    const catalog = catalogs.get(owner.page)
    const row = catalog?.owner === owner ? catalog.products.get(id) : undefined
    if (!row?.editUrl || !jdEditLocation(row.editUrl, id, true) || row.expectedSkuCount < 1)
      throw new JdItemReadError('列表未提供与所选商品匹配的修改入口或 SKU 数量')
    const result = await isolated(storeId, owner, signal, row.editUrl, (url) => jdEditLocation(url, id, true), async (page, check, active) => {
      const deadline = Date.now() + 40000
      const allowed = (url: string) => jdEditLocation(url, id)
      let raw: unknown
      while (Date.now() < deadline) {
        check()
        if (page.isLoadingMainFrame() || !allowed(page.getURL())) {
          await wait(150, undefined, { signal: active })
          continue
        }
        const { url, frameToken } = page.mainFrame
        try {
          raw = await evaluate(page, jdDetailScript(id, row.expectedSkuCount, deadline), active, Math.max(1000, deadline - Date.now() + 1000), allowed)
          break
        } catch (cause) {
          check()
          if (!allowed(page.getURL()) || (!page.isLoadingMainFrame() && page.mainFrame.frameToken === frameToken && page.mainFrame.url === url)) throw cause
        }
      }
      if (!allowed(page.getURL())) throw Error('京麦未进入对应商品的修改页，请检查登录状态')
      const parsed = detailSchema.safeParse(raw)
      if (!parsed.success || parsed.data.itemId !== id || parsed.data.skus.length !== row.expectedSkuCount || new Set(parsed.data.skus.map((sku) => sku.id)).size !== row.expectedSkuCount)
        throw new JdItemReadError('修改页未返回完整详情或 SKU 数量未核对')
      return parsed.data
    }, id)
    assertOwner(storeId, owner, signal)
    if (catalogs.get(owner.page) !== catalog || await identity(storeId, undefined, signal) !== sessionKey)
      throw Error('京麦后台窗口或目录已变化，请重新读取商品目录')
    return result
  }

  return { identity, list, detail, shopName }
}
