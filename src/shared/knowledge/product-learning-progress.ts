import { z } from 'zod'
import type { KnowledgeJob } from '../contracts/knowledge'
import { productHumanReviewStateSchema } from '../contracts/product-human-review'
import {
  productLearningProgressSchema,
  type ImageLearningResult,
  type ProductLearningProgress,
  type ProductImageLearningSource,
} from '../contracts/product-knowledge'

const count = z.number().int().nonnegative()
const imagePlan = z
  .object({
    sourceId: z.string().max(200),
    imagePath: z.string().max(1000),
    skuIds: z.array(z.string().max(200)).max(1000).default([]),
    cacheKey: z.string().max(200),
    contentHash: z.string().max(200),
    tileAssetIds: z.array(z.string().max(200)).max(500).default([]),
  })
  .passthrough()
const planSchema = z
  .object({
    productLearning: z.literal(true),
    images: z.array(imagePlan).max(50000),
    imageBindings: z.array(imagePlan).max(50000),
    force: z.boolean().default(false),
    imagesOnly: z.boolean().default(false),
    collectQuestions: z.boolean().default(false),
    previousSubmittedCalls: count.optional(),
    humanRound: count.optional(),
    batchInputIds: z.array(z.array(z.string())).max(50000).default([]),
    mode: z.enum(['quick', 'standard', 'high']),
    reusedVersionId: z.string().nullable().optional(),
  })
  .passthrough()
const checkpointSchema = z
  .object({
    stage: z.string().max(50).default('image'),
    state: z.string().max(50).default('ready'),
    collectQuestions: z.boolean().optional(),
    image: z
      .object({ imageIndex: count.default(0), tileIndex: count.default(0) })
      .passthrough()
      .default({ imageIndex: 0, tileIndex: 0 }),
    imageResultIds: z.array(z.string()).default([]),
    batches: z.array(z.unknown()).default([]),
    batchResults: z.array(z.object({ batchIndex: count })).default([]),
    batchIndex: count.default(0),
    batchInputIds: z.array(z.array(z.string())).default([]),
    submittedCalls: count.default(0),
    totalRetries: count.default(0),
    manualRegenerations: count.default(0),
    independentChecks: count.default(0),
    draftId: z.string().optional(),
    modelElapsedMs: z.number().nonnegative().optional(),
    responseOutputTokens: z.number().int().positive().optional(),
    content: z.unknown().optional(),
  })
  .passthrough()

