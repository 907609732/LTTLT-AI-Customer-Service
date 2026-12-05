import { z } from 'zod'
import { productCollectionCoverageSchema } from './platform-product'
import { productHumanAnswerSchema, type ProductHumanReviewView } from './product-human-review'
const identity = z.string().trim().min(1).max(200)
const ids = z.array(identity).max(1000)
// A parsed document has per-page/line/cell sources; keep the full supported parser range.
const sourceIds = z.array(identity).max(50000)
/** 整理任务显式选择的思考档位；off 沿用本机已核验的禁思考协议，不虚构开启。 */
export const productOrganizeThinkingSchema = z.enum(['high', 'max', 'off'])
export type ProductOrganizeThinking = z.infer<typeof productOrganizeThinkingSchema>
export const knowledgePipelineInputSchema = z.discriminatedUnion('action', [
  // 商品学习先冻结来源与调用预算；启动只接受该估算，不接受渲染层提供学习正文。
  z
    .object({
      action: z.literal('product-estimate'),
      storeId: identity,
      bindingId: identity,
      mode: z.enum(['quick', 'standard', 'high']).default('standard'),
      force: z.boolean().default(false),
      sourceId: identity.optional(),
      imagesOnly: z.boolean().default(false),
      // 新选择随估算冻结；旧调用和历史任务仍默认有限且不自动重试。
      unlimitedCalls: z.boolean().default(false),
      autoRetry: z.boolean().default(false),
      // 新版商品面板显式启用集中人工补充；旧调用省略时保留原任务兼容语义。
      collectQuestions: z.boolean().default(false),
    })
    .strict(),
  z
    .object({
      action: z.literal('product-start'),
      storeId: identity,
      bindingId: identity,
      estimateId: identity,
    })
    .strict(),
  z
    .object({
      action: z.literal('recognize-images'),
      storeId: identity,
      bindingIds: ids,
      sourceIds,
    })
    .strict(),
  z
    .object({
      action: z.literal('catalog-thumbnail'),
      storeId: identity,
      scopeToken: identity,
      identityVersion: identity,
      productId: identity,
    })
    .strict(),
  z
    .object({
      action: z.literal('preview-import'),
      storeId: identity,
      sourceIds,
      bindingIds: ids.default([]),
    })
    .strict(),
  z
    .object({
      action: z.literal('archive-chat'),
      storeId: identity,
      from: z.number().int().nonnegative(),
      to: z.number().int().nonnegative(),
    })
    .strict(),
  z.object({ action: z.literal('store-materials'), storeId: identity }).strict(),
  z
    .object({
      action: z.literal('save-image-descriptions'),
      storeId: identity,
      bindingId: identity,
      items: z
        .array(
          z
            .object({
              sourceId: identity,
              description: z.string().trim().min(1).max(30000),
              expectedSourceRevision: z.number().int().positive().optional(),
              expectedAssetId: identity.optional(),
            })
            .strict(),
        )
        .min(1)
        .max(500),
    })
    .strict(),
  z
    .object({
      action: z.literal('train-image-description'),
      storeId: identity,
      bindingId: identity,
      sourceId: identity,
      expectedSourceRevision: z.number().int().positive().optional(),
      expectedAssetId: identity.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('train-product-knowledge'),
      storeId: identity,
      bindingId: identity,
    })
    .strict(),
  z.object({ action: z.literal('review-targets'), storeId: identity, entryIds: ids }).strict(),
  z
    .object({
      action: z.literal('resolve-uncertain'),
      storeId: identity,
      jobId: identity,
      decision: z.enum(['retry', 'skip']),
    })
    .strict(),
  z.object({ action: z.literal('capabilities'), storeId: identity }).strict(),
  z
    .object({
      action: z.literal('catalog'),
      storeId: identity,
      search: z.string().max(1000).default(''),
      cursor: z.string().max(4000).default(''),
    })
    .strict(),
  z
    .object({
      action: z.literal('choose-sources'),
      storeId: identity,
      bindingId: identity.optional(),
    })
    .strict(),
  // 源码 GM 登记的模拟验收店固定样例；主进程额外校验源码模式与登记元数据。
  z.object({ action: z.literal('simulation-sources'), storeId: identity }).strict(),
  z
    .object({ action: z.literal('estimate'), storeId: identity, bindingIds: ids, sourceIds })
    .strict(),
  z
    .object({
      action: z.literal('start'),
      storeId: identity,
      kind: z.enum(['collect', 'learn', 'import', 'daily-check']),
      bindingIds: ids.default([]),
      sourceIds: sourceIds.default([]),
      catalog: z
        .object({
          identityVersion: identity,
          scopeToken: identity,
          productIds: ids,
          allMatching: z.boolean().default(false),
          total: z.number().int().nonnegative().nullable(),
        })
        .strict()
        .optional(),
      estimateId: identity.optional(),
    })
    .strict(),
  z.object({ action: z.literal('pause'), storeId: identity, jobId: identity }).strict(),
  z.object({ action: z.literal('resume'), storeId: identity, jobId: identity }).strict(),
  z.object({ action: z.literal('cancel'), storeId: identity, jobId: identity }).strict(),
  z.object({ action: z.literal('retry-received'), storeId: identity, jobId: identity }).strict(),
  z
    .object({
      action: z.literal('product-collect-questions'),
      storeId: identity,
      jobId: identity,
      expectedRevision: z.number().int().positive(),
    })
    .strict(),
  z
    .object({ action: z.literal('product-review-read'), storeId: identity, jobId: identity })
    .strict(),
  z
    .object({
      action: z.literal('product-review-save'),
      storeId: identity,
      jobId: identity,
      expectedReviewRevision: z.number().int().nonnegative(),
      sourceFingerprint: z.string().min(1).max(256),
      answers: z.array(productHumanAnswerSchema).min(1).max(20000),
    })
    .strict(),
  z
    .object({
      action: z.literal('product-review-auto-fill'),
      storeId: identity,
      jobId: identity,
      expectedReviewRevision: z.number().int().nonnegative(),
      sourceFingerprint: z.string().min(1).max(256),
      requestId: identity,
    })
    .strict(),
  z
    .object({
      action: z.literal('product-review-organize'),
      storeId: identity,
      jobId: identity,
      expectedReviewRevision: z.number().int().nonnegative(),
      sourceFingerprint: z.string().min(1).max(256),
      requestId: identity,
      // 旧调用省略时保持原禁用思考行为。
      thinking: productOrganizeThinkingSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('product-review-organize-read'),
      storeId: identity,
      jobId: identity,
    })
    .strict(),
  z
    .object({
      action: z.literal('product-review-organize-save'),
      storeId: identity,
      jobId: identity,
      // 子任务CAS：只允许基于界面读到的版本保存，避免覆盖另一个窗口的修改。
      expectedJobRevision: z.number().int().positive(),
      text: z.string().trim().min(1).max(200000),
    })
    .strict(),
  z
    .object({
      action: z.literal('product-review-organize-approve'),
      storeId: identity,
      jobId: identity,
    })
    .strict(),
  z
    .object({
      action: z.literal('product-review-organize-withdraw'),
      storeId: identity,
      jobId: identity,
    })
    .strict(),
  // 整件商品训练稿：按商品绑定读取/保存/审核，与整理子任务的存储和发布语义一致。
  z
    .object({
      action: z.literal('product-training-read'),
      storeId: identity,
      bindingId: identity,
    })
    .strict(),
  z
    .object({
      action: z.literal('product-training-save'),
      storeId: identity,
      bindingId: identity,
      expectedJobRevision: z.number().int().positive(),
      text: z.string().trim().min(1).max(200000),
    })
    .strict(),
  z
    .object({
      action: z.literal('product-training-approve'),
      storeId: identity,
      bindingId: identity,
    })
    .strict(),
  z
    .object({
      action: z.literal('product-training-withdraw'),
      storeId: identity,
      bindingId: identity,
    })
    .strict(),
  z
    .object({
      action: z.literal('product-review-complete'),
      storeId: identity,
      jobId: identity,
      expectedReviewRevision: z.number().int().nonnegative(),
      sourceFingerprint: z.string().min(1).max(256),
      requestId: identity,
    })
    .strict(),
])
export type KnowledgePipelineInput = z.input<typeof knowledgePipelineInputSchema>
export interface KnowledgePipelineCapabilities {
  catalog: boolean
  collect: boolean
  import: boolean
  learn: boolean
  dailyCheck: boolean
  reason: string
}
// Stored in the collection checkpoint alongside the completed product IDs.
export const knowledgeCollectionResultsSchema = z
  .array(
    z
      .object({
        productId: identity,
        title: z.string().min(1).max(1000),
        detail: z.enum(['complete', 'partial', 'unavailable']),
        skuCount: z.number().int().nonnegative().nullable(),
        skuPrices: z.number().int().nonnegative(),
        skuStocks: z.number().int().nonnegative(),
        thumbnailAssetId: z.string().optional(),
        acquiredImages: z.number().int().nonnegative(),
        expectedImages: z.number().int().nonnegative(),
        limitations: z.array(z.string()),
        sections: productCollectionCoverageSchema.optional(),
      })
      .strict(),
  )
  .max(1000)
