import { z } from 'zod'
import { knowledgePipelineInputSchema } from './knowledge-pipeline'
import { productPackageRequestSchema } from './product-knowledge'
import { knowledgeProductProfileSaveSchema } from './knowledge-product-profile'
import {
  knowledgeCommandSchema,
  knowledgeQuerySchema,
  knowledgeResolveSchema,
  knowledgePageSchema,
  type CanonicalProduct,
  type KnowledgeEntry,
  type KnowledgeJob,
  type KnowledgeMiss,
  type KnowledgePage,
  type KnowledgeProductCard,
  type KnowledgeResolution,
  type KnowledgeSettings,
  type KnowledgeSource,
  type ProductBinding,
  type KnowledgeCommand,
  type KnowledgeQuery,
} from './knowledge'

export interface ProductReplyRequestPreview {
  id: number
  at: number
  endpoint: string
  model: string
  body: string
  truncated: boolean
}

export interface LibraryAsset {
  id: string
  name: string
  mimeType: string
  size: number
  uses: string[]
}
export interface KnowledgeSummary {
  revision: number
  products: number
  entries: number
  generalEntries: number
  pending: number
  jobs: number
  misses: number
  readOnly: boolean
  migration: { status: string; error: string }
}
export interface KnowledgeDetail {
  canonical: CanonicalProduct | null
  bindings: ProductBinding[]
  entries: KnowledgeEntry[]
  sources: KnowledgeSource[]
}
export interface KnowledgeQueryResults {
  summary: KnowledgeSummary
  canonicals: KnowledgePage<CanonicalProduct>
  products: KnowledgePage<KnowledgeProductCard>
  detail: KnowledgeDetail
  entries: KnowledgePage<KnowledgeEntry>
  resolve: KnowledgeResolution
  jobs: KnowledgePage<KnowledgeJob>
  misses: KnowledgePage<KnowledgeMiss>
  'miss-answer-target': ProductBinding | null
  settings: KnowledgeSettings
}
export const knowledgeExportFormatSchema = z.enum([
  'csv',
  'json',
  'image-training-jsonl',
  'source-current-json',
  'source-materials-json',
  'source-history-json',
])
export type KnowledgeExportFormat = z.infer<typeof knowledgeExportFormatSchema>
export const knowledgeReassociateSchema = z
  .object({
    rootBindingId: z.string().min(1).max(200),
    canonicalId: z.string().min(1).max(200),
    expectedCanonicalRevision: z.number().int().positive(),
    bindings: z
      .array(
        z
          .object({ id: z.string().min(1).max(200), expectedRevision: z.number().int().positive() })
          .strict(),
      )
      .min(1)
      .max(1001),
  })
  .strict()
