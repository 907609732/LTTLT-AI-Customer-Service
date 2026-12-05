import { describe, expect, it } from 'vitest'
import {
  productKnowledgePackageSchema,
  productKnowledgeValidationSchema,
  type ProductInputFact,
} from '../src/shared/contracts/product-knowledge'
import {
  renderProductKnowledge,
  validateProductKnowledgeStructure,
} from '../src/shared/knowledge/product-package'
import {
  assembleProductImageUnknowns,
  normalizeProductImageUnknowns,
  productBatchSkuIds,
  productRetainedUnknownInputs,
} from '../src/shared/knowledge/product-scope'

/** 同一像素可同时来自商品轮播与SKU图片；适用范围不能因为文案相同而互相覆盖。 */
function input(id: string, skuIds: string[], text = '卡片正面为品牌字样'): ProductInputFact {
  return {
    id,
    text,
    skuIds,
    kind: 'image',
    protected: false,
    anchors: [],
    evidence: [
      {
        kind: 'image',
        sourceId: `source-${id}`,
        revision: 1,
        resultId: 'same-pixels',
        imageSha256: 'image-hash',
        bindingId: skuIds.length ? 'sku-binding' : 'root-binding',
      },
    ],
  }
}
function content(inputs: ProductInputFact[]) {
  return productKnowledgePackageSchema.parse({
    schemaVersion: 1,
    title: '原始商品标题',
    coveredSkuIds: productBatchSkuIds(inputs),
    inputs,
    sections: [
      {
        id: 'appearance',
        title: '外观',
        facts: inputs.map((row, index) => ({
          id: `f${index}`,
          text: row.text,
          skuIds: row.skuIds,
          inputFactIds: [row.id],
        })),
      },
    ],
    unknowns: [],
    conflicts: [],
    coverage: inputs.map((row, index) => ({
      inputFactId: row.id,
      disposition: 'used',
      factIds: [`f${index}`],
    })),
  })
}

