import { platformProductDetailSchema } from '../../src/shared/contracts/platform-product'
import { z } from 'zod'
import {
  KNOWLEDGE_PRODUCT_PROFILE_GALLERY_LIMIT,
  KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL,
  isKnowledgeProductProfileSource,
  knowledgeProductProfileSaveSchema,
  knowledgeProductProfileStoredSchema,
  type KnowledgeProductProfile,
  type KnowledgeProductProfileImage,
} from '../../src/shared/contracts/knowledge-product-profile'
import type {
  KnowledgeAsset,
  KnowledgeSource,
  ProductBinding,
} from '../../src/shared/contracts/knowledge'
import type { KnowledgeRepository } from './repository'
import { collectorMaterialLabels } from './collector-materials'
function parseStored(source: KnowledgeSource) {
  try {
    return knowledgeProductProfileStoredSchema.parse(JSON.parse(source.text))
  } catch {
    throw Error('商品手工资料格式损坏，请从备份恢复后再编辑')
  }
}
function describeImage(repository: KnowledgeRepository, id: string): KnowledgeProductProfileImage {
  const asset = repository.row<KnowledgeAsset>('assets', id)
  if (!asset || !asset.mimeType.startsWith('image/')) throw Error('商品图片附件不存在或不是图片')
  return { assetId: asset.id, name: asset.name, mimeType: asset.mimeType, size: asset.size }
}

const staticText = z.object({
  title: z.string().max(500).catch(''),
  description: z.string().max(20000).catch(''),
  categoryPath: z.array(z.string()).catch([]),
  attributes: z.array(z.object({ name: z.string(), value: z.string() })).catch([]),
})
function platformContext(sources: KnowledgeSource[], productId: string) {
  const parse = (label: string) => {
    const source = sources.find((row) => row.kind === 'platform' && row.label === label)
    if (!source) return
    try {
      return staticText.parse(JSON.parse(source.text))
    } catch {
      return
    }
  }
  const detail = parse(collectorMaterialLabels.static)
  const catalog = parse(collectorMaterialLabels.catalog)
  // Older collectors save the complete snapshot under the product title.
  let raw
  for (const source of [...sources].reverse()) {
    if (source.kind !== 'platform') continue
    try {
      const parsed = platformProductDetailSchema.safeParse(JSON.parse(source.text))
      if (parsed.success && parsed.data.productId === productId) {
        raw = parsed.data
        break
      }
    } catch {
      /* Non-JSON sources may coexist with the snapshot. */
    }
  }
  const fields = raw ?? detail ?? catalog
  const category =
    raw?.collectionCoverage?.basic.status === 'unavailable'
      ? ''
      : fields?.categoryPath
          ?.map((part) => part.trim())
          .filter(Boolean)
          .join(' > ')
  const attributes =
    raw?.collectionCoverage?.attributes.status === 'unavailable'
      ? []
      : (fields?.attributes.filter(({ name, value }) => name.trim() && value.trim()) ?? [])
  return {
    platformTitle: raw?.title || detail?.title || catalog?.title || '',
    platformDescription: raw
      ? raw.collectionCoverage?.description.status === 'unavailable'
        ? ''
        : raw.description
      : detail?.description || catalog?.description || '',
    collectedFacts: [
      ...(category ? ['商品分类：' + category] : []),
      ...new Set(attributes.map(({ name, value }) => name.trim() + '：' + value.trim())),
    ],
  }
}

/**
 * Product profile reads only one root binding. Saves use the existing source/asset/version
 * tables (therefore backups and source history need no migration) but keep a dedicated
 * structured label so learning and reception never consume it as platform evidence.
 */
