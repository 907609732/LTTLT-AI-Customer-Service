import type { ProductKnowledgePackage } from '../contracts/product-knowledge'

/** 仅消除中英文边界的横向排版空白；不合并ASCII型号内部空格，也不跨行拼接步骤。 */
function anchorSpacing(text: string) {
  return text
    .replace(/(\p{Script=Han})[ \t\u3000]+(?=\S)/gu, '$1')
    .replace(/(\S)[ \t\u3000]+(?=\p{Script=Han})/gu, '$1')
}

/** 数值、单位、约量及范围逐字保护，只允许它们之间的排版空格变化。 */
function containsFactAnchor(text: string, anchor: string) {
  const measure =
    /^(大约|约|不超过|至少|最多|小于|大于|≤|≥|<|>)?[ \t\u3000]*(\d+(?:\.\d+)?)[ \t\u3000]*(mm|cm|kg|mg|g|mAh|mA|MHz|GHz|Hz|V|W|A|GB|MB|℃|°C|元|毫米|厘米|公斤|千克|毫克|克|毫升|小时|分钟|秒|天|年|件|个|张|支|片|套|米|%)[ \t\u3000]*(以内|以下|以上|左右|之内)?$/u.exec(
      anchor.trim(),
    )
  if (measure) {
    const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const gap = '[ \\t\\u3000]*'
    const body = [measure[1] ?? '', measure[2]!, measure[3]!, measure[4] ?? '']
      .map(escape)
      .join(gap)
    // 45mm不能被145mm、4g不能被4kg或4g2蒙混；大小写和小数精度保持原样。
    return new RegExp(`(?<![\\d.])${body}(?![A-Za-z\\d.])`, 'u').test(text)
  }
  return anchorSpacing(text).includes(anchorSpacing(anchor))
}

/** 固定排序的序列化用于程序计算指纹，数组保留顺序以保护步骤及表格对应关系。 */
export function stableProductKnowledge(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableProductKnowledge).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableProductKnowledge(item)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/** 运行时只输出正文与必要限制，内部ID、hash、来源URL和审核证书不进入客服请求。 */
export function renderProductKnowledge(content: ProductKnowledgePackage): string {
  const sections = content.sections
    .filter((section) => section.facts.length)
    .map(
      (section) =>
        `### ${section.title}\n${section.facts
          .map(
            (fact) =>
              `- ${fact.skuIds.length ? `适用规格 ${fact.skuIds.join('、')}：` : ''}${fact.text}` +
              `${fact.conditions.length ? `；条件：${fact.conditions.join('；')}` : ''}` +
              `${fact.exceptions.length ? `；限制及例外：${fact.exceptions.join('；')}` : ''}` +
              `${fact.steps.length ? `\n${fact.steps.map((step, i) => `  ${i + 1}. ${step}`).join('\n')}` : ''}`,
          )
          .join('\n')}`,
    )
  if (content.unknowns.length)
    sections.push(`### 待核实限制\n${content.unknowns.map((item) => `- ${item}`).join('\n')}`)
  // 原始标题可能含宣传；原样保留用于识别，但不能据此补出正文未核验的功能或承诺。
  return `商品原始标题（仅作识别，不作为功能或承诺依据）：${content.title}\n${sections.join('\n')}`
}

