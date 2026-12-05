import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ModelMessages } from '../context-compression'
import type { KnowledgeModelPort } from '../knowledge-runtime'
import type { KnowledgeRepository } from './repository'
import { collectorMaterialLabels } from './collector-materials'
import { imageParts } from './sources'
import { LEARNING_BODY_BYTES, MAX_LEARNING_IMAGES } from './learning-image-budget'
import { learningSubmissionClock, withKnowledgeLearningSlot } from './image-understanding'

/**
 * 固定训练指令。商品卡「编辑」里的训练说明与「图片训练 JSONL」导出共用同一份文本，
 * 保证模型输出、人工填写和导出示例属于同一契约。
 */
export const IMAGE_TRAINING_INSTRUCTION =
  "你是一个专业的电商AI知识库。你的任务是根据用户提供的图片本地路径（JSON格式），用文字详细描述该图片的内容。请严格遵守以下规则：1. 输出的结果必须是合法的JSON格式，且必须包含 'image_path' 和 'description' 两个字段。2. 输出的 'image_path' 必须与输入的 'image_path' 完全一致（包括大小写、斜杠和扩展名）。3. 如果输入的路径无效、格式错误或无法找到对应的图片描述，请直接返回 {\"error\": \"未找到该图片的描述信息\"}，严禁编造不存在的图片内容。"
const trainingOutputSchema = z.union([
  z.object({ image_path: z.string(), description: z.string().trim().min(1).max(30000) }).strict(),
  z.object({ error: z.literal('未找到该图片的描述信息') }).strict(),
])
const exampleLimit = 5

/**
 * 图片训练说明的写入与单图训练。训练一次只发一张图，由界面逐张确认和推进，
 * 避免把整件商品的图片一次性提交成不可取消的批量付费请求。
 */
