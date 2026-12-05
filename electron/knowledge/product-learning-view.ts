import type { KnowledgeRepository } from './repository'
import type { KnowledgeJob } from '../../src/shared/contracts/knowledge'
import type {
  ProductImageLearningSource,
  ProductImageLearningView,
} from '../../src/shared/contracts/product-knowledge'
import { projectProductLearningProgress } from '../../src/shared/knowledge/product-learning-progress'
import { collectorMaterialLabels } from './collector-materials'
import { z } from 'zod'
import { productKnowledgeHash } from './product-pack'
import { validateProductKnowledgeStructure } from '../../src/shared/knowledge/product-package'
import type { ProductLearningProgress } from '../../src/shared/contracts/product-knowledge'

/** 复用结果只读核实，不能根据可编辑任务payload伪造版本已通过或补写旧批次。 */
function verifiedReusedVersion(
  repo: KnowledgeRepository,
  job: KnowledgeJob,
  bindingId: string,
): ProductLearningProgress['reusedVersion'] {
  const reusedId = job.payload.reusedVersionId
  if (
    job.status !== 'succeeded' ||
    job.checkpoint.stage !== 'done' ||
    typeof reusedId !== 'string' ||
    !reusedId ||
    job.checkpoint.draftId !== reusedId ||
    job.checkpoint.submittedCalls !== 0 ||
    job.payload.force === true ||
    job.payload.imagesOnly === true
  )
    return
  const usage = z
    .object({ actualCalls: z.literal(0), unknownCalls: z.literal(0) })
    .passthrough()
    .safeParse(job.checkpoint.usage)
  if (!usage.success) return
  try {
    const root = repo.getBinding(bindingId)
    if (!root?.active || root.skuId || root.storeId !== job.storeId) return
    const view = repo.productPacks.read(bindingId)
    const version = [view.draft, view.state.withdrawn ? null : view.published].find(
      (value) => value?.id === reusedId,
    )
    if (
      !version ||
      version.bindingId !== root.id ||
      version.storeId !== root.storeId ||
      version.productId !== root.productId ||
      version.inputFingerprint !== job.payload.inputFingerprint ||
      version.contentHash !== productKnowledgeHash(version.content) ||
      version.validation.status !== 'passed' ||
      version.validation.errors.length ||
      version.validation.strategy !== job.payload.mode ||
      version.validation.checkedContentHash !== version.contentHash ||
      version.validation.checkedInputFingerprint !== version.inputFingerprint ||
      validateProductKnowledgeStructure(version.content).length ||
      version.content.inputs.some((input) => !repo.productPacks.inputCurrent(input, bindingId))
    )
      return
    return {
      id: version.id,
      phase: version.phase,
      strategy: version.validation.strategy,
      independentChecks: version.validation.independentChecks,
    }
  } catch {
    // 来源/版本不可核实只使复用标记失效；不回填成功，也不触发任务或模型请求。
    return
  }
}

/** 图片标签从当前本店商品/SKU来源核实；像素结果本身不携带商品适用范围。 */
function currentSourceLocations(repo: KnowledgeRepository, bindingId: string) {
  const root = repo.getBinding(bindingId)
  const byHash = new Map<string, ProductImageLearningSource[]>()
  if (!root?.active || root.skuId) return byHash
  for (const binding of repo
    .listBindings()
    .filter((item) => item.storeId === root.storeId && item.productId === root.productId)) {
    for (const source of repo.listSources({ storeId: root.storeId, bindingId: binding.id })) {
      if (
        source.removed ||
        !source.label.startsWith(collectorMaterialLabels.imageDescriptionPrefix)
      )
        continue
      try {
        const material = repo.imageTrainingMaterial(binding.id, source.id)
        const asset = repo.row<{ sha256: string }>('assets', material.assetId)
        if (!asset) continue
        const values = byHash.get(asset.sha256) ?? []
        const label = source.label.slice(collectorMaterialLabels.imageDescriptionPrefix.length)
        values.push({
          sourceId: source.id,
          imagePath: material.imagePath,
          label,
          skuIds: binding.skuId ? [binding.skuId] : [],
        })
        byHash.set(asset.sha256, values)
      } catch {
        // 重采缺图、移除或范围变化时不把旧缓存冒充当前来源；历史结果仍可单独查看。
      }
    }
  }
  return byHash
}
export function productImageLearningViews(
  repo: KnowledgeRepository,
  bindingId: string,
): ProductImageLearningView[] {
  const byHash = currentSourceLocations(repo, bindingId)
  return repo.productPacks.images(bindingId).map((result) => ({
    ...result,
    displaySources: byHash.get(result.contentHash) ?? [],
  }))
}