/** 程序校验覆盖结构，不把模型提供的覆盖映射当作自然语言语义正确的证明。 */
export function validateProductKnowledgeStructure(content: ProductKnowledgePackage): string[] {
  const errors: string[] = []
  const inputs = new Map(content.inputs.map((input) => [input.id, input]))
  const facts = content.sections.flatMap((section) => section.facts)
  const byId = new Map(facts.map((fact) => [fact.id, fact]))
  if (inputs.size !== content.inputs.length) errors.push('输入事实ID重复')
  if (byId.size !== facts.length) errors.push('知识事实ID重复')
  if (new Set(content.sections.map((section) => section.id)).size !== content.sections.length)
    errors.push('章节ID重复')
  const coverage = new Map(content.coverage.map((row) => [row.inputFactId, row]))
  if (coverage.size !== content.coverage.length) errors.push('覆盖处置重复')
  for (const row of content.coverage) {
    if (!inputs.has(row.inputFactId)) errors.push('覆盖引用未知输入')
    if (row.factIds.some((id) => !byId.has(id))) errors.push('覆盖引用未知知识事实')
    if (['used', 'duplicate'].includes(row.disposition) && !row.factIds.length)
      errors.push('使用或合并的输入缺少保留事实')
    if (row.factIds.some((id) => !byId.get(id)?.inputFactIds.includes(row.inputFactId)))
      errors.push('覆盖映射与事实依据不一致')
  }
  for (const input of content.inputs)
    if (!coverage.has(input.id)) errors.push(`输入未处置：${input.id}`)
  for (const fact of facts) {
    if (fact.inputFactIds.some((id) => !inputs.has(id))) errors.push('知识引用未知输入')
    if (fact.skuIds.some((id) => !content.coveredSkuIds.includes(id)))
      errors.push('知识扩大SKU范围')
    for (const id of fact.inputFactIds) {
      const input = inputs.get(id)
      if (!input) continue
      if (
        input.skuIds.length &&
        (!fact.skuIds.length || fact.skuIds.some((sku) => !input.skuIds.includes(sku)))
      )
        errors.push('SKU专属输入被提升为商品通用知识')
      if (
        input.protected &&
        (fact.text !== input.text ||
          !fact.protected ||
          stableProductKnowledge(fact.conditions) !==
            stableProductKnowledge(input.conditions ?? []) ||
          stableProductKnowledge(fact.exceptions) !==
            stableProductKnowledge(input.exceptions ?? []) ||
          stableProductKnowledge(fact.steps) !== stableProductKnowledge(input.steps ?? []) ||
          stableProductKnowledge(fact.skuIds) !== stableProductKnowledge(input.skuIds))
      )
        errors.push('受保护人工知识被修改')
    }
  }
  for (const input of content.inputs) {
    const row = coverage.get(input.id)
    if (!row || !['used', 'duplicate'].includes(row.disposition)) {
      if (input.protected) errors.push('受保护人工知识被排除')
      continue
    }
    const referenced = row.factIds.flatMap((id) => {
      const fact = byId.get(id)
      return fact ? [fact] : []
    })
    // 同文去重也必须覆盖原来的适用范围：通用事实不能只剩单SKU，专属范围不能少掉某规格。
    if (!input.skuIds.length && !referenced.some((fact) => !fact.skuIds.length))
      errors.push(`商品通用输入被缩为SKU专属知识：${input.id}`)
    if (
      input.skuIds.length &&
      input.skuIds.some((skuId) => !referenced.some((fact) => fact.skuIds.includes(skuId)))
    )
      errors.push(`SKU专属输入的适用范围未完整保留：${input.id}`)
    const combined = row.factIds
      .flatMap((id) => {
        const fact = byId.get(id)
        return fact ? [fact.text, ...fact.conditions, ...fact.exceptions, ...fact.steps] : []
      })
      .join('\n')
    for (const anchor of input.anchors)
      if (!containsFactAnchor(combined, anchor)) errors.push(`关键原文遗漏：${anchor}`)
  }
  for (const conflict of content.conflicts) {
    if (
      conflict.factIds.some((id) => !byId.has(id)) ||
      conflict.sectionIds.some((id) => !content.sections.some((section) => section.id === id))
    )
      errors.push('冲突阻断范围不存在')
    if (conflict.scope === 'facts' && !conflict.factIds.length) errors.push('事实冲突缺少阻断范围')
    if (conflict.scope === 'section' && !conflict.sectionIds.length)
      errors.push('章节冲突缺少阻断范围')
  }
  return [...new Set(errors)]
}
