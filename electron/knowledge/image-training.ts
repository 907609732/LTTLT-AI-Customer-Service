import { z } from 'zod'
import type { ModelMessages } from '../context-compression'
import type { KnowledgeModelPort } from '../knowledge-runtime'
import type { KnowledgeRepository } from './repository'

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
    items: ReadonlyArray<{ sourceId: string; description: string }>,
  ) {
    options.assertActive()
    const saved: { sourceId: string; imagePath: string }[] = []
    for (const item of items) {
      options.assertActive()
      const written = options.repository.saveImageTrainingDescription({
        bindingId,
        sourceId: item.sourceId,
        description: item.description,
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
    const messages: ModelMessages = [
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
      {
        role: 'user',
        content: [
          { type: 'text', text: JSON.stringify({ image_path: material.imagePath }) },
          {
            type: 'image_url',
            image_url: {
              url: `data:${material.mimeType};base64,${Buffer.from(
                options.repository.readAsset(material.assetId),
              ).toString('base64')}`,
            },
          },
        ],
      },
    ]
    const policy = await options.model.learningPolicy?.()
    options.assertActive()
    let response: string
    try {
      response = await options.model.complete({
        messages,
        maxTokens: 2048,
        // Managed accounts must apply their learning policy; local key mode has no policy.
        ...(policy
          ? {
              purpose: 'learning' as const,
              policyVersion: policy.version,
              learningSource: 'pdd_detail_image' as const,
            }
          : {}),
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw Error(
        /fetch failed|ECONNREFUSED|ENOTFOUND|ECONNRESET|network|timed? ?out/i.test(detail)
          ? '模型请求失败：连接不上当前模型服务，请确认本机模型代理已启动或设置中的模型地址可用。'
          : `模型请求失败：${detail}`,
      )
    }
    options.assertActive()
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
    const written = options.repository.saveImageTrainingDescription({
      bindingId,
      sourceId,
      description: output.data.description,
      origin: 'model',
      expectedSourceRevision: material.revision,
      expectedAssetId: material.assetId,
    })
    options.changed()
    return { sourceId, imagePath: written.imagePath, description: output.data.description }
  }
  return { save, train }
}