export type KnowledgeReassociateInput = z.input<typeof knowledgeReassociateSchema>
const titlePairSchema = knowledgeReassociateSchema.extend({
  targetBindingId: z.string().min(1).max(200),
  targetBindingRevision: z.number().int().positive(),
})
export type TitlePairInput = z.input<typeof titlePairSchema>
export const knowledgeClearScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('store'), storeId: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal('account') }).strict(),
])
export type KnowledgeClearScope = z.infer<typeof knowledgeClearScopeSchema>
export interface KnowledgeClearPreview {
  token: string
  scope: KnowledgeClearScope
  label: string
  confirmation: string
  products: number
  entries: number
  jobs: number
  misses: number
  message: string
}
export const knowledgeRequestSchema = z
  .discriminatedUnion('operation', [
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('product-package'),
        input: productPackageRequestSchema,
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('clear-preview'),
        scope: knowledgeClearScopeSchema,
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('clear'),
        token: z.string().min(1).max(200),
        confirmation: z.string().max(30),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('product-reply-requests'),
        bindingId: z.string().min(1).max(200),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('entry-history'),
        entryId: z.string().min(1).max(200),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('recommendations'),
        bindingId: z.string().min(1).max(200),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('delete-family'),
        canonicalId: z.string().min(1).max(200),
        expectedRevision: z.number().int().positive(),
        bindings: knowledgeReassociateSchema.shape.bindings,
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('restore-preview'),
        storeId: z.string().min(1).max(200).optional(),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('restore'),
        token: z.string().min(1).max(200),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('associate-title-pairs'),
        storeId: z.string().min(1),
        targetStoreId: z.string().min(1),
        pairs: z.array(titlePairSchema).min(1),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('reassociate-product'),
        input: knowledgeReassociateSchema,
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('general-entries'),
        page: knowledgePageSchema,
        kind: z.enum(['setup', 'custom']).optional(),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('pipeline'),
        input: knowledgePipelineInputSchema,
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('source-history'),
        sourceId: z.string().min(1).max(200),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('query'),
        query: knowledgeQuerySchema,
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('command'),
        command: knowledgeCommandSchema,
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('trial'),
        input: knowledgeResolveSchema,
      })
      .strict(),
    z.object({ workspaceId: z.string().min(1), operation: z.literal('library-list') }).strict(),
    z.object({ workspaceId: z.string().min(1), operation: z.literal('library-import') }).strict(),
    z.object({ workspaceId: z.string().min(1), operation: z.literal('library-folder') }).strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('library-export'),
        assetId: z.string().min(1).max(200),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('asset'),
        assetId: z.string().min(1).max(200),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('backup'),
        bindingId: z.string().min(1).max(200).optional(),
        canonicalId: z.string().min(1).max(200).optional(),
        storeId: z.string().min(1).max(200).optional(),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('product-profile'),
        storeId: z.string().trim().min(1).max(200),
        bindingId: z.string().trim().min(1).max(200),
      })
      .strict(),
    z
      .object({
        workspaceId: z.string().min(1),
        operation: z.literal('product-profile-save'),
        input: knowledgeProductProfileSaveSchema,
      })
      .strict(),
  ])
  .refine(
    (request) => request.operation !== 'backup' || !(request.canonicalId && request.storeId),
    '不能同时选择店铺和共享商品',
  )
export interface KnowledgeRestorePreview {
  token: string
  targetStoreId?: string
  scope: string
  stores: string[]
  bindings: string[]
  originalFiles: string[]
  message: string
}
export const knowledgeManagerTabSchema = z
  .enum(['products', 'general', 'custom', 'training'])
  .transform((tab) => (tab === 'custom' ? 'general' : tab))
export type KnowledgeManagerTab = z.infer<typeof knowledgeManagerTabSchema>
/** The owner may request a tab and product preset; the renderer still resolves both against the shop. */
export const knowledgeOpenSchema = z
  .object({
    workspaceId: z.string().min(1),
    storeId: z.string().max(200).default(''),
    tab: knowledgeManagerTabSchema.default('products'),
    productId: z.string().max(200).default(''),
  })
  .strict()
export interface KnowledgeWindowContext {
  workspaceId: string
  storeId: string
  tab: KnowledgeManagerTab
  productId: string
  revision: number
}
export interface KnowledgeTrial {
  answer: string
  resolution: KnowledgeResolution
}
export interface KnowledgeBridge {
  /** 主进程仅向主工作台发送固定内容区导航，不接受任意页面地址。 */
  onNavigate?(
    listener: (input: { workspaceId: string; target: 'library' | 'home' }) => void,
  ): () => void
  request(input: z.input<typeof knowledgeRequestSchema>): Promise<unknown>
  open(input: z.input<typeof knowledgeOpenSchema>): Promise<void>
  hide(workspaceId: string): Promise<void>
  onCloseRequest(listener: () => void): () => void
  context(): Promise<KnowledgeWindowContext>
  onContext(listener: (context: KnowledgeWindowContext) => void): () => void
}
export type { KnowledgeCommand, KnowledgeQuery }
