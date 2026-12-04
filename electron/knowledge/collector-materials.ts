import type { KnowledgeRepository } from './index'
import { z } from 'zod'
import {
  platformProductDetailSchema,
  type PlatformProductDetail,
} from '../../src/shared/contracts/platform-product'
import type { KnowledgeSource, ProductBinding } from '../../src/shared/contracts/knowledge'
import { createKnowledgePlatformProducts } from '../knowledge-platform-products'
const stableImageUrl = (value: string) => {
  const url = new URL(value)
  for (const key of [...url.searchParams.keys()])
    if (
      /^(?:signature|sig|token|expires|x-signature|x-expires|x-oss-signature|x-oss-expires|x-oss-security-token|requestId)$/i.test(
        key,
      )
    )
      url.searchParams.delete(key)
  return url.href
}
export const collectorMaterialLabels = {
  static: '平台静态资料',
  services: '平台服务与配送资料',
  images: '平台图片资料',
  imageDescriptionPrefix: '平台商品图片学习资料：',
  dynamic: '平台动态快照',
  capture: '平台采集范围',
  catalog: '平台目录快照',
} as const
export interface CollectedImage {
  url: string
  assetId?: string
  mimeType?: string
  error?: string
}
const placeholderDescription = '暂未进行AI训练'
const imageSuffix = (mimeType: string | undefined) =>
  mimeType === 'image/jpeg'
    ? '.jpg'
    : mimeType === 'image/png'
      ? '.png'
      : mimeType === 'image/webp'
        ? '.webp'
        : mimeType === 'image/gif'
          ? '.gif'
          : ''
export const platformImageSourceLabel = (image: {
  group: string
  position: number
  skuId?: string
}) =>
  `${collectorMaterialLabels.imageDescriptionPrefix}${image.group}:${image.position}:${image.skuId ?? ''}`
