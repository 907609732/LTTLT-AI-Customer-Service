import type { KnowledgeSourceLocator } from '../contracts/knowledge'

/** 来源在原始文件中的位置；没有可定位信息时表示整份文件已保存。 */
export function sourceFileLabel(locator: KnowledgeSourceLocator) {
  return (
    [
      locator.page && `第${locator.page}页`,
      locator.sheet && `工作表 ${locator.sheet}`,
      locator.row && `第${locator.row}行`,
      locator.column && `第${locator.column}列`,
      locator.line && `文本第${locator.line}行`,
      locator.image && `图片${locator.image}`,
      locator.tile && `分块${locator.tile}`,
      locator.messageId && `消息 ${locator.messageId}`,
    ]
      .filter(Boolean)
      .join(' · ') || '已保存原始文件'
  )
}
