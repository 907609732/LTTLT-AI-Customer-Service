import { z } from 'zod'
import type { CanonicalProduct, KnowledgeEntry, KnowledgeSource, ProductBinding } from './knowledge'

/** A dedicated, structured manual source. Existing generic sources keep their old interpretation. */
export const KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL = '商品手工资料'
export const KNOWLEDGE_PRODUCT_PROFILE_MAX_IMAGES = 8
export const KNOWLEDGE_PRODUCT_PROFILE_GALLERY_LIMIT = 16
const assetId = z.string().trim().min(1).max(200)

export const knowledgeProductProfileStoredSchema = z
  .object({
    version: z.literal(1),
    /** Optional for sources written before the store-local title moved out of the binding. */
    title: z.string().trim().min(1).max(500).optional(),
    price: z.string().max(60),
    specifications: z.string().max(4000).optional(),
    notes: z.string().max(4000),
    copy: z.string().max(20000),
    imageAssetIds: z.array(assetId).max(KNOWLEDGE_PRODUCT_PROFILE_MAX_IMAGES),
  })
  .strict()
export type KnowledgeProductProfileStored = z.infer<typeof knowledgeProductProfileStoredSchema>

export const knowledgeProductProfileSaveSchema = z
  .object({
    storeId: z.string().trim().min(1).max(200),
    bindingId: z.string().trim().min(1).max(200),
    expectedBindingRevision: z.number().int().positive(),
    expectedManualSourceId: z.string().trim().min(1).max(200).nullable(),
    expectedManualSourceRevision: z.number().int().positive().nullable(),
    title: z.string().trim().min(1, '请填写商品标题').max(500),
    manualPrice: z.string().max(60),
    specifications: z.string().max(4000).optional(),
    notes: z.string().max(4000),
    copy: z.string().max(20000),
    imageTokens: z.array(z.never()).max(0).default([]),
  })
  .strict()
export type KnowledgeProductProfileSaveInput = z.input<typeof knowledgeProductProfileSaveSchema>
export type KnowledgeProductProfileSave = z.output<typeof knowledgeProductProfileSaveSchema>

export interface KnowledgeProductProfileImage {
  assetId: string
  name: string
  mimeType: string
  size: number
}
export type KnowledgeProductProfilePanel = 'qa' | 'sources' | 'trial' | 'bindings'
export interface KnowledgeProductProfile {
  canonical: CanonicalProduct
  binding: ProductBinding
  title: string
  productId: string
  storeId: string
  copy: string
  collectedFacts?: string[]
  copySource: 'manual' | 'platform' | 'empty'
  specifications?: string
  manualPrice: string
  notes: string
  manualSourceId: string | null
  manualSourceRevision: number | null
  images: KnowledgeProductProfileImage[]
  knowledgePoints: Array<{
    id: string
    question: string
    answer: string
    status: KnowledgeEntry['status']
  }>
  knowledge: { approved: number; drafts: number }
  platformPrice: {
    rows?: { skuId: string; label: string; price: string }[]
    prices: string[]
    capturedAt: number | null
    expiresAt: number | null
    expired: boolean
  }
  sources: { count: number; kinds: KnowledgeSource['kind'][] }
}
export interface KnowledgeProductProfileForm {
  title: string
  specifications?: string
  manualPrice: string
  notes: string
  copy: string
}

/** Shared read/write boundary for list projections, learning filters and the dedicated editor. */
export function isKnowledgeProductProfileSource(
  source: Pick<KnowledgeSource, 'kind' | 'label'>,
): boolean {
  return source.kind === 'manual' && source.label === KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL
}