/** 已遍历不等于完整理解：只有当前像素缓存的complete/stop才能计入图片完成数。 */
export function projectProductLearningProgress(
  job: KnowledgeJob,
  results: readonly ImageLearningResult[],
  currentSources: readonly (Pick<
    ProductImageLearningSource,
    'sourceId' | 'imagePath' | 'skuIds'
  > & { contentHash: string })[] = [],
  verifiedReuse?: ProductLearningProgress['reusedVersion'],
): ProductLearningProgress | null {
  // 自动答疑与知识库整理都只是附属建议/整理任务，不能投影为整商品学习完成或可审核知识包。
  if (job.payload.automaticFill || job.payload.organize) return null
  const plan = planSchema.safeParse(job.payload),
    checkpoint = checkpointSchema.safeParse(job.checkpoint)
  if (job.kind !== 'learn' || !plan.success || !checkpoint.success) return null
  const data = plan.data,
    cp = checkpoint.data
  const claimsReuse = !!data.reusedVersionId && job.status === 'succeeded'
  const usage = z
    .object({ actualCalls: z.literal(0), unknownCalls: z.literal(0) })
    .passthrough()
    .safeParse(job.checkpoint.usage)
  // payload只声明复用意图；必须有主进程核实的版本证据，且本任务真实零提交才能显示复用成功。
  const reusedVersion =
    verifiedReuse &&
    claimsReuse &&
    cp.stage === 'done' &&
    cp.draftId === data.reusedVersionId &&
    verifiedReuse.id === cp.draftId &&
    job.checkpoint.submittedCalls === 0 &&
    usage.success &&
    !data.force &&
    !data.imagesOnly
      ? verifiedReuse
      : undefined
  const unverifiedReuse = claimsReuse && !reusedVersion
  const active = ['queued', 'running'].includes(job.status)
  const blocked = ['failed', 'paused', 'needs-confirmation', 'cancelled'].includes(job.status)
  const parsedReview = productHumanReviewStateSchema.safeParse(job.checkpoint.humanReview)
  const humanReview = parsedReview.success ? parsedReview.data : undefined
  // 旧任务升级只追加检查点标记，不改估算时冻结的历史payload。
  const effectiveCollect = data.collectQuestions || cp.collectQuestions === true || !!humanReview
  const questionIds = new Set(humanReview?.questions.map((question) => question.id))
  const latest = new Map<string, ImageLearningResult>()
  for (const result of results)
    if (!latest.has(result.cacheKey)) latest.set(result.cacheKey, result)
  const processed = new Set(cp.imageResultIds)
  const imageItems: ProductLearningProgress['images']['items'] = data.images.map((image, index) => {
    const result = latest.get(image.cacheKey)
    const current = cp.stage === 'image' && index === cp.image.imageIndex
    const sourceLocations = data.imageBindings
      .filter((item) => item.cacheKey === image.cacheKey)
      .map(({ sourceId, imagePath, skuIds }) => ({ sourceId, imagePath, skuIds }))
    const scopeCurrent =
      sourceLocations.length > 0 &&
      sourceLocations.every((source) =>
        currentSources.some(
          (now) =>
            now.sourceId === source.sourceId &&
            now.imagePath === source.imagePath &&
            now.contentHash === image.contentHash &&
            JSON.stringify([...now.skuIds].sort()) === JSON.stringify([...source.skuIds].sort()),
        ),
      )
    const completed =
      scopeCurrent &&
      result?.contentHash === image.contentHash &&
      result.status === 'complete' &&
      result.finishReason === 'stop' &&
      (!data.force || processed.has(result.id))
    return {
      imageIndex: index + 1,
      sourceId: image.sourceId,
      imagePath: image.imagePath,
      skuIds: image.skuIds,
      status: !scopeCurrent
        ? 'stale'
        : completed
          ? 'complete'
          : current
            ? job.status === 'needs-confirmation'
              ? 'unknown'
              : blocked
                ? 'failed'
                : active
                  ? 'processing'
                  : 'pending'
            : result?.status === 'partial' || result?.status === 'legacy'
              ? 'partial'
              : 'pending',
      regionsTotal: image.tileAssetIds.length,
      regionsCompleted: completed
        ? image.tileAssetIds.length
        : current
          ? Math.min(cp.image.tileIndex, image.tileAssetIds.length)
          : 0,
      ...(result ? { resultId: result.id } : {}),
      sourceLocations,
    }
  })
  const currentImage = cp.stage === 'image' ? imageItems[cp.image.imageIndex] : undefined
  const batchInputIds = cp.batchInputIds.length ? cp.batchInputIds : data.batchInputIds
  const fusionTotal = batchInputIds.length
  const receivedReuse =
    !data.imagesOnly &&
    ['fusion', 'repair'].includes(cp.stage) &&
    !!batchInputIds[cp.batchIndex]?.length &&
    job.error.startsWith('图片待核实限制未按unclear保留：')
  // 接收失败只说明可明确恢复；当前批、图片片段与全局校验的付费动作不能混称重新生成。
  const retryTarget =
    job.status !== 'failed' || cp.state !== 'received'
      ? undefined
      : receivedReuse
        ? 'received'
        : !data.imagesOnly &&
            ['fusion', 'repair', 'validation'].includes(cp.stage) &&
            !!batchInputIds[cp.batchIndex]?.length
          ? 'batch'
          : ['image', 'revisit'].includes(cp.stage)
            ? 'image-region'
            : cp.stage === 'validation'
              ? 'check'
              : undefined
  const recordedBatches = new Set(
    cp.batchResults.filter((item) => item.batchIndex < fusionTotal).map((item) => item.batchIndex),
  )
  const processedBatches = Math.min(fusionTotal, Math.max(cp.batchIndex, recordedBatches.size))
  const fusionCompleted = Math.min(
    Math.max(cp.batches.length, recordedBatches.size) +
      (cp.stage === 'validation' && cp.content && !recordedBatches.has(cp.batchIndex) ? 1 : 0),
    fusionTotal,
  )
  // 最后一批候选已生成仍可能校验失败，当前批不能由候选总数是否到顶决定。
  const hasCurrentBatch =
    ['fusion', 'repair', 'validation'].includes(cp.stage) && !!batchInputIds[cp.batchIndex]?.length
  const fusionCurrent = hasCurrentBatch ? cp.batchIndex + 1 : null
  const passedBatches =
    data.mode !== 'quick' && Array.isArray(job.checkpoint.batches)
      ? Math.min(cp.batches.length, fusionTotal)
      : undefined
  const phaseState = (
    started: boolean,
    complete: boolean,
    currently: boolean,
  ): 'pending' | 'running' | 'complete' | 'blocked' =>
    complete
      ? 'complete'
      : (currently || started) && blocked
        ? 'blocked'
        : (currently || started) && active
          ? 'running'
          : 'pending'
  return productLearningProgressSchema.parse({
    stage: cp.stage,
    status: job.status,
    images: {
      total: imageItems.length,
      completed: imageItems.filter((item) => item.status === 'complete').length,
      sourcePositionsTotal: data.imageBindings.length,
      sourcePositionsCovered: imageItems
        .filter((item) => item.status === 'complete')
        .reduce((sum, image) => sum + image.sourceLocations.length, 0),
      duplicateSourcePositions: Math.max(0, data.imageBindings.length - imageItems.length),
      regionsTotal: imageItems.reduce((sum, image) => sum + image.regionsTotal, 0),
      regionsCompleted: imageItems.reduce((sum, image) => sum + image.regionsCompleted, 0),
      current:
        currentImage && currentImage.regionsTotal
          ? {
              sourceId: currentImage.sourceId,
              imagePath: currentImage.imagePath,
              skuIds: currentImage.skuIds,
              imageIndex: currentImage.imageIndex,
              regionIndex: Math.min(cp.image.tileIndex + 1, currentImage.regionsTotal),
              regionCount: currentImage.regionsTotal,
            }
          : null,
      items: imageItems,
    },
    fusion: {
      completed: fusionCompleted,
      total: fusionTotal,
      current: fusionCurrent,
      ...(effectiveCollect ? { processed: processedBatches } : {}),
      status:
        unverifiedReuse || (hasCurrentBatch && blocked)
          ? 'blocked'
          : phaseState(
              fusionCompleted > 0,
              fusionTotal > 0 &&
                (effectiveCollect ? processedBatches : fusionCompleted) === fusionTotal,
              ['fusion', 'repair'].includes(cp.stage),
            ),
    },
    validation: {
      completed: cp.independentChecks,
      ...(passedBatches !== undefined ? { passedBatches } : {}),
      status: unverifiedReuse
        ? 'blocked'
        : phaseState(
            cp.independentChecks > 0,
            job.status === 'succeeded' && !!cp.draftId && data.mode !== 'quick',
            cp.stage === 'validation',
          ),
    },
    review: {
      status:
        !unverifiedReuse && cp.draftId && (!humanReview || humanReview.phase === 'ready-for-review')
          ? 'pending-review'
          : 'not-ready',
    },
    ...(reusedVersion ? { reusedVersion } : {}),
    submittedCalls: cp.submittedCalls,
    ...(data.previousSubmittedCalls !== undefined
      ? { previousSubmittedCalls: data.previousSubmittedCalls }
      : {}),
    ...(data.humanRound !== undefined ? { round: data.humanRound } : {}),
    totalRetries: cp.totalRetries,
    manualRegenerations: cp.manualRegenerations,
    ...(retryTarget ? { retryTarget } : {}),
    ...(humanReview
      ? {
          humanReview: {
            phase: humanReview.phase,
            questionCount: humanReview.questions.length,
            answeredCount: new Set(
              humanReview.answers
                .filter((answer) => questionIds.has(answer.questionId))
                .map((answer) => answer.questionId),
            ).size,
          },
        }
      : {}),
    modelElapsedMs: cp.modelElapsedMs ?? null,
    ...(cp.responseOutputTokens ? { currentOutputTokens: cp.responseOutputTokens } : {}),
  })
}
