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
