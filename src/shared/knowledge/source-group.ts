import type { KnowledgeSource } from '../contracts/knowledge'
import { platformProductDetailSchema } from '../contracts/platform-product'

export type KnowledgeSourceGroup = 'current' | 'materials' | 'history'

/** 存储、界面和导出共用分类，完整快照只接受已定义的平台商品契约。 */
export function knowledgeSourceGroup(source: KnowledgeSource): KnowledgeSourceGroup {
  if (source.removed) return 'history'
  if (source.kind === 'platform') {
    try {
      if (platformProductDetailSchema.safeParse(JSON.parse(source.text)).success) return 'current'
    } catch {
      // 纯文本、图片原料和旧目录记录归其他来源。
    }
  }
  return 'materials'
}
