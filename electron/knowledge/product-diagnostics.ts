import type {
  ProductInputFact,
  ProductKnowledgeCoverage,
  ProductKnowledgeFact,
  ProductKnowledgePackage,
} from '../../src/shared/contracts/product-knowledge'
import { productRetainedUnknownInputs } from '../../src/shared/knowledge/product-scope'

export interface ProductKnowledgeDiagnostic {
  code:
    | 'unhandled-input'
    | 'duplicate-coverage'
    | 'coverage-fact-mismatch'
    | 'unknown-input-reference'
    | 'unknown-used-as-proof'
    | 'common-input-narrowed'
    | 'sku-input-broadened'
    | 'sku-input-incomplete'
  inputFactId: string
  factIds: string[]
  inputText?: string
  inputKind?: ProductInputFact['kind']
  inputSkuIds?: string[]
  inputProtected?: boolean
  coverageRows: ProductKnowledgeCoverage[]
  factDetails: ProductKnowledgeFact[]
  requiredAction: string
}

/**
 * 把当前真实候选的结构关系展开供模型修订，不选择哪条事实为真，也不替模型补引用。
 * 返回完整原输入/范围/候选字段；最终仍须原程序校验与独立模型校验，不把诊断当审核结论。
 */
export function productKnowledgeDiagnostics(
  content: ProductKnowledgePackage,
): ProductKnowledgeDiagnostic[] {
  const diagnostics: ProductKnowledgeDiagnostic[] = []
  const byInput = new Map(content.inputs.map((input) => [input.id, input]))
  const facts = content.sections.flatMap((section) => section.facts)
  const retained = productRetainedUnknownInputs(content.inputs)
  const retainedIds = new Set(retained.map((input) => input.id))
  const describe = (
    code: ProductKnowledgeDiagnostic['code'],
    inputFactId: string,
    factIds: string[],
    requiredAction: string,
  ) => {
    const input = byInput.get(inputFactId)
    const selected = new Set(factIds)
    diagnostics.push({
      code,
      inputFactId,
      factIds: [...selected],
      ...(input
        ? {
            inputText: input.text,
            inputKind: input.kind,
            inputSkuIds: [...input.skuIds],
            inputProtected: input.protected,
          }
        : {}),
      coverageRows: content.coverage
        .filter((row) => row.inputFactId === inputFactId)
        .map((row) => ({ ...row, factIds: [...row.factIds] })),
      factDetails: facts
        .filter((fact) => selected.has(fact.id))
        .map((fact) => structuredClone(fact)),
      requiredAction,
    })
  }
  for (const input of content.inputs) {
    // 未知的coverage由程序独占规范；不能把即将规范的模型元数据当成普通事实错误。
    if (retainedIds.has(input.id)) continue
    const rows = content.coverage.filter((row) => row.inputFactId === input.id)
    if (!rows.length) {
      describe(
        'unhandled-input',
        input.id,
        facts.filter((fact) => fact.inputFactIds.includes(input.id)).map((fact) => fact.id),
        '逐项核对该原输入含义与SKU：有用信息必须保留并真实双向引用；仅确属宣传/不可确定/配景时才说明排除理由，不得遗漏。',
      )
      continue
    }
    if (rows.length > 1)
      describe(
        'duplicate-coverage',
        input.id,
        rows.flatMap((row) => row.factIds),
        '同一普通输入只能有一条最终处置，逐项核对其真实事实关联后返回完整唯一coverage；不能随意删去事实或范围。',
      )
    const mismatched = rows.flatMap((row) =>
      row.factIds.filter(
        (id) => !facts.some((fact) => fact.id === id && fact.inputFactIds.includes(input.id)),
      ),
    )
    if (mismatched.length)
      describe(
        'coverage-fact-mismatch',
        input.id,
        mismatched,
        '覆盖所指事实未反引此输入。对照这里的原文、SKU与事实正文重新判断真实归属；禁止为凑双向校验把配景/无关输入硬补到发货、服务或能力事实。',
      )
    const references = facts.filter((fact) => fact.inputFactIds.includes(input.id))
    if (
      !input.skuIds.length &&
      references.length &&
      !references.some((fact) => !fact.skuIds.length)
    )
      describe(
        'common-input-narrowed',
        input.id,
        references.map((fact) => fact.id),
        '普通输入原为商品通用范围；不得因与SKU专属文字相同而全部缩为某SKU。保留各自真实范围并重新核对内容。',
      )
    const broadened = references.filter(
      (fact) =>
        input.skuIds.length &&
        (!fact.skuIds.length || fact.skuIds.some((id) => !input.skuIds.includes(id))),
    )
    if (broadened.length)
      describe(
        'sku-input-broadened',
        input.id,
        broadened.map((fact) => fact.id),
        '本输入仅属于列出的SKU；不得升级商品通用或混入其它SKU。同文通用事实须分开保留，不得借它扩大本输入范围。',
      )
    if (
      references.length &&
      input.skuIds.some((id) => !references.some((fact) => fact.skuIds.includes(id)))
    )
      describe(
        'sku-input-incomplete',
        input.id,
        references.map((fact) => fact.id),
        '本输入的原SKU范围尚未完整保留，须按真实依据恢复，不得补造其它SKU能力。',
      )
  }
  for (const fact of facts)
    for (const inputFactId of fact.inputFactIds) {
      if (!byInput.has(inputFactId))
        describe(
          'unknown-input-reference',
          inputFactId,
          [fact.id],
          '此引用不是本批真实输入，不能猜ID；重新对照原料建立真实依据。',
        )
      const input = byInput.get(inputFactId)
      if (!input || !retainedIds.has(inputFactId)) continue
      const text = [fact.text, ...fact.conditions, ...fact.exceptions, ...fact.steps].join('\n')
      const grounded = fact.inputFactIds.some((id) => byInput.has(id) && !retainedIds.has(id))
      if (!grounded || !text.includes(input.text.replace(/^(?:图片|人工)待核实限制：/u, '')))
        describe(
          'unknown-used-as-proof',
          inputFactId,
          [fact.id],
          '未知不能独立证明肯定知识；如仅作真实普通观察的限制引用，必须完整原文紧贴正文，不能改成肯定能力或改写限制。',
        )
    }
  return diagnostics
}
