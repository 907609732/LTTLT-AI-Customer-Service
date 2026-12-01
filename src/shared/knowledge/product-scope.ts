import type { ProductInputFact, ProductKnowledgePackage } from '../contracts/product-knowledge'

/** 分批只声明本批实际出现的SKU；商品完整SKU枚举单独放在请求上下文，不能冒充本批依据。 */
export function productBatchSkuIds(inputs: readonly ProductInputFact[]): string[] {
  return [...new Set(inputs.flatMap((input) => input.skuIds))].sort()
}

const unknownPrefix = '图片待核实限制：'
export const productManualUnknownPrefix = '人工待核实限制：'
const retainedNotice = '仅作为待核实限制保留于unknowns，不作为已证实事实'

/** 这些原文由图片阶段产生，综合阶段只能引用其限制性质，不能决定是否丢弃。 */
export function productImageUnknownInputs(inputs: readonly ProductInputFact[]): ProductInputFact[] {
  return inputs.filter((input) => input.kind === 'image' && input.text.startsWith(unknownPrefix))
}

/** 人工明确“仍无法确认”的原文也只能保留为未知，不能因其来自人工而变成能力事实。 */
export function productRetainedUnknownInputs(
  inputs: readonly ProductInputFact[],
): ProductInputFact[] {
  return inputs.filter(
    (input) =>
      (input.kind === 'image' && input.text.startsWith(unknownPrefix)) ||
      (input.kind === 'manual' && input.text.startsWith(productManualUnknownPrefix)),
  )
}

/** 未知可限定同图观察，但不能独立证明事实；完整限制原文必须紧贴被限定的正文。 */
function assertImageUnknownReferences(content: ProductKnowledgePackage) {
  const inputs = new Map(content.inputs.map((input) => [input.id, input]))
  const unknowns = productRetainedUnknownInputs(content.inputs)
  const unknownIds = new Set(unknowns.map((input) => input.id))
  const facts = content.sections.flatMap((section) => section.facts)
  for (const fact of facts) {
    const restrictions = unknowns.filter((input) => fact.inputFactIds.includes(input.id))
    if (!restrictions.length) continue
    const grounded = fact.inputFactIds.some((id) => inputs.has(id) && !unknownIds.has(id))
    const text = [fact.text, ...fact.conditions, ...fact.exceptions, ...fact.steps].join('\n')
    if (
      !grounded ||
      restrictions.some(
        (input) =>
          !text.includes(
            input.text.slice(
              input.kind === 'manual' ? productManualUnknownPrefix.length : unknownPrefix.length,
            ),
          ),
      )
    )
      throw Error(`图片待核实限制被用作事实依据或限制原文被改写：${fact.id}`)
  }
  for (const input of unknowns) {
    const rows = content.coverage.filter((row) => row.inputFactId === input.id)
    if (rows.length > 1) throw Error(`图片限制的覆盖处置重复：${input.id}`)
    if (
      rows.some((row) =>
        row.factIds.some(
          (id) => !facts.some((fact) => fact.id === id && fact.inputFactIds.includes(input.id)),
        ),
      )
    )
      throw Error(`图片限制的覆盖引用与限定事实不一致：${input.id}`)
  }
}

/**
 * 模型响应的组装边界：程序从真实图片输入保留未知原文和范围，不让模型承担重复搬运。
 * 仅规范未知的处置元数据；不删除或改写任何事实、条件、步骤、输入ID及来源。
 * 先重建程序独占的unknown/coverage，再校验未改的实际事实引用；模型的搬运元数据不拥有语义权限。
 * 事实引用未知时仍需真实普通依据并逐字保留限制，独立校验继续检查是否升级了能力。
 */
export function assembleProductImageUnknowns(
  content: ProductKnowledgePackage,
): ProductKnowledgePackage {
  const inputs = productRetainedUnknownInputs(content.inputs)
  if (!inputs.length) return content
  const required = new Set(inputs.map((input) => input.id))
  const previous = new Map(content.coverage.map((row) => [row.inputFactId, row]))
  const assembled: ProductKnowledgePackage = {
    ...content,
    unknowns: [...new Set([...content.unknowns, ...inputs.map((input) => input.text)])],
    coverage: [
      ...content.coverage.filter((row) => !required.has(row.inputFactId)),
      ...inputs.map((input) => ({
        inputFactId: input.id,
        disposition: 'unclear' as const,
        factIds: [],
        reason: previous.get(input.id)?.reason ?? '',
      })),
    ],
  }
  return normalizeProductImageUnknowns(assembled)
}

/** 只给真实来源的未知信息补确定的适用范围，原文和输入引用均保留，不代模型补事实。 */
export function normalizeProductImageUnknowns(
  content: ProductKnowledgePackage,
): ProductKnowledgePackage {
  const inputs = productRetainedUnknownInputs(content.inputs)
  if (!inputs.length) return content
  const scopedText = (input: ProductInputFact) =>
    `${input.text}（${input.skuIds.length ? `适用SKU：${[...input.skuIds].sort().join('、')}` : '适用：商品通用'}）`
  const grouped = new Map<string, Set<string>>()
  for (const input of inputs) {
    const scoped = scopedText(input)
    if (scoped.length > 10000) throw Error('图片限制及其完整SKU范围超过字段容量，未截断原文')
    // 缺失原文仍拒绝，不能靠本机回填把模型遗漏伪装成完整学习。
    if (!content.unknowns.includes(input.text) && !content.unknowns.includes(scoped))
      throw Error(`图片歧义或不可辨认限制被遗漏：${input.id}；响应保留供明确修正`)
    const row = content.coverage.find((item) => item.inputFactId === input.id)
    if (!row || row.disposition !== 'unclear' || row.factIds.length)
      throw Error(`图片待核实限制未按unclear保留：${input.id}；不能作为已证实事实或排除资料`)
    const items = grouped.get(input.text) ?? new Set<string>()
    items.add(scoped)
    grouped.set(input.text, items)
  }
  assertImageUnknownReferences(content)
  const unknowns = new Set<string>()
  for (const item of content.unknowns) {
    const scoped = grouped.get(item)
    if (scoped) for (const value of scoped) unknowns.add(value)
    else unknowns.add(item)
  }
  const required = new Map(inputs.map((input) => [input.id, input]))
  return {
    ...content,
    unknowns: [...unknowns],
    coverage: content.coverage.map((row) => {
      const input = required.get(row.inputFactId)
      if (!input) return row
      const scope = input.skuIds.length
        ? `适用SKU：${[...input.skuIds].sort().join('、')}`
        : '适用：商品通用'
      const notice = `${retainedNotice}；${scope}`
      if (row.reason.includes(notice)) return row
      const reason = [row.reason, notice].filter(Boolean).join('；')
      if (reason.length > 5000) throw Error('图片限制的完整说明超过字段容量，未截断原文')
      return { ...row, reason }
    }),
  }
}