export type KnowledgeCollectionResult = z.infer<typeof knowledgeCollectionResultsSchema>[number]

// 采集诊断只保存步骤和脱敏错误，不包含页面正文、请求头或平台凭据。
export const knowledgeCollectionDiagnosticSchema = z
  .object({
    at: z.number().int().nonnegative(),
    step: z.string().max(100),
    status: z.enum(['started', 'succeeded', 'failed', 'info']),
    message: z.string().max(1600),
    path: z.string().max(300).default(''),
  })
  .strict()
export const knowledgeCollectionDiagnosticsSchema = z
  .array(knowledgeCollectionDiagnosticSchema)
  .max(80)
export type KnowledgeCollectionDiagnostic = z.infer<typeof knowledgeCollectionDiagnosticSchema>

export interface KnowledgeCatalogPage {
  identityVersion: string
  scopeToken: string
  items: {
    productId: string
    title: string
    merchantCode?: string
    imported?: boolean
    hasThumbnail?: boolean
    thumbnailAssetId?: string
  }[]
  nextCursor: string | null
  total: number | null
  complete: boolean
  range: string
}
export interface KnowledgeEstimate {
  estimateId: string
  sources: number
  images: number
  characters: number
  estimatedTokens: number
  message: string
}
/** Token 为本地估算；供应商实耗只能在实际响应提供 usage 后单独展示。 */
export interface ProductLearningEstimate extends KnowledgeEstimate {
  bindingId: string
  mode: 'quick' | 'standard' | 'high'
  inputFingerprint: string
  imagesReused: number
  expectedCalls: number
  maxCalls: number
  /** maxCalls始终是数字估算；unlimitedCalls=true时不作为任务硬上限。 */
  unlimitedCalls?: boolean
  autoRetry?: boolean
  cachedResult: boolean
  stages: { image: number; fusion: number; validation: number; repair: number; revisit: number }
  warnings: string[]
}
/** 只读结果：表格正文来自子任务检查点，不含内部ID、证据或提示词。 */
export const productOrganizeStatusSchema = z.enum([
  'none',
  'queued',
  'running',
  'paused',
  'needs-confirmation',
  'failed',
  'succeeded',
  'cancelled',
])
export const productOrganizeReadSchema = z
  .object({
    jobId: identity.nullable(),
    status: productOrganizeStatusSchema,
    text: z.string().max(200000),
    error: z.string().max(10000),
    // 只有当前正式指针仍是本次整理发布的版本时才为true；撤回或换包立即失效。
    approved: z.boolean(),
    publishedVersionId: identity.nullable(),
    // 子任务当前版本：人工修改保存用它做CAS；没有整理子任务时为空。
    revision: z.number().int().positive().nullable(),
  })
  .strict()