describe('分批SKU范围与图片未知限制', () => {
  it('本批只声明实际出现的SKU，通用资料不凭空声称其它SKU有专属依据', () => {
    expect(productBatchSkuIds([input('common', []), input('sku', ['sku1'])])).toEqual(['sku1'])
    expect(productBatchSkuIds([input('common', [])])).toEqual([])
  })
  it('同文通用和SKU事实分别保留各自范围，不能合成通用或全部窄化为某SKU', () => {
    const value = content([input('common', []), input('sku', ['sku1'])])
    expect(validateProductKnowledgeStructure(value)).toEqual([])
    const merged = structuredClone(value)
    merged.sections[0]!.facts = [
      { ...merged.sections[0]!.facts[0]!, inputFactIds: ['common', 'sku'] },
    ]
    merged.coverage.forEach((row) => {
      row.factIds = ['f0']
    })
    expect(validateProductKnowledgeStructure(merged)).toContain('SKU专属输入被提升为商品通用知识')
    merged.sections[0]!.facts[0]!.skuIds = ['sku1']
    expect(validateProductKnowledgeStructure(merged)).toContain(
      '商品通用输入被缩为SKU专属知识：common',
    )
  })
  it('一条多SKU输入可分成各自事实，但其完整适用范围必须全部保留', () => {
    const value = content([input('two', ['sku1', 'sku2'])])
    const first = value.sections[0]!.facts[0]!
    first.skuIds = ['sku1']
    expect(validateProductKnowledgeStructure(value)).toContain(
      'SKU专属输入的适用范围未完整保留：two',
    )
    value.sections[0]!.facts.push({ ...first, id: 'f1', skuIds: ['sku2'] })
    value.coverage[0]!.factIds.push('f1')
    expect(validateProductKnowledgeStructure(value)).toEqual([])
  })
  it('同文未知按商品通用与SKU展开，保留原文、来源引用及unclear保留性质，且可幂等重组', () => {
    const text = '图片待核实限制：未展示型号、参数。'
    const value = content([input('u-common', [], text), input('u-sku', ['sku1'], text)])
    value.sections = []
    value.unknowns = [text]
    value.coverage.forEach((row) => {
      row.disposition = 'unclear'
      row.factIds = []
      row.reason = '仅展示外观'
    })
    const before = structuredClone(value)
    const normalized = normalizeProductImageUnknowns(value)
    expect(normalized.unknowns).toEqual([`${text}（适用：商品通用）`, `${text}（适用SKU：sku1）`])
    expect(normalized.inputs).toEqual(before.inputs)
    expect(normalized.coverage.map((row) => row.inputFactId)).toEqual(['u-common', 'u-sku'])
    expect(normalized.coverage.every((row) => row.reason.includes('保留于unknowns'))).toBe(true)
    expect(normalized.coverage[1]!.reason).toContain('适用SKU：sku1')
    expect(normalizeProductImageUnknowns(normalized)).toEqual(normalized)
    expect(value).toEqual(before)
    expect(validateProductKnowledgeStructure(normalized)).toEqual([])
  })
  it('没有取得的未知限制原文仍拒绝，不以本机补字伪造完整学习', () => {
    const value = content([input('u', ['sku1'], '图片待核实限制：未展示型号')])
    expect(() => normalizeProductImageUnknowns(value)).toThrow('图片歧义或不可辨认限制被遗漏')
  })
  it.each(['used', 'out-of-scope'] as const)(
    '未知限制被写成%s时拒绝，不能冒充事实或被静默排除',
    (disposition) => {
      const text = '图片待核实限制：未展示型号'
      const value = content([input('u', ['sku1'], text)])
      value.unknowns = [text]
      value.coverage[0]!.disposition = disposition
      expect(() => normalizeProductImageUnknowns(value)).toThrow('图片待核实限制未按unclear保留')
    },
  )
  it('实际混合观察只把完整未知作为限制引用，事实、步骤、全部原始证据及发送文本均保留', () => {
    const raw = '图片待核实限制：手机界面示意图内的小字无法辨认'
    const value = content([
      input('observation', [], '步骤1：步骤1配图为手机界面示意图'),
      input('restriction', [], raw),
    ])
    value.sections[0]!.facts = [
      {
        ...value.sections[0]!.facts[0]!,
        text: '步骤1配图为手机界面示意图；手机界面示意图内的小字无法辨认。',
        inputFactIds: ['observation', 'restriction'],
      },
    ]
    value.unknowns = [raw]
    value.coverage.forEach((row) => {
      row.disposition = 'used'
      row.factIds = ['f0']
    })
    const before = structuredClone(value)
    const assembled = assembleProductImageUnknowns(value)
    expect(assembled.sections).toEqual(before.sections)
    expect(assembled.inputs).toEqual(before.inputs)
    expect(assembled.coverage.find((row) => row.inputFactId === 'observation')).toEqual(
      before.coverage[0],
    )
    expect(assembled.coverage.find((row) => row.inputFactId === 'restriction')).toMatchObject({
      disposition: 'unclear',
      factIds: [],
    })
    expect(assembled.unknowns).toEqual([`${raw}（适用：商品通用）`])
    expect(renderProductKnowledge(assembled)).toContain(before.sections[0]!.facts[0]!.text)
    expect(renderProductKnowledge(assembled)).toContain(`${raw}（适用：商品通用）`)
    expect(validateProductKnowledgeStructure(assembled)).toEqual([])
    expect(assembleProductImageUnknowns(assembled)).toEqual(assembled)
    expect(value).toEqual(before)
  })
  it('程序拥有的图片未知搬运与枚举不依赖模型重复，普通资料的覆盖仍不能被补出', () => {
    const raw = '图片待核实限制：未展示固件版本'
    const value = content([input('normal', [], '卡片为黑色'), input('u', ['sku1'], raw)])
    value.sections[0]!.facts = [value.sections[0]!.facts[0]!]
    value.coverage = []
    const assembled = assembleProductImageUnknowns(value)
    expect(assembled.unknowns).toEqual([`${raw}（适用SKU：sku1）`])
    expect(assembled.coverage).toHaveLength(1)
    expect(validateProductKnowledgeStructure(assembled)).toContain('输入未处置：normal')
  })
  it.each(['used', 'duplicate', 'marketing', 'out-of-scope'] as const)(
    '没有事实升级时将未知的%s记录确定性保留，不丢来源或SKU',
    (disposition) => {
      const raw = '图片待核实限制：未展示型号'
      const value = content([input('u', ['sku1'], raw)])
      value.sections = []
      value.coverage[0]!.disposition = disposition
      value.coverage[0]!.factIds = []
      const assembled = assembleProductImageUnknowns(value)
      expect(assembled.inputs).toEqual(value.inputs)
      expect(assembled.unknowns).toEqual([`${raw}（适用SKU：sku1）`])
      expect(assembled.coverage[0]).toMatchObject({ disposition: 'unclear', factIds: [] })
    },
  )
  it('未知不能单独成为事实依据，带普通依据但未紧贴完整限制也不能通过', () => {
    const raw = '图片待核实限制：手机界面示意图内的小字无法辨认'
    const value = content([input('u', [], raw)])
    expect(() => assembleProductImageUnknowns(value)).toThrow('图片待核实限制被用作事实依据')
    value.inputs.push(input('normal', [], '步骤配图为手机界面'))
    value.sections[0]!.facts[0]!.inputFactIds.push('normal')
    value.sections[0]!.facts[0]!.text = '手机支持一键绑定并自动开门'
    expect(() => assembleProductImageUnknowns(value)).toThrow('限制原文被改写')
  })
  it('未知的重复搬运或错覆盖由程序规范，直接normalize仍严格要求canonical元数据', () => {
    const raw = '图片待核实限制：未展示型号'
    const value = content([input('u', [], raw)])
    value.sections = []
    value.unknowns = [raw]
    value.coverage[0]!.disposition = 'unclear'
    value.coverage[0]!.factIds = []
    value.coverage.push({ ...value.coverage[0]! })
    expect(() => normalizeProductImageUnknowns(value)).toThrow('覆盖处置重复')
    const normalizedDuplicate = assembleProductImageUnknowns(value)
    expect(normalizedDuplicate.coverage).toHaveLength(1)
    expect(normalizedDuplicate.coverage[0]).toMatchObject({
      inputFactId: 'u',
      disposition: 'unclear',
      factIds: [],
    })
    expect(normalizedDuplicate.inputs).toEqual(value.inputs)
    expect(normalizedDuplicate.sections).toEqual(value.sections)
    expect(normalizedDuplicate.unknowns).toEqual([`${raw}（适用：商品通用）`])
    value.coverage.pop()
    value.coverage[0]!.factIds = ['missing']
    expect(() => normalizeProductImageUnknowns(value)).toThrow('图片待核实限制未按unclear保留')
    expect(assembleProductImageUnknowns(value).coverage[0]).toMatchObject({
      inputFactId: 'u',
      disposition: 'unclear',
      factIds: [],
    })
  })
  it('未知coverage错反引但事实未引用未知时先规范owned元数据，原事实和普通coverage完整不变', () => {
    const raw = '图片待核实限制：型号末位无法辨认'
    const value = content([input('normal', [], '外观为黑色。'), input('u', ['sku1'], raw)])
    value.sections[0]!.facts = [value.sections[0]!.facts[0]!]
    value.coverage[1]!.factIds = ['f0']
    const before = structuredClone(value)
    const assembled = assembleProductImageUnknowns(value)
    expect(assembled.sections).toEqual(before.sections)
    expect(assembled.inputs).toEqual(before.inputs)
    expect(assembled.coverage[0]).toEqual(before.coverage[0])
    expect(assembled.coverage[1]).toMatchObject({
      inputFactId: 'u',
      disposition: 'unclear',
      factIds: [],
    })
    expect(assembled.unknowns).toEqual([`${raw}（适用SKU：sku1）`])
    expect(validateProductKnowledgeStructure(assembled)).toEqual([])
    expect(value).toEqual(before)
  })
  it.each(['unknown-only', 'missing-full-restriction'] as const)(
    '重建owned元数据也不能豁免实际事实的%s未知错误引用',
    (kind) => {
      const raw = '图片待核实限制：型号末位无法辨认'
      const value = content([input('normal', [], '外观为黑色。'), input('u', [], raw)])
      value.sections[0]!.facts = [
        {
          ...value.sections[0]!.facts[0]!,
          text: kind === 'unknown-only' ? raw : '可兼容所有型号。',
          inputFactIds: kind === 'unknown-only' ? ['u'] : ['normal', 'u'],
        },
      ]
      // 搬运元数据同样有错；程序只能规范该元数据，不能顺便改事实引用或补造能力依据。
      value.coverage[1]!.factIds = ['missing']
      const before = structuredClone(value)
      expect(() => assembleProductImageUnknowns(value)).toThrow(
        '图片待核实限制被用作事实依据或限制原文被改写',
      )
      expect(value).toEqual(before)
    },
  )
  it('普通coverage错误不属于程序未知元数据，规范未知后仍由结构校验报告', () => {
    const raw = '图片待核实限制：型号末位无法辨认'
    const value = content([input('normal', [], '外观为黑色。'), input('u', [], raw)])
    value.sections[0]!.facts = [value.sections[0]!.facts[0]!]
    value.coverage[0]!.factIds = ['missing-normal-fact']
    value.coverage[1]!.factIds = ['f0']
    const badOrdinary = structuredClone(value.coverage[0])
    const assembled = assembleProductImageUnknowns(value)
    expect(assembled.coverage[0]).toEqual(badOrdinary)
    expect(assembled.sections).toEqual(value.sections)
    expect(validateProductKnowledgeStructure(assembled)).toContain('覆盖引用未知知识事实')
  })
  it('原文加完整范围超过真实unknown字段容量时阻断，不截断限制', () => {
    const value = content([input('u', ['sku1'], `图片待核实限制：${'字'.repeat(9990)}`)])
    value.sections = []
    value.coverage = []
    expect(() => assembleProductImageUnknowns(value)).toThrow('超过字段容量')
  })
  it.each([0, 1, 14, Number.MAX_SAFE_INTEGER])('校验次数 %s 原样保留而不按批次数截断', (count) => {
    const validation = { status: 'passed', strategy: 'standard', independentChecks: count }
    expect(productKnowledgeValidationSchema.parse(validation).independentChecks).toBe(count)
  })
  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity])(
    '非法校验次数 %s 被拒绝而非修正成成功',
    (count) => {
      expect(
        productKnowledgeValidationSchema.safeParse({
          status: 'passed',
          strategy: 'standard',
          independentChecks: count,
        }).success,
      ).toBe(false)
    },
  )
  it('人工无法确认保留为有真实来源和范围的未知，不能作为单独能力依据', () => {
    const raw = '人工待核实限制：无法确认具体型号，须由厂家核实'
    const row = input('human-unknown', ['sku1'], raw)
    row.kind = 'manual'
    row.evidence = [
      {
        kind: 'source',
        sourceId: 'actual-human-answer',
        revision: 1,
        path: ['answer'],
        fingerprint: 'answer-and-scope-hash',
      },
    ]
    expect(productRetainedUnknownInputs([row])).toEqual([row])
    const value = content([row])
    value.sections = []
    value.coverage = []
    const result = assembleProductImageUnknowns(value)
    expect(result.unknowns).toEqual([`${raw}（适用SKU：sku1）`])
    expect(result.inputs[0]!.evidence).toEqual(row.evidence)
    expect(validateProductKnowledgeStructure(result)).toEqual([])
    expect(renderProductKnowledge(result)).toContain(raw)
    value.sections = content([row]).sections
    expect(() => assembleProductImageUnknowns(value)).toThrow('被用作事实依据')
  })
})
