import { xianyuProductImageUrl } from '../xianyu/image-url'
import type { XianyuAdapter } from '../xianyu/adapter'
import type { XianyuCatalogPort } from '../knowledge/xianyu-catalog'
import { decodeProductImage } from '../product-image-response'

/** Only image URLs observed in this job's selected item detail are eligible for download. */
export function createXianyuKnowledgePort(
  adapterFor: (id: string) => XianyuAdapter | undefined,
  boundSellerFor: (id: string) => string | undefined,
): XianyuCatalogPort {
  const imageScopes = new WeakMap<
    AbortSignal,
    {
      storeId: string
      sellerId: string
      adapter: XianyuAdapter
      urls: Set<string>
    }
  >()
  function adapter(id: string) {
    const value = adapterFor(id)
    if (!value || value.authenticated() !== true) throw Error('请先打开并登录闲鱼店铺')
    return value
  }
  function checkSeller(id: string, current: XianyuAdapter, sellerId: string) {
    if (adapter(id) !== current) throw Error('闲鱼登录状态已改变，请重新读取')
    const bound = boundSellerFor(id)
    if (!/^\d+$/.test(sellerId) || (bound && /^\d+$/.test(bound) && bound !== sellerId))
      throw Error('闲鱼卖家身份已改变，请重新打开店铺')
  }
  return {
    available: (id) => adapterFor(id)?.authenticated() === true,
    async identity(id) {
      const current = adapter(id)
      const info = await current.identity()
      if (!info.authenticated || !info.mallId) throw Error('请先核对闲鱼店铺登录状态')
      checkSeller(id, current, info.mallId)
      return info.mallId
    },
    async read(id, signal) {
      const current = adapter(id)
      const result = await current.readOnSaleCatalog(signal)
      checkSeller(id, current, result.sellerId)
      return result
    },
    async detail(id, sellerId, productId, signal) {
      const current = adapter(id)
      checkSeller(id, current, sellerId)
      const detail = await current.readOnSaleDetail(sellerId, productId, signal)
      signal.throwIfAborted()
      checkSeller(id, current, detail.sellerId)
      if (detail.sellerId !== sellerId || detail.productId !== productId)
        throw Error('闲鱼商品详情与当前选择不符')
      imageScopes.set(signal, {
        storeId: id,
        sellerId,
        adapter: current,
        urls: new Set(detail.images),
      })
      return detail
    },
    async readImage({ identity, url, signal }) {
      const scope = imageScopes.get(signal)
      if (
        !scope ||
        scope.storeId !== identity.storeId ||
        scope.sellerId !== identity.platformStoreId ||
        !scope.urls.has(url)
      )
        throw Error('图片不属于当前闲鱼商品')
      checkSeller(scope.storeId, scope.adapter, scope.sellerId)
      const target = xianyuProductImageUrl(url)
      if (!target) throw Error('闲鱼商品图片来源不受支持')
      const page = scope.adapter._wc()
      if (!page || page.isDestroyed()) throw Error('闲鱼店铺窗口已关闭')
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(20000)])
      const response = await page.session.fetch(target, {
        credentials: 'omit',
        redirect: 'error',
        signal: deadline,
      })
      try {
        const image = await decodeProductImage(response, (reader) => reader.read())
        deadline.throwIfAborted()
        checkSeller(scope.storeId, scope.adapter, scope.sellerId)
        return image
      } finally {
        if (!response.bodyUsed) await response.body?.cancel().catch(() => undefined)
      }
    },
  }
}