export type ProductOrganizeRead = z.infer<typeof productOrganizeReadSchema>
export interface KnowledgePipelineResults {
  'product-estimate': ProductLearningEstimate
  'product-start': { jobId: string }
  'recognize-images': KnowledgeOcrPreview
  'catalog-thumbnail': { assetId: string }
  'review-targets': { targets: Record<string, string> }
  'store-materials': { sourceIds: string[] }
  'save-image-descriptions': { saved: number; items: { sourceId: string; imagePath: string }[] }
  'train-image-description': { sourceId: string; imagePath: string; description: string }
  'train-product-knowledge': { content: string }
  'preview-import': KnowledgeImportPreview
  'archive-chat': { sourceIds: string[]; range: string }
  'resolve-uncertain': { jobId: string }
  capabilities: KnowledgePipelineCapabilities
  catalog: KnowledgeCatalogPage
  'choose-sources': { sourceIds: string[] }
  'simulation-sources': {
    sourceIds: string[]
    platform: string
    fixture: string
    label: string
    files: number
  }
  estimate: KnowledgeEstimate
  start: { jobId: string }
  pause: { jobId: string }
  resume: { jobId: string }
  cancel: { jobId: string }
  'retry-received': { jobId: string }
  'product-collect-questions': { jobId: string }
  'product-review-read': ProductHumanReviewView
  'product-review-save': ProductHumanReviewView
  'product-review-complete': { jobId: string; parentJobId: string }
  'product-review-auto-fill': { jobId: string; parentJobId: string }
  'product-review-organize': { jobId: string; parentJobId: string }
  'product-review-organize-read': ProductOrganizeRead
  'product-review-organize-save': { jobId: string; revision: number }
  'product-review-organize-approve': {
    jobId: string
    publishedVersionId: string
    previousPublishedVersionId: string | null
  }
  'product-review-organize-withdraw': { jobId: string; withdrawn: true }
  'product-training-read': ProductOrganizeRead
  'product-training-save': { jobId: string; revision: number }
  'product-training-approve': {
    jobId: string
    publishedVersionId: string
    previousPublishedVersionId: string | null
  }
  'product-training-withdraw': { jobId: string; withdrawn: true }
}
export interface KnowledgeOcrPreview {
  engine: string
  images: number
  characters: number
  items: {
    sourceId: string
    imageAssetId: string
    tileAssetId: string
    image: number
    tile: number
    text: string
  }[]
}
export interface KnowledgeImportPreview {
  previewId: string
  files: number
  parts: number
  duplicates: number
  encodings: string[]
  warnings: string[]
  rows: {
    label: string
    target: string
    locator: import('./knowledge').KnowledgeSourceLocator
    text: string
    duplicate: boolean
    kind: string
  }[]
}
