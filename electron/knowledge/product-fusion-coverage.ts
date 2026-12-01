import { z } from 'zod'
import {
  productKnowledgeCoverageSchema,
  productKnowledgeFactSchema,
  productKnowledgePackageSchema,
  type ProductInputFact,
  type ProductKnowledgePackage,
} from '../../src/shared/contracts/product-knowledge'
import {
  productBatchSkuIds,
  productRetainedUnknownInputs,
} from '../../src/shared/knowledge/product-scope'
import {
  ProductFusionWireError,
  createProductFusionAliases,
  restoreProductFusionInputReferences,
  type ProductFusionWireErrorCode,
} from './product-fusion-wire'

export const PRODUCT_FUSION_COVERAGE_WIRE_VERSION = 'product-fusion-coverage-graph-v4'

// 新图协议的符号必须逐字对应，不能用trim、大小写或猜测把错误边修成真实关联。
const exactId = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value === value.trim(), {
    message: '关联ID必须为没有首尾空白的精确字符串',
  })
const coverageFactWireSchema = productKnowledgeFactSchema
  .omit({ inputFactIds: true })
  .extend({ id: exactId })
const coverageSectionWireSchema = productKnowledgePackageSchema.shape.sections.element.extend({
  id: exactId,
  facts: z.array(coverageFactWireSchema).max(10000),
})

/** 新版本独占coverage关联图；旧fact.inputFactIds是非法字段，绝不删除旧字段后洗成成功。 */
export const productFusionCoverageOutputWireSchema = productKnowledgePackageSchema
  .omit({ schemaVersion: true, inputs: true, coveredSkuIds: true })
  .extend({
    sections: z.array(coverageSectionWireSchema).max(200),
    coverage: z
      .array(
        productKnowledgeCoverageSchema.extend({
          inputFactId: exactId,
          factIds: z.array(exactId).max(5000),
          reason: z.string().max(5000),
        }),
      )
      .max(20000),
  })

/**
 * 只精确反演模型显式给出的唯一关联图，不据正文、锚点、同义词或常识补边。
 * 这是传输解码，不生成语义passed；最终anchors/SKU/protected/独立及全局检查仍由原流程执行。
 */
export function restoreProductFusionCoverageOutput(
  raw: unknown,
  canonicalInputs: ProductInputFact[],
): ProductKnowledgePackage {
  const aliases = createProductFusionAliases(canonicalInputs)
  const parsed = productFusionCoverageOutputWireSchema.safeParse(raw)
  if (!parsed.success)
    throw new ProductFusionWireError(
      'invalid-output-schema',
      `单一覆盖图wire不符合结构契约：${parsed.error.message}`,
    )
  // 原raw也走严格别名检查，不能在schema处理之后吞掉不精确的原引用。
  restoreProductFusionInputReferences(raw, aliases)
  const candidate = restoreProductFusionInputReferences(parsed.data, aliases)
  const aliasByInput = new Map(
    Object.entries(aliases.aliasToInputId).map(([alias, id]) => [id, alias]),
  )
  const label = (inputId: string) => `${aliasByInput.get(inputId)}（真实输入：${inputId}）`
  const retained = new Set(productRetainedUnknownInputs(canonicalInputs).map((input) => input.id))
  const facts = candidate.sections.flatMap((section) => section.facts)
  const byFact = new Map(facts.map((fact) => [fact.id, fact]))
  if (byFact.size !== facts.length)
    throw new ProductFusionWireError('duplicate-fact-id', '覆盖图知识事实ID重复，不能反演依据')
  const rows = new Map<string, (typeof candidate.coverage)[number]>()
  for (const row of candidate.coverage) {
    if (retained.has(row.inputFactId))
      throw new ProductFusionWireError(
        'unknown-coverage',
        `覆盖图不得处置程序保留的未知限制：${label(row.inputFactId)}`,
      )
    if (rows.has(row.inputFactId))
      throw new ProductFusionWireError(
        'duplicate-coverage',
        `输入处置重复：${label(row.inputFactId)}`,
      )
    rows.set(row.inputFactId, row)
  }
  const errors: { code: ProductFusionWireErrorCode; message: string }[] = []
  const incoming = new Map(facts.map((fact) => [fact.id, [] as string[]]))
  for (const input of canonicalInputs) {
    if (retained.has(input.id)) continue
    const row = rows.get(input.id)
    if (!row) {
      errors.push({ code: 'missing-coverage', message: `普通输入缺少显式处置：${label(input.id)}` })
      continue
    }
    const used = row.disposition === 'used' || row.disposition === 'duplicate'
    if (new Set(row.factIds).size !== row.factIds.length)
      errors.push({
        code: 'duplicate-reference',
        message: `覆盖图包含重复知识引用：${label(input.id)}`,
      })
    if (row.factIds.some((factId) => !byFact.has(factId)))
      errors.push({
        code: 'coverage-fact-mismatch',
        message: `覆盖图引用不存在的知识事实：${label(input.id)}；${row.factIds.join('、')}`,
      })
    if (used && !row.factIds.length)
      errors.push({
        code: 'used-without-reference',
        message: `使用或合并输入必须显式给出知识去向：${label(input.id)}`,
      })
    if (!used && row.factIds.length)
      errors.push({
        code: 'excluded-with-reference',
        message: `排除输入不能仍被知识引用：${label(input.id)}`,
      })
    if (!used && !row.reason.trim())
      errors.push({
        code: 'excluded-without-reason',
        message: `排除输入必须有真实理由：${label(input.id)}`,
      })
    // 即使后续整体拒绝，也不把排除或未知边加入反演结果。
    if (used) for (const factId of row.factIds) incoming.get(factId)?.push(input.id)
  }
  for (const fact of facts)
    if (!incoming.get(fact.id)?.length)
      errors.push({
        code: 'used-without-reference',
        message: `输出事实没有任何普通原料依据：${fact.id}`,
      })
  if (errors.length) {
    const first = errors[0]!
    throw new ProductFusionWireError(first.code, errors.map((error) => error.message).join('\n'))
  }
  return productKnowledgePackageSchema.parse({
    ...candidate,
    schemaVersion: 1,
    inputs: canonicalInputs,
    coveredSkuIds: productBatchSkuIds(canonicalInputs),
    sections: candidate.sections.map((section) => ({
      ...section,
      facts: section.facts.map((fact) => ({
        ...fact,
        inputFactIds: [...incoming.get(fact.id)!].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      })),
    })),
    coverage: canonicalInputs.flatMap((input) =>
      retained.has(input.id) ? [] : [rows.get(input.id)!],
    ),
  })
}