export function createKnowledgeProductProfileService(options: {
  repository: KnowledgeRepository
  assertActive(): void
  assertStore(storeId: string): void
}) {
  const repo = options.repository

  function assertBinding(storeId: string, bindingId: string) {
    options.assertActive()
    options.assertStore(storeId)
    const binding = repo.getBinding(bindingId)
    if (!binding?.active || binding.storeId !== storeId || binding.skuId)
      throw Error('当前店铺根商品不存在或已解除关联，请刷新后重试')
    if (!repo.getCanonical(binding.canonicalId)) throw Error('共享商品不存在')
    return binding
  }
  function sourceVisible(source: KnowledgeSource) {
    return !source.removed && repo.getMetadata(`cleared-source:${source.id}`) !== '1'
  }
  function manual(binding: ProductBinding) {
    const source = repo
      .listSources({ storeId: binding.storeId, bindingId: binding.id })
      .find((row) => sourceVisible(row) && isKnowledgeProductProfileSource(row))
    return source ? { source, stored: parseStored(source) } : null
  }
  function assertManualExpectation(
    current: ReturnType<typeof manual>,
    id: string | null,
    revision: number | null,
  ) {
    if (!current) {
      if (id !== null || revision !== null)
        throw Error('商品手工资料尚未建立或已变化，请刷新后重试')
      return
    }
    if (current.source.id !== id || current.source.revision !== revision)
      throw Error('商品手工资料已变化，请刷新后重试')
  }
  function assertBindingRevision(binding: ProductBinding, expected: number) {
    if (binding.revision !== expected) throw Error('商品资料已变更，请刷新后重试')
  }
  function replyContext(storeId: string, productId: string) {
    const binding = repo.replyBinding(storeId, productId, '')
    if (!binding) return []
    const sources = repo.productContextSources(binding.id)
    const { platformDescription, collectedFacts } = platformContext(sources, binding.productId)
    const manualSource = sources.find(isKnowledgeProductProfileSource)
    const copy = manualSource ? parseStored(manualSource).copy : platformDescription
    return [...collectedFacts, ...(copy.trim() ? [copy.trim()] : [])]
  }
  function read(storeId: string, bindingId: string): KnowledgeProductProfile {
    options.assertActive()
    const binding = assertBinding(storeId, bindingId)
    const sources = repo
      .listSources({ storeId, bindingId })
      .filter((source) => sourceVisible(source))
    const current = manual(binding)
    const { platformTitle, platformDescription, collectedFacts } = platformContext(
      sources,
      binding.productId,
    )
    const platformSources = sources.filter((source) => source.kind === 'platform')
    const platformImages = platformSources.find(
      (source) => source.label === collectorMaterialLabels.images,
    )
    const catalogImages = platformSources.find(
      (source) => source.label === collectorMaterialLabels.catalog,
    )
    const assetIds: string[] = []
    for (const source of [platformImages, catalogImages, ...platformSources]) {
      if (!source) continue
      assetIds.push(...source.assetIds)
      if (source.locator.assetId) assetIds.push(source.locator.assetId)
      if (source.locator.imageAssetId) assetIds.push(source.locator.imageAssetId)
    }
    const images = [...new Set(assetIds)]
      .filter((id) => repo.row<KnowledgeAsset>('assets', id)?.mimeType.startsWith('image/'))
      .slice(0, KNOWLEDGE_PRODUCT_PROFILE_GALLERY_LIMIT)
      .map((id) => describeImage(repo, id))
    const canonical = repo.getCanonical(binding.canonicalId)!
    return {
      canonical,
      binding,
      title: current?.stored.title || binding.title || platformTitle || canonical.title,
      productId: binding.productId,
      storeId: binding.storeId,
      copy: current ? current.stored.copy : platformDescription,
      collectedFacts,
      copySource: current ? 'manual' : platformDescription ? 'platform' : 'empty',
      specifications: current?.stored.specifications ?? '',
      manualPrice: current?.stored.price ?? '',
      notes: current?.stored.notes ?? '',
      manualSourceId: current?.source.id ?? null,
      manualSourceRevision: current?.source.revision ?? null,
      images,
      knowledgePoints: repo.productKnowledgePoints(binding),
      knowledge: repo.productKnowledgeCounts(binding),
      platformPrice: repo.productPlatformPrice(binding, true),
      sources: {
        count: sources.length,
        kinds: [...new Set(sources.map((source) => source.kind))],
      },
    }
  }

  async function save(raw: unknown): Promise<KnowledgeProductProfile> {
    const value = knowledgeProductProfileSaveSchema.parse(raw)
    return repo.transaction(() => {
      const binding = assertBinding(value.storeId, value.bindingId)
      assertBindingRevision(binding, value.expectedBindingRevision)
      const current = manual(binding)
      assertManualExpectation(
        current,
        value.expectedManualSourceId,
        value.expectedManualSourceRevision,
      )
      const assetIds = current?.stored.imageAssetIds ?? []
      const stored = knowledgeProductProfileStoredSchema.parse({
        version: 1,
        title: value.title,
        specifications: value.specifications ?? current?.stored.specifications,
        price: value.manualPrice.trim(),
        notes: value.notes,
        copy: value.copy,
        imageAssetIds: assetIds,
      })
      repo.saveSource({
        ...(current ? { id: current.source.id, expectedRevision: current.source.revision } : {}),
        kind: 'manual',
        storeId: value.storeId,
        bindingId: value.bindingId,
        label: KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL,
        text: JSON.stringify(stored),
        locator: {},
        assetIds,
      })
      // The binding and canonical identity/title stay untouched: pending learning plans and
      // citations remain valid while the store-local display title lives in this source.
      return read(value.storeId, value.bindingId)
    })
  }
  return { read, save, replyContext }
}