export function createKnowledgeImageTraining(options: {
  repository: KnowledgeRepository
  model: KnowledgeModelPort
  assertActive(): void
  changed(): void
  /** 实际应用委派统一持久任务；旧兼容调用仍受提交前版本及字节CAS保护。 */
  understandImage?(
    bindingId: string,
    sourceId: string,
  ): Promise<{ sourceId: string; imagePath: string; description: string }>
}) {
  function save(
    bindingId: string,
    items: ReadonlyArray<{
      sourceId: string
      description: string
      expectedSourceRevision?: number
      expectedAssetId?: string
    }>,
  ) {
    options.assertActive()
    const saved: { sourceId: string; imagePath: string }[] = []
    for (const item of items) {
      options.assertActive()
      const written = options.repository.saveImageTrainingDescription({
        bindingId,
        ...item,
        origin: 'manual',
      })
      saved.push({ sourceId: item.sourceId, imagePath: written.imagePath })
    }
    if (saved.length) options.changed()
    return { saved: saved.length, items: saved }
  }
  async function train(bindingId: string, sourceId: string) {
    options.assertActive()
    if (options.understandImage) return options.understandImage(bindingId, sourceId)
    const material = options.repository.imageTrainingMaterial(bindingId, sourceId)
    const vision = options.model.vision()
    if (!vision.supported) throw Error(vision.reason || '当前模型不支持图片描述')
    const examples = options.repository
      .listImageTrainingDescriptions(bindingId)
      .filter((row) => row.imagePath !== material.imagePath)
      .slice(-exampleLimit)
    const repository = options.repository
    const managed = options.model.prepareLearning
    const selected = repository.getSource(sourceId)
    const binding = repository.getBinding(bindingId)!
    const owner = selected?.bindingId ? repository.getBinding(selected.bindingId) : undefined
    if (
      !owner?.active ||
      owner.storeId !== binding.storeId ||
      owner.productId !== binding.productId
    )
      throw Error('所选图片不属于当前商品')

    // Authorize against the same collected detail source as onboarding. The selected
    // row supplies the exact asset and the path used to save its description.
    const aggregate = managed
      ? repository.listSources({ storeId: binding.storeId }).find((source) => {
          if (
            source.kind !== 'platform' ||
            source.label !== collectorMaterialLabels.images ||
            source.locator.url !== selected?.locator.url ||
            !source.assetIds.includes(material.assetId)
          )
            return false
          const parent = source.bindingId ? repository.getBinding(source.bindingId) : undefined
          return (
            parent?.active &&
            parent.storeId === binding.storeId &&
            parent.productId === binding.productId
          )
        })
      : undefined
    if (
      managed &&
      (!aggregate || selected?.kind !== 'platform' || !selected.assetIds.includes(material.assetId))
    )
      throw Error('所选图片缺少商品详情采集记录，请重新采集该商品图片')

    const prefix: ModelMessages = [
      { role: 'system', content: IMAGE_TRAINING_INSTRUCTION },
      ...examples.flatMap(
        (example): ModelMessages => [
          { role: 'user', content: JSON.stringify({ image_path: example.imagePath }) },
          {
            role: 'assistant',
            content: JSON.stringify({
              image_path: example.imagePath,
              description: example.description,
            }),
          },
        ],
      ),
    ]
    const bytes = repository.readAsset(material.assetId)
    const images = managed
      ? (await imageParts(bytes, selected!.locator, { learning: true })).map((tile) => tile.image!)
      : [{ bytes, mimeType: material.mimeType }]
    const urls = images.map(
      (image) => `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString('base64')}`,
    )
    const makeMessages = (batch: string[]): ModelMessages => [
      ...prefix,
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              image_path: material.imagePath,
              ...(managed
                ? {
                    note: [
                      urls.length > 1 ? '这些图片是同一原图的连续区域，仅描述本次提供的区域。' : '',
                      '描述直接可见的商品部件、规格和位置关系。逐字记录清晰可见的文字，不推测看不清的内容。',
                    ].join(''),
                  }
                : {}),
            }),
          },
          ...batch.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
        ],
      },
    ]
    const batches: string[][] = []
    const maxImages = Math.min(MAX_LEARNING_IMAGES, vision.maxImages)
    let batch: string[] = []
    for (const url of urls) {
      const fits = (items: string[]) =>
        !managed || Buffer.byteLength(JSON.stringify(makeMessages(items))) <= LEARNING_BODY_BYTES
      if (!fits([url])) throw Error('图片分块超过模型请求体积限制，请缩小图片后重试')
      if (batch.length && (batch.length >= maxImages || !fits([...batch, url]))) {
        batches.push(batch)
        batch = []
      }
      batch.push(url)
    }
    if (batch.length) batches.push(batch)

    function assertCurrent() {
      options.assertActive()
      const current = repository.imageTrainingMaterial(bindingId, sourceId)
      if (current.revision !== material.revision || current.assetId !== material.assetId)
        throw Error('图片来源版本或内容已变化，旧识图结果未写入')
      if (
        aggregate &&
        !repository.sourceRevisionsMatch([{ sourceId: aggregate.id, revision: aggregate.revision }])
      )
        throw Error('商品详情已变化，请重新打开图片训练')
    }
    const approval = aggregate
      ? await options.model.prepareLearning?.({ sourceId: aggregate.id, withImages: true })
      : undefined
    if (approval && batches.length > approval.maxCallsPerProduct)
      throw Error('图片分块请求数超过当前商品学习额度')
    const policy = managed ? null : await options.model.learningPolicy?.()
    const submission = learningSubmissionClock(repository)
    const ownerId = randomUUID()
    const descriptions: string[] = []
    for (const batch of batches) {
      const messages = makeMessages(batch)
      let response: string
      try {
        const complete = () =>
          options.model.complete({
            messages,
            maxTokens: 2048,
            ...(aggregate
              ? {
                  learning: {
                    sourceId: aggregate.id,
                    withImages: true,
                    beforeSubmit(limit: { maxCallsPerProduct: number }) {
                      assertCurrent()
                      if (batches.length > limit.maxCallsPerProduct)
                        throw Error('图片分块请求数超过当前商品学习额度')
                      submission.nextAt =
                        Date.now() + Math.max(1000, options.model.minimumIntervalMs?.() ?? 0)
                      if (submission.pending === ownerId) submission.pending = undefined
                    },
                  },
                }
              : policy
                ? {
                    purpose: 'learning' as const,
                    policyVersion: policy.version,
                    learningSource: 'pdd_detail_image' as const,
                  }
                : {}),
          })
        response = aggregate
          ? await withKnowledgeLearningSlot({
              current: () => {
                assertCurrent()
                return true
              },
              concurrency: approval?.maxConcurrency ?? 1,
              receptionBusy: options.model.receptionBusy,
              canStart: () => submission.pending === undefined && Date.now() >= submission.nextAt,
              work: async () => {
                submission.pending = ownerId
                try {
                  return await complete()
                } finally {
                  if (submission.pending === ownerId) submission.pending = undefined
                }
              },
            })
          : await complete()
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw Error(
          /fetch failed|ECONNREFUSED|ENOTFOUND|ECONNRESET|network|timed? ?out/i.test(detail)
            ? '模型请求失败：连接不上当前模型服务，请确认本机模型代理已启动或设置中的模型地址可用。'
            : `模型请求失败：${detail}`,
        )
      }
      assertCurrent()
      let parsed: unknown
      try {
        parsed = JSON.parse(response)
      } catch {
        throw Error('模型没有返回合法JSON，未写入知识库')
      }
      const output = trainingOutputSchema.safeParse(parsed)
      if (!output.success) throw Error('模型返回内容不符合训练格式，未写入知识库')
      if ('error' in output.data) throw Error(output.data.error)
      if (output.data.image_path !== material.imagePath)
        throw Error('模型返回的 image_path 与图片来源不一致，未写入知识库')
      descriptions.push(output.data.description)
    }
    const description = descriptions.join('\n')
    if (description.length > 30000) throw Error('图片说明超过长度限制，未写入知识库')
    const written = options.repository.saveImageTrainingDescription({
      bindingId,
      sourceId,
      description,
      origin: 'model',
      expectedSourceRevision: material.revision,
      expectedAssetId: material.assetId,
    })
    options.changed()
    return { sourceId, imagePath: written.imagePath, description }
  }
  return { save, train }
}
