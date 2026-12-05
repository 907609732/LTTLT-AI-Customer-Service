import type { KnowledgeSource, ProductBinding } from '@/shared/contracts/knowledge'
import type { PlatformProductDetail } from '@/shared/contracts/platform-product'
import type { PlatformImageNote } from './platform-image-notes'

const imageArchive = '平台图片资料'
const staticMaterial = '平台静态资料'
const serviceMaterial = '平台服务与配送资料'
const dynamicSnapshot = '平台动态快照'
const meaningful = (value: unknown) =>
  (typeof value === 'string' && Boolean(value.trim())) || typeof value === 'number'

function parseSource(source: KnowledgeSource): Record<string, unknown> | undefined {
  try {
    const data: unknown = JSON.parse(source.text)
    if (data && typeof data === 'object' && !Array.isArray(data))
      return data as Record<string, unknown>
  } catch {
    // Legacy source text still remains accessible as written.
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function displayProductSource(
  source: KnowledgeSource,
  owner: ProductBinding | undefined,
  current: PlatformProductDetail | undefined,
  images: PlatformImageNote[],
) {
  const fallback = { label: source.label, hidden: false }
  if (source.kind !== 'platform' || !owner) return fallback
  const data = parseSource(source)
  if (!data || data.productId !== owner.productId) return fallback
  if (source.label === imageArchive && Array.isArray(data.images)) {
    const covered = data.images.every((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return false
      const row = entry as Record<string, unknown>
      return images.some(
        (image) =>
          image.group === row.group &&
          image.position === row.position &&
          image.skuId === (row.skuId ?? '') &&
          image.url === row.url &&
          (row.download_status === 'failed'
            ? image.status === '下载失败'
            : Boolean(image.assetId) && image.assetId === row.assetId),
      )
    })
    return { label: '平台图片汇总（原始记录）', hidden: covered }
  }
  if (source.label === dynamicSnapshot) {
    const label = owner.skuId ? `SKU ${owner.skuId} 价格与库存记录` : '商品价格记录'
    if (data.availability === 'not-listed')
      return { label: `SKU ${owner.skuId} 下架记录`, hidden: false }
    if (!meaningful(data.price) && !meaningful(data.stock) && !data.availability)
      return { label, hidden: true }
    const sku = owner.skuId ? current?.skus.find((row) => row.skuId === owner.skuId) : undefined
    return {
      label,
      hidden: Boolean(
        current &&
          data.capturedAt === current.capturedAt &&
          (owner.skuId
            ? data.skuId === owner.skuId &&
              sku &&
              sku.price === data.price &&
              sku.stock === data.stock
            : !data.skuId && current.listingPrice === data.price && !meaningful(data.stock)) &&
          !data.availability,
      ),
    }
  }
  if (source.label === serviceMaterial) {
    const coverage = current?.collectionCoverage
    return {
      label: '服务承诺与配送规则（原始记录）',
      hidden: Boolean(
        current &&
          coverage &&
          same(data.collectionCoverage, {
            services: coverage.services,
            shipping: coverage.shipping,
          }) &&
          same(data.serviceCommitments, current.serviceCommitments ?? []) &&
          same(data.shipping, current.shipping ?? null),
      ),
    }
  }
  if (source.label === staticMaterial) {
    const skus =
      current?.skuInventoryKnown === false
        ? undefined
        : current?.skus
            .map(({ skuId, specs, merchantCode, barcode }) => ({
              skuId,
              specs,
              merchantCode,
              barcode,
            }))
            .sort((a, b) => a.skuId.localeCompare(b.skuId))
    return {
      label: '商品基本信息与规格（原始记录）',
      hidden: Boolean(
        current &&
          data.title === current.title &&
          data.merchantCode === current.merchantCode &&
          data.description === current.description &&
          same(data.attributes, current.attributes) &&
          same(data.categoryPath, current.categoryPath) &&
          same(data.skus, skus) &&
          Array.isArray(data.images) &&
          data.images.every(
            (url: unknown) =>
              typeof url === 'string' &&
              (images.some((image) => image.url === url) || current.images.includes(url)),
          ),
      ),
    }
  }
  return fallback
}
