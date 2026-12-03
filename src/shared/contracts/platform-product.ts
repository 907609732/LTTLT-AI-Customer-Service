import { z } from 'zod'

const code = z.string().trim().max(200)
const attribute = z
  .object({ name: z.string().trim().min(1).max(200), value: z.string().trim().min(1).max(1000) })
  .strict()
export const productCollectionSectionSchema = z.enum([
  'basic',
  'attributes',
  'description',
  'services',
  'shipping',
])
export const productCollectionCoverageSchema = z.record(
  productCollectionSectionSchema,
  z
    .object({
      status: z.enum(['captured', 'empty', 'unavailable']),
      source: z.string().max(200),
      reason: z.string().max(1000),
    })
    .strict(),
)
export const productShippingSchema = z
  .object({
    templateName: z.string().max(500).nullable(),
    freeRegions: z.array(z.string().min(1).max(100)).max(1000).nullable(),
    paidRules: z
      .array(
        z
          .object({
            regions: z.array(z.string().min(1).max(100)).max(1000),
            ruleText: z.string().min(1).max(4000),
          })
          .strict(),
      )
      .max(200)
      .nullable(),
    excludedRegions: z.array(z.string().min(1).max(100)).max(1000).nullable(),
  })
  .strict()
/** 页面文字补充资料与已核对原生响应合并；旧来源没有这些字段时保持未知。 */
export const platformProductMetadataSchema = z
  .object({
    productId: z.string().min(1).max(100),
    title: z.string().max(500),
    description: z.string().max(20000),
    categoryPath: z.array(z.string().min(1).max(200)).max(20),
    attributes: z.array(attribute).max(200),
    serviceCommitments: z.array(attribute).max(100),
    shipping: productShippingSchema,
    collectionCoverage: productCollectionCoverageSchema,
  })
  .strict()
export type PlatformProductMetadata = z.infer<typeof platformProductMetadataSchema>
export const platformProductUrlSchema = z
  .url({ protocol: /^https$/, error: '来源必须为 HTTPS 地址' })
  .max(2000)
const productImage = z
  .object({
    url: platformProductUrlSchema,
    /** Original 1-based order from the platform response; deleted positions are not renumbered. */
    position: z.number().int().positive(),
    skuId: z.string().trim().max(100).optional(),
  })
  .strict()
const productImageGroups = z
  .object({
    carousel: z.array(productImage).max(200),
    detail: z.array(productImage).max(500),
    sku: z.array(productImage).max(1000),
  })
  .strict()
export const platformProductSkuSchema = z
  .object({
    skuId: z.string().trim().max(100),
    specs: z.array(attribute).max(30),
    merchantCode: code,
    barcode: code,
    price: z.string().trim().max(100),
    stock: z.number().int().nonnegative().nullable(),
    /** Current listing state from a verified native response; never used as a lasting promise. */
    isOnSale: z.number().int().min(0).max(1).nullable().optional(),
  })
  .strict()
  .refine(
    (row) => new Set(row.specs.map((spec) => spec.name)).size === row.specs.length,
    'SKU规格名称重复',
  )
export type PlatformProductSku = z.infer<typeof platformProductSkuSchema>
export const platformProductDetailSchema = z
  .object({
    productId: z.string().trim().min(1).max(100),
    title: z.string().trim().min(1).max(500),
    merchantCode: code,
    description: z.string().max(20000),
    attributes: z.array(attribute).max(200),
    categoryPath: z.array(z.string().min(1).max(200)).max(20).optional(),
    serviceCommitments: z.array(attribute).max(100).optional(),
    shipping: productShippingSchema.optional(),
    collectionCoverage: productCollectionCoverageSchema.optional(),
    listingPrice: z.string().trim().max(100).nullable().optional(),
    images: z.array(platformProductUrlSchema).max(200),
    /** Added without removing the legacy flat list so old sources and adapters remain readable. */
    imageGroups: productImageGroups.optional(),
    /** False when the source page does not expose a complete SKU inventory. */
    skuInventoryKnown: z.boolean().optional(),
    skus: z.array(platformProductSkuSchema).max(1000),
    capturedAt: z.number().finite().nonnegative(),
    sourceUrl: platformProductUrlSchema,
    detailStatus: z.enum(['complete', 'partial']).default('partial'),
    detailNote: z.string().max(2000).default(''),
  })
  .strict()
  .refine((row) => {
    const ids = row.skus.map((sku) => sku.skuId).filter(Boolean)
    const specs = row.skus.map((sku) =>
      JSON.stringify([...sku.specs].sort((a, b) => a.name.localeCompare(b.name))),
    )
    return new Set(ids).size === ids.length && new Set(specs).size === specs.length
  }, 'SKU编号或规格组合重复')
export type PlatformProductDetail = z.infer<typeof platformProductDetailSchema>

/** Legacy PDD snapshots recorded successful SKU reconciliation separately from conflicting metadata. */
export function hasVerifiedOrderOptions(detail: PlatformProductDetail): boolean {
  if (detail.skuInventoryKnown === false) return false
  if (detail.detailStatus === 'complete' || detail.skuInventoryKnown === true) return true
  return (
    detail.collectionCoverage?.attributes?.status === 'unavailable' &&
    detail.detailNote.startsWith('0个SKU动态字段未完整核对；缺失值不补零；') &&
    detail.skus.length > 0 &&
    detail.skus.every(
      (sku) => !!sku.skuId && !!sku.price && sku.stock != null && sku.isOnSale != null,
    )
  )
}