/** 新字段只在受信查询结果附加，既有持久job和学习状态机保持原样。 */
export function productLearningJobView(
  repo: KnowledgeRepository,
  job: KnowledgeJob,
  cache = new Map<string, ProductImageLearningView[]>(),
): KnowledgeJob {
  // 历史异常检查点不能导致页面崩溃；这里只规范只读DTO，绝不修写任务或重放模型。
  const payload = z.record(z.string(), z.unknown()).safeParse(job.payload)
  const checkpoint = z.record(z.string(), z.unknown()).safeParse(job.checkpoint)
  job = {
    ...job,
    payload: payload.success ? payload.data : {},
    checkpoint: checkpoint.success ? checkpoint.data : {},
  }
  // 常驻任务列表只携带数量；集中问题/回答和批次候选必须通过按需受信读取取得。
  const publicCheckpoint = { ...job.checkpoint }
  const publicPayload = { ...job.payload }
  delete publicCheckpoint.humanReview
  delete publicCheckpoint.batchResults
  delete publicCheckpoint.autoFillSuggestions
  delete publicCheckpoint.autoFillIssues
  if (
    publicPayload.automaticFill &&
    typeof publicPayload.automaticFill === 'object' &&
    'parentJobId' in publicPayload.automaticFill
  )
    publicPayload.automaticFill = { parentJobId: publicPayload.automaticFill.parentJobId }
  // 整理子任务公开视图只留父任务关联；提示词、正文以外的内部字段不外泄。
  if (
    publicPayload.organize &&
    typeof publicPayload.organize === 'object' &&
    'parentJobId' in publicPayload.organize
  )
    publicPayload.organize = { parentJobId: publicPayload.organize.parentJobId }
  // AI整理正文与人工修改只经 organize-read 按需读取，常驻任务列表不携带。
  delete publicCheckpoint.organizeText
  delete publicCheckpoint.organizeEditedText
  const collectPath =
    !!job.payload.automaticFill ||
    job.payload.collectQuestions === true ||
    job.checkpoint.collectQuestions === true ||
    job.checkpoint.humanReview !== undefined ||
    typeof job.payload.parentJobId === 'string'
  if (job.payload.productLearning === true && collectPath) {
    // 仅收紧新版集中流程；旧公开任务字段保持兼容。所有控制计数先由下方原始job投影。
    for (const key of ['inputs', 'completionContexts', 'resolvedUnknowns'])
      delete publicPayload[key]
    for (const key of [
      'content',
      'batches',
      'response',
      'manualRegeneration',
      'issues',
      'globalIssues',
    ])
      delete publicCheckpoint[key]
    const image = z.record(z.string(), z.unknown()).safeParse(publicCheckpoint.image)
    if (image.success) {
      const publicImage = { ...image.data }
      delete publicImage.responses
      publicCheckpoint.image = publicImage
    }
  }
  const publicJob =
    job.payload.productLearning === true
      ? { ...job, payload: publicPayload, checkpoint: publicCheckpoint }
      : 'ahead' in job.checkpoint
        ? {
            ...job,
            checkpoint: Object.fromEntries(
              Object.entries(job.checkpoint).filter(([key]) => key !== 'ahead'),
            ),
          }
        : job
  const id = job.payload.bindingId
  if (typeof id !== 'string' || job.payload.productLearning !== true) return publicJob
  const root = repo.getBinding(id)
  if (!root?.active || root.skuId || root.storeId !== job.storeId) return publicJob
  let results = cache.get(id)
  if (!results) {
    results = productImageLearningViews(repo, id)
    cache.set(id, results)
  }
  const sources = [...currentSourceLocations(repo, id)].flatMap(([contentHash, locations]) =>
    locations.map((location) => ({ ...location, contentHash })),
  )
  const progress = projectProductLearningProgress(
    job,
    results,
    sources,
    verifiedReusedVersion(repo, job, id),
  )
  return progress ? { ...publicJob, productLearningProgress: progress } : publicJob
}