/** Raw lineage, stable learning material and time-bound SKU snapshots are separate source identities. */
export function createCollectorMaterials(repository: KnowledgeRepository) {
  const raw = createKnowledgePlatformProducts({ repository, assertActive() {}, assertStore() {} })
  function save(
    binding: ProductBinding,
    label: string,
    text: string,
    locator: KnowledgeSource['locator'],
    assetIds: string[] = [],
  ) {
    const old = repository
      .listSources({ storeId: binding.storeId, bindingId: binding.id })
      .find(
        (source) =>
          source.kind === 'platform' &&
          source.label === label &&
          repository.getMetadata(`cleared-source:${source.id}`) !== '1',
      )
    return repository.saveSource({
      id: old?.id,
      expectedRevision: old?.revision,
      storeId: binding.storeId,
      bindingId: binding.id,
      kind: 'platform',
      label,
      text,
      locator,
      assetIds,
    })
  }
  function root(storeId: string, productId: string, title: string) {
    return (
      repository
        .listBindings()
        .find(
          (binding) =>
            binding.storeId === storeId && binding.productId === productId && !binding.skuId,
        ) ??
      repository.bindProduct(
        {
          storeId,
          productId,
          title,
          canonicalId: repository.saveCanonical({ title }).id,
        },
        { recollect: true },
      )
    )
  }
  return {
    write(
      storeId: string,
      input: PlatformProductDetail,
      images: CollectedImage[] = [],
      coverage?: { scope: string; pageCursor: string | null },
    ) {
      const detail = platformProductDetailSchema.parse(input)
      return repository.transaction(() => {
        const binding = root(storeId, detail.productId, detail.title)
        raw.upsert(storeId, detail)
        // Request query/capture metadata and price/stock must never revise static facts.
        const url = new URL(detail.sourceUrl)
        const productIdKey = url.origin === 'https://www.goofish.com' ? 'id' : 'goods_id'
        const locator = {
          url:
            url.hostname === 'jd.com' || url.hostname.endsWith('.jd.com')
              ? `${url.origin}${url.pathname}`
              : `${url.origin}${url.pathname}?${productIdKey}=${encodeURIComponent(detail.productId)}`,
        }
        if (detail.listingPrice !== undefined)
          save(
            binding,
            collectorMaterialLabels.dynamic,
            JSON.stringify({
              productId: detail.productId,
              price: detail.listingPrice,
              capturedAt: detail.capturedAt,
            }),
            locator,
          )
        const staticSource = save(
          binding,
          collectorMaterialLabels.static,
          JSON.stringify({
            productId: detail.productId,
            title: detail.title,
            merchantCode: detail.merchantCode,
            description:
              detail.collectionCoverage?.description.status === 'unavailable'
                ? ''
                : detail.description,
            attributes:
              detail.collectionCoverage?.attributes.status === 'unavailable'
                ? []
                : detail.attributes,
            ...(detail.categoryPath
              ? {
                  categoryPath:
                    detail.collectionCoverage?.basic.status === 'unavailable'
                      ? []
                      : detail.categoryPath,
                }
              : {}),
            images: detail.images.map(stableImageUrl),
            skus:
              detail.skuInventoryKnown === false
                ? undefined
                : detail.skus
                    .map(({ skuId, specs, merchantCode, barcode }) => ({
                      skuId,
                      specs,
                      merchantCode,
                      barcode,
                    }))
                    .sort((a, b) => a.skuId.localeCompare(b.skuId)),
          }),
          locator,
        )
        if (detail.collectionCoverage) {
          // 发货和配送归本店商品，不进入同款共享静态来源；未核对的页面值只留原始快照供人工查看。
          const serviceData = {
            productId: detail.productId,
            serviceCommitments:
              detail.collectionCoverage.services.status === 'unavailable'
                ? []
                : (detail.serviceCommitments ?? []),
            shipping:
              detail.collectionCoverage.shipping.status === 'unavailable'
                ? null
                : (detail.shipping ?? null),
            collectionCoverage: {
              services: detail.collectionCoverage.services,
              shipping: detail.collectionCoverage.shipping,
            },
          }
          const prior = repository
            .listSources({ storeId, bindingId: binding.id })
            .find(
              (source) =>
                source.kind === 'platform' &&
                source.label === collectorMaterialLabels.services &&
                !source.removed &&
                repository.getMetadata(`cleared-source:${source.id}`) !== '1',
            )
          let unchanged = false
          if (prior)
            try {
              const content = JSON.parse(prior.text) as Record<string, unknown>
              delete content.capturedAt
              unchanged = JSON.stringify(content) === JSON.stringify(serviceData)
            } catch {
              /* 旧格式重新建立可核对版本。 */
            }
          // 同值重采只更新原始快照和采集报告，不因时间戳改变使审核依据失效。
          if (!unchanged)
            save(
              binding,
              collectorMaterialLabels.services,
              JSON.stringify({ ...serviceData, capturedAt: detail.capturedAt }),
              locator,
            )
        }
        for (const sku of detail.skus) {
          if (!sku.skuId) continue
          const skuBinding = repository
            .listBindings()
            .find(
              (row) =>
                row.storeId === storeId &&
                row.productId === detail.productId &&
                row.skuId === sku.skuId,
            )!
          save(
            skuBinding,
            collectorMaterialLabels.dynamic,
            JSON.stringify({
              productId: detail.productId,
              skuId: sku.skuId,
              price: sku.price,
              stock: sku.stock,
              capturedAt: detail.capturedAt,
            }),
            locator,
          )
        }
        if (detail.detailStatus === 'complete' && detail.skuInventoryKnown !== false) {
          for (const previousSku of repository
            .listBindings()
            .filter(
              (row) =>
                row.storeId === storeId &&
                row.productId === detail.productId &&
                row.skuId &&
                !detail.skus.some((sku) => sku.skuId === row.skuId),
            ))
            save(
              previousSku,
              collectorMaterialLabels.dynamic,
              JSON.stringify({
                productId: detail.productId,
                skuId: previousSku.skuId,
                availability: 'not-listed',
                capturedAt: detail.capturedAt,
              }),
              locator,
            )
        }
        // A failed refresh is recorded separately and cannot erase previously captured bytes.
        const imageGroups = detail.imageGroups ?? {
          carousel: [],
          detail: [],
          sku: [],
        }
        const groupRows: Array<{
          url: string
          position: number
          group: 'carousel' | 'detail' | 'sku' | 'unknown'
          skuId?: string
        }> = [
          ...imageGroups.carousel.map((image) => ({ ...image, group: 'carousel' as const })),
          ...imageGroups.detail.map((image) => ({ ...image, group: 'detail' as const })),
          ...imageGroups.sku.map((image) => ({ ...image, group: 'sku' as const })),
        ]
        // Legacy detail responses retain their images, but do not guess which platform region
        // they came from. New PDD observations preserve the native group and position.
        if (!detail.imageGroups)
          groupRows.push(
            ...detail.images.map((url, index) => ({
              url,
              position: index + 1,
              group: 'unknown' as const,
            })),
          )
        const resolved = groupRows.map((row) => {
          const current = images.find(
            (image) => stableImageUrl(image.url) === stableImageUrl(row.url),
          )
          const targetBinding =
            row.group === 'sku' && row.skuId
              ? (repository
                  .listBindings()
                  .find(
                    (candidate) =>
                      candidate.storeId === storeId &&
                      candidate.productId === detail.productId &&
                      candidate.skuId === row.skuId,
                  ) ?? binding)
              : binding
          const label = platformImageSourceLabel(row)
          const priorSource = repository
            .listSources({ storeId, bindingId: targetBinding.id })
            .find(
              (candidate) =>
                candidate.kind === 'platform' && candidate.label === label && !candidate.removed,
            )
          const asset = current?.assetId
            ? repository.row<{ id: string; sha256: string; mimeType: string }>(
                'assets',
                current.assetId,
              )
            : null
          const suffix = imageSuffix(asset?.mimeType)
          const imagePath =
            asset && suffix
              ? `images/${row.group === 'sku' ? `sku_${row.skuId}` : `${row.group}_${String(row.position).padStart(2, '0')}`}${suffix}`
              : null
          const failed = !asset || !imagePath || Boolean(current?.error)
          const record = {
            group: row.group,
            position: row.position,
            ...(row.skuId ? { skuId: row.skuId } : {}),
            url: stableImageUrl(row.url),
            image_path: failed ? null : imagePath,
            description: placeholderDescription,
            description_status: 'untrained',
            download_status: failed ? 'failed' : 'saved',
            ...(asset ? { assetId: asset.id, sha256: asset.sha256 } : {}),
            ...(failed ? { error: current?.error ?? '尚未取得可验证的图片字节' } : {}),
          }
          // A failed refresh remains visible in the capture report, while the last verified
          // per-image source stays intact so a transient CDN failure does not revoke evidence.
          if (!failed && asset && imagePath) {
            save(
              targetBinding,
              label,
              JSON.stringify({ productId: detail.productId, image: record }),
              { url: locator.url, imageAssetId: asset.id, image: row.position },
              [asset.id],
            )
          } else if (!priorSource) {
            save(
              targetBinding,
              label,
              JSON.stringify({ productId: detail.productId, image: record }),
              { url: locator.url, image: row.position },
            )
          }
          if (
            failed &&
            priorSource &&
            repository.getMetadata(`cleared-source:${priorSource.id}`) !== '1'
          ) {
            // 同一图片刷新失败只写采集报告；汇总来源也保留已验证字节，避免无故撤销旧图片依据。
            try {
              const previous = z
                .object({
                  productId: z.literal(detail.productId),
                  image: z.object({
                    group: z.literal(row.group),
                    position: z.literal(row.position),
                    skuId: z.string().optional(),
                    url: z.literal(stableImageUrl(row.url)),
                    image_path: z.string().min(1),
                    description: z.string(),
                    description_status: z.string(),
                    download_status: z.literal('saved'),
                    assetId: z.string(),
                    sha256: z.string(),
                  }),
                })
                .parse(JSON.parse(priorSource.text))
              const savedAsset = repository.row<{ sha256: string }>(
                'assets',
                previous.image.assetId,
              )
              if (
                previous.image.skuId === row.skuId &&
                priorSource.assetIds.includes(previous.image.assetId) &&
                savedAsset?.sha256 === previous.image.sha256
              )
                return previous.image
            } catch {
              /* 无法核验或来源地址变化时保持本次失败，不追认旧图片。 */
            }
          }
          return record
        })
        const imageSource = save(
          binding,
          collectorMaterialLabels.images,
          JSON.stringify({ productId: detail.productId, images: resolved }),
          locator,
          [...new Set(resolved.flatMap((image) => (image.assetId ? [image.assetId] : [])))],
        )
        save(
          binding,
          collectorMaterialLabels.capture,
          JSON.stringify({
            capturedAt: detail.capturedAt,
            detailStatus: detail.detailStatus,
            detailNote: detail.detailNote,
            ...coverage,
            images: detail.images.map(
              (url) =>
                images.find((image) => image.url === url) ?? { url, error: '尚未取得图片字节' },
            ),
          }),
          locator,
        )
        return { binding, staticSource, imageSource }
      })
    },
    writeList(
      storeId: string,
      item: {
        id: string
        title: string
        description: string
        specifications: string
        merchantCode?: string
        thumbnailUrl?: string
        sourceUrl: string
      },
      capturedAt: number,
      coverage?: { scope: string; pageCursor: string | null },
      images: CollectedImage[] = [],
    ) {
      return repository.transaction(() => {
        const binding = root(storeId, item.id, item.title)
        const thumbnailUrl = item.thumbnailUrl ? stableImageUrl(item.thumbnailUrl) : undefined
        const previous = repository
          .listSources({ bindingId: binding.id })
          .find(
            (source) =>
              source.kind === 'platform' &&
              source.label === collectorMaterialLabels.catalog &&
              !source.removed &&
              repository.getMetadata(`cleared-source:${source.id}`) !== '1',
          )
        let assetIds = images.flatMap((image) => (image.assetId ? [image.assetId] : []))
        if (!assetIds.length && thumbnailUrl && previous) {
          // A failed refresh must not erase verified bytes for the same picture.
          try {
            const last = JSON.parse(previous.text) as { thumbnailUrl?: string }
            if (last.thumbnailUrl === thumbnailUrl) assetIds = previous.assetIds
          } catch {
            // Legacy free-form catalog notes cannot authorize retaining an image.
          }
        }
        save(
          binding,
          collectorMaterialLabels.catalog,
          JSON.stringify({
            ...item,
            ...(thumbnailUrl ? { thumbnailUrl } : {}),
            capturedAt,
            detailStatus: 'partial',
            detailNote: '详情未读取；列表动态字段不作为共享静态知识',
            ...coverage,
          }),
          { url: item.sourceUrl },
          assetIds,
        )
        return binding
      })
    },
  }
}
