import { z } from 'zod'
import type { KnowledgeModelPort } from '../knowledge-runtime'
import { localKnowledgeThinking } from '../product-reply'

const modelSnapshotSchema = z.object({
  config: z.object({
    ai: z.object({
      provider: z.string().optional(),
      baseUrl: z.string(),
      model: z.string(),
    }),
  }),
})

/** 模型策略读取主进程原始配置；界面快照会剥除provider，不能据此判断传输协议。 */
export function createKnowledgeModelCompletion(options: {
  complete: KnowledgeModelPort['complete']
  mode(): 'local' | 'managed'
  snapshot(): unknown
}): KnowledgeModelPort['complete'] {
  return (input) => {
    // 宿主任务策略不是供应商协议：所有模式和用途都先剥除，防止端口透传私有字段。
    const { localLearningThinking, reasoningEffort, ...request } = input
    if (options.mode() !== 'local') return options.complete(request)
    // 显式选择高/最大时只发标准reasoning_effort，不能再让默认禁思考覆盖它；
    // 显式关闭必须真的发出禁思考，不能因端点默认策略被供应商重新开启。
    if (reasoningEffort === 'high' || reasoningEffort === 'max')
      return options.complete({ ...request, reasoningEffort })
    if (reasoningEffort === 'off')
      return options.complete({ ...request, thinking: { type: 'disabled' } })
    if (request.purpose === 'learning' && localLearningThinking === 'provider-default') {
      // 明确省略禁思考选项以沿用服务端默认；不发送enabled，也不推断实际思考能力。
      return options.complete({ ...request, thinking: undefined })
    }
    // 只投影三个非敏感策略字段，不把完整快照、凭据或配置传给模型。
    const snapshot = modelSnapshotSchema.safeParse(options.snapshot())
    const thinking = snapshot.success
      ? localKnowledgeThinking(snapshot.data.config.ai, request.purpose)
      : undefined
    return options.complete({ ...request, thinking })
  }
}
