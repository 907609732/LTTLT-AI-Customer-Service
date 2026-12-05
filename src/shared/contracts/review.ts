import { z } from 'zod'

export const storeSendModeSchema = z.enum(['review', 'auto'])
export type StoreSendMode = z.infer<typeof storeSendModeSchema>
export interface StoreSendModeState {
  mode: StoreSendMode
  revision: number
}

export const compressionInfoSchema = z.object({
  triggered: z.boolean(),
  beforeTokens: z.number(),
  afterTokens: z.number(),
  triggerTokens: z.number(),
  targetTokens: z.number(),
  tokenizer: z.string(),
  keptMessages: z.number(),
  summary: z.string(),
  clipped: z.boolean(),
})
export type CompressionInfo = z.infer<typeof compressionInfoSchema>
export const messageAiSchema = z.object({
  stage: z.enum([
    'unknown',
    'waiting',
    'blocked',
    'preparing',
    'requesting',
    'generated',
    'confirming',
    'sending',
    'sent',
    'skipped',
    'failed',
    'canceled',
  ]),
  submitted: z.boolean().nullable(),
  code: z.string(),
  reason: z.string(),
  updatedAt: z.number(),
  traceId: z.string().optional(),
})
export type MessageAiState = z.infer<typeof messageAiSchema>

export const reviewStatusSchema = z.enum([
  'pending',
  'sending',
  'sent',
  'rejected',
  'expired',
  'failed',
])
export const logEntrySchema = z.object({
  ai: messageAiSchema.optional(),
  traceId: z.string().optional(),
  id: z.string(),
  at: z.number(),
  storeId: z.string(),
  storeName: z.string(),
  uid: z.string(),
  buyerName: z.string(),
  kind: z.string(),
  text: z.string(),
})
export const replyProductSchema = z.object({
  productId: z.string().max(100).default(''),
  title: z.string().max(500).default(''),
  // 只接受主进程按同店商品资料解析出的 HTTPS 缩略图；缺失时不伪造占位图。
  imageUrl: z.string().max(2000).optional(),
})
export type ReplyProduct = z.infer<typeof replyProductSchema>

// 商品资料只随现有有界日志传递。快照为空表示本次详情工具未取得可展示的原料。
export const PRODUCT_MATERIAL_TRACE_LIMIT = 16_000
export const productMaterialsTraceSchema = z
  .array(
    z.object({
      callId: z.string().min(1).max(200),
      productId: z.string().min(1).max(200),
      snapshot: z
        .object({
          title: z.string().min(1).max(500),
          revision: z.number().int().positive(),
          body: z.string().max(PRODUCT_MATERIAL_TRACE_LIMIT),
        })
        .nullable(),
    }),
  )
  .max(2)
export type ProductMaterialTrace = z.infer<typeof productMaterialsTraceSchema>[number]

export const modelTraceSchema = z.object({
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
  submittedAt: z.number().optional(),
  durationMs: z.number().nonnegative().optional(),
  purpose: z.enum(['reply', 'compression']).default('reply'),
  compression: compressionInfoSchema.optional(),
  product: replyProductSchema.optional(),
  productRounds: z
    .array(
      z.object({
        round: z.number().int(),
        wire: z.string(),
        productMaterials: productMaterialsTraceSchema.optional(),
        submittedAt: z.number().optional(),
        error: z.string().optional(),
      }),
    )
    .max(8)
    .optional(),
  id: z.string(),
  at: z.number(),
  storeId: z.string(),
  storeName: z.string(),
  uid: z.string(),
  buyerName: z.string(),
  model: z.string(),
  messages: z.string(),
  thread: z.string(),
  reply: z.string(),
  error: z.string(),
})
export const replyReviewSchema = z.object({
  sendMode: storeSendModeSchema.optional(),
  product: replyProductSchema.optional(),
  id: z.string(),
  at: z.number(),
  storeId: z.string(),
  storeName: z.string(),
  uid: z.string(),
  buyerName: z.string(),
  text: z.string(),
  traceId: z.string(),
  status: reviewStatusSchema,
  reason: z.string(),
})
/** 调试只保留本次进程的有界内存；关闭窗口不会批准或丢弃候选。 */
export const reviewSnapshotSchema = z.object({
  logs: z.array(logEntrySchema),
  traces: z.array(modelTraceSchema),
  replies: z.array(replyReviewSchema),
})
export const reviewDecisionSchema = z
  .object({ id: z.string().uuid(), approve: z.boolean() })
  .strict()
export type LogEntry = z.infer<typeof logEntrySchema>
export type ModelTrace = z.infer<typeof modelTraceSchema>
export type ReplyReview = z.infer<typeof replyReviewSchema>
export const emptyReview = () => ({ logs: [], traces: [], replies: [] })
