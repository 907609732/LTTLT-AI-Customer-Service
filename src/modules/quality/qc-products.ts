import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { useProductService } from '@/modules/shops'
import { useRuntimeStore } from '@/shared/state/runtime'
import type { Conversation } from '@/shared/contracts/backend'
import type { ReplyProduct, ModelTrace, ReplyReview } from '@/shared/contracts/review'
import { describeMessageLink } from '@/shared/ui/message-link'

type Message = Conversation['messages'][number]
type ProductIndex = Map<string, { at: number; product: ReplyProduct }[]>
const buyerKey = (shop: string, uid: string) => JSON.stringify([shop, uid])

export function buildQcProductIndex(review: {
  traces: ModelTrace[]
  replies: ReplyReview[]
}): ProductIndex {
  const index: ProductIndex = new Map()
  for (const row of [...review.traces.filter((t) => t.purpose === 'reply'), ...review.replies]) {
    if (!row.product?.productId && !row.product?.title) continue
    const key = buyerKey(row.storeId, row.uid)
    const entries = index.get(key) ?? []
    entries.push({ at: row.at, product: row.product })
    index.set(key, entries)
  }
  return index
}

export function qcConversationProduct(
  index: ProductIndex,
  shop: string,
  uid: string,
  messages: Message[],
  platform: string,
): ReplyProduct | null {
  let first = Infinity,
    last = -Infinity,
    bestAt = -Infinity,
    product: ReplyProduct | null = null
  let buyerProduct: { at: number; productId: string } | undefined
  for (const message of messages) {
    first = Math.min(first, message.ts)
    last = Math.max(last, message.ts)
    if (message.qcEvidence?.product && message.ts >= bestAt) {
      bestAt = message.ts
      product = message.qcEvidence.product
    }
    if (message.from === 'buyer' && (!buyerProduct || message.ts >= buyerProduct.at)) {
      const link = describeMessageLink(message.content)
      if (link?.productId && link.platform === platform)
        buyerProduct = { at: message.ts, productId: link.productId }
    }
  }
  for (const item of index.get(buyerKey(shop, uid)) ?? []) {
    if (item.at >= first && item.at <= last && item.at > bestAt) {
      bestAt = item.at
      product = item.product
    }
  }
  if (
    buyerProduct &&
    buyerProduct.productId !== product?.productId &&
    (!product?.productId || buyerProduct.at > bestAt)
  )
    return { productId: buyerProduct.productId, title: '' }
  return product
}

type QcCatalogProduct = ReplyProduct & { price?: string }

export function useQcCatalog(shop: Ref<string>) {
  const runtime = useRuntimeStore(),
    service = useProductService()
  const products = ref<QcCatalogProduct[]>([]),
    loading = ref(false),
    error = ref('')
  const workspace = computed(() => runtime.snapshot.workspaceId)
  let sequence = 0
  async function reload() {
    const ticket = ++sequence,
      storeId = shop.value
    products.value = []
    error.value = ''
    loading.value = !!storeId
    if (!storeId) return
    try {
      const rows: QcCatalogProduct[] = []
      let revision = -1
      for (let page = 1; ; page++) {
        const result = await service.list(storeId, page, { pageSize: 200 })
        if (sequence !== ticket) return
        if (revision !== -1 && revision !== result.revision)
          throw new Error('商品目录已更新，请刷新重试')
        revision = result.revision
        for (const row of result.items) {
          if (row.storeId !== storeId || !row.productId) continue
          const prices = new Set(row.platformDetail?.skus.map((sku) => sku.price))
          const price = prices.size === 1 ? [...prices][0] : undefined
          rows.push({
            productId: row.productId,
            title: row.title,
            imageUrl: row.platformDetail?.images[0],
            price: price && /^\d+(\.\d+)?$/.test(price) ? '¥' + price : price,
          })
        }
        if (page * 200 >= result.total) break
      }
      products.value = rows
    } catch (e) {
      if (sequence === ticket) error.value = e instanceof Error ? e.message : '商品目录读取失败'
    } finally {
      if (sequence === ticket) loading.value = false
    }
  }
  watch([shop, workspace, () => runtime.snapshot.products.revision], reload, { immediate: true })
  onScopeDispose(() => {
    sequence++
  })
  return { products, loading, error, reload }
}
