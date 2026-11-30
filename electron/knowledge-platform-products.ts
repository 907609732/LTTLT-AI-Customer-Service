import {
  platformProductDetailSchema,
  type PlatformProductDetail,
} from '../src/shared/contracts/platform-product'
import type { KnowledgeRepository } from './knowledge'

/** 详情与工具日志共用同店同根商品的来源校验，保留来源版本供只读诊断使用。 */
export function readPlatformProductSnapshot(
  repo: KnowledgeRepository,
  storeId: string,
  bindingId: string,
  productId: string,
) {
  for (const source of repo.listSources({ storeId, bindingId }).reverse()) {
    if (
      source.kind !== 'platform' ||
      source.removed ||
      repo.getMetadata(`cleared-source:${source.id}`) === '1'
    )
      continue
    try {
      const detail = platformProductDetailSchema.safeParse(JSON.parse(source.text))
      if (detail.success && detail.data.productId === productId)
        return { source, detail: detail.data }
    } catch {
      // 平台文字原料可能是纯文本；继续寻找商品详情快照。
    }
  }
  return null
}

/** Compatibility port for already verified platform collection; raw material is never approved here. */
export function createKnowledgePlatformProducts(options: {
  repository: KnowledgeRepository
  assertActive(): void
  assertStore(storeId: string): void
}) {
  const check = (storeId: string) => {
    options.assertActive()
    options.assertStore(storeId)
  }
  return {
    get(storeId: string, productId: string): PlatformProductDetail | null {
      check(storeId)
      const binding = options.repository
        .listBindings()
        .find((b) => b.storeId === storeId && b.productId === productId && !b.skuId)
      if (!binding) return null
      return (
        readPlatformProductSnapshot(options.repository, storeId, binding.id, productId)?.detail ??
        null
      )
    },
    upsert(storeId: string, input: unknown) {
      check(storeId)
      const detail = platformProductDetailSchema.parse(input),
        repo = options.repository
      repo.transaction(() => {
        check(storeId)
        const binding = repo
          .listBindings()
          .find((b) => b.storeId === storeId && b.productId === detail.productId && !b.skuId)
        if (!binding) throw Error('请先建立此店铺商品绑定再保存平台来源')
        const source = repo.listSources({ storeId, bindingId: binding.id }).find(
          (s) =>
            s.kind === 'platform' &&
            repo.getMetadata(`cleared-source:${s.id}`) !== '1' &&
            (() => {
              try {
                return platformProductDetailSchema.safeParse(JSON.parse(s.text)).success
              } catch {
                return false
              }
            })(),
        )
        if (source) {
          const previous = platformProductDetailSchema.parse(JSON.parse(source.text))
          if (previous.capturedAt > detail.capturedAt)
            throw Error('商品来源已更新，拒绝较早采集结果')
        }
        repo.saveSource({
          id: source?.id,
          expectedRevision: source?.revision,
          kind: 'platform',
          storeId,
          bindingId: binding.id,
          label: detail.title,
          text: JSON.stringify(detail),
          locator: { url: detail.sourceUrl },
          assetIds: source?.assetIds ?? [],
        })
        for (const sku of detail.skus)
          if (
            sku.skuId &&
            !repo
              .listBindings()
              .some(
                (b) =>
                  b.storeId === storeId &&
                  b.productId === detail.productId &&
                  b.skuId === sku.skuId,
              )
          )
            repo.bindProduct(
              {
                canonicalId: binding.canonicalId,
                storeId,
                productId: detail.productId,
                skuId: sku.skuId,
                title: detail.title,
              },
              { recollect: true },
            )
      })
    },
  }
}
