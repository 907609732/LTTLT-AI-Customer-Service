import type {
  PlatformLearningIdentity,
  PlatformLearningPage,
  PlatformLearningProduct,
} from '../../src/shared/contracts/platform-learning'
import type { XianyuProductDetail } from '../xianyu/detail'
import type { PddProductCollectInput } from '../pdd-learning-provider'

export interface XianyuCatalogSnapshot {
  sellerId: string
  items: { productId: string; title: string }[]
  total: number | null
  complete: boolean
}

export interface XianyuCatalogPort {
  available(storeId: string): boolean
  identity(storeId: string): Promise<string>
  read(storeId: string, signal: AbortSignal): Promise<XianyuCatalogSnapshot>
  detail(
    storeId: string,
    sellerId: string,
    productId: string,
    signal: AbortSignal,
  ): Promise<XianyuProductDetail>
  readImage(input: {
    identity: PlatformLearningIdentity
    url: string
    signal: AbortSignal
  }): Promise<{ bytes: Uint8Array; mimeType: string }>
}

/** Convert verified seller-page observations to the common collector's directory and detail inputs. */
export function createXianyuCollectionProvider(port: XianyuCatalogPort) {
  return {
    async identity(storeId: string): Promise<PlatformLearningIdentity> {
      if (!port.available(storeId)) throw Error('请先打开并登录闲鱼店铺')
      const seller = await port.identity(storeId)
      if (!/^\d+$/.test(seller)) throw Error('闲鱼卖家身份未核实')
      return { storeId, platform: 'xianyu', accountId: seller, platformStoreId: seller }
    },
    async collectProducts(
      input: PddProductCollectInput,
    ): Promise<PlatformLearningPage<PlatformLearningProduct>> {
      const { identity, signal } = input
      signal.throwIfAborted()
      const base = { identity, nextCursor: null, exhausted: true }
      if (input.cursor) throw Error('闲鱼目录已变化，请重新读取')
      if (input.catalogOnly) {
        const snapshot = await port.read(identity.storeId, signal)
        signal.throwIfAborted()
        if (snapshot.sellerId !== identity.platformStoreId) throw Error('闲鱼卖家身份已变化')
        return {
          ...base,
          items: snapshot.items.map((row) => ({
            id: row.productId,
            title: row.title,
            description: '',
            specifications: '',
          })),
          total: snapshot.total ?? undefined,
          rangeComplete: snapshot.complete,
          scope: '本店在售商品',
          capturedAt: Date.now(),
        }
      }
      const ids = input.productIds
      if (!ids || ids.length !== 1) throw Error('请选择已核对的闲鱼商品')
      const detail = await port.detail(identity.storeId, identity.platformStoreId, ids[0]!, signal)
      signal.throwIfAborted()
      const url = new URL(detail.sourceUrl)
      if (
        detail.sellerId !== identity.platformStoreId ||
        detail.productId !== ids[0] ||
        url.origin !== 'https://www.goofish.com' ||
        url.pathname !== '/item' ||
        url.searchParams.get('id') !== ids[0]
      )
        throw Error('闲鱼商品或卖家身份与所选商品不匹配')
      const sourceUrl = 'https://www.goofish.com/item?id=' + encodeURIComponent(detail.productId)
      const images = [...new Set(detail.images)]
      return {
        ...base,
        rangeComplete: true,
        scope: '本店闲鱼商品详情页可见资料',
        capturedAt: detail.capturedAt,
        total: 1,
        items: [
          {
            id: detail.productId,
            title: detail.title,
            description: detail.description,
            specifications: '',
            sourceUrl,
            thumbnailUrl: images[0],
            platformDetail: {
              productId: detail.productId,
              title: detail.title,
              description: detail.description,
              attributes: detail.attributes,
              listingPrice: detail.price,
              merchantCode: '',
              skus: [],
              skuInventoryKnown: false,
              images,
              imageGroups: {
                carousel: images.map((url, index) => ({ url, position: index + 1 })),
                detail: [],
                sku: [],
              },
              capturedAt: detail.capturedAt,
              sourceUrl,
              detailStatus: detail.partialNote ? 'partial' : 'complete',
              detailNote: detail.partialNote ?? '已读取商品详情页可见资料',
            },
          },
        ],
      }
    },
    readProductImage: port.readImage,
  }
}
