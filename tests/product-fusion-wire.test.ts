// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ProductInputFact } from '../src/shared/contracts/product-knowledge'
import { validateProductKnowledgeStructure } from '../src/shared/knowledge/product-package'
import {
  PRODUCT_FUSION_WIRE_VERSION,
  ProductFusionWireError,
  createProductFusionAliases,
  encodeProductFusionInputReferences,
  restoreProductFusionInputReferences,
  restoreProductFusionOutput,
  type ProductFusionWireErrorCode,
} from '../electron/knowledge/product-fusion-wire'

/** 合成资料仅核对可逆引用协议，不充当真实商品、图片或独立语义校验结果。 */
function input(id: string, text: string, skuIds: string[] = []): ProductInputFact {
  return {
    id,
    text,
    skuIds,
    kind: 'static',
    protected: false,
    anchors: ['2mm', '不支持扩展'],
    evidence: [
      { kind: 'source', sourceId: 'source-real', revision: 1, path: [], fingerprint: 'sha' },
    ],
  }
}
function fixture() {
  const first = input('real-a', '示例2mm，不支持扩展，文字F001/real-a仍须原样。', [
    'sku-one',
    'sku-two',
  ])
  const second = input('real-b', '图片配景仅用于本协议排除处置示例。')
  const unknown: ProductInputFact = {
    ...input('real-unknown', '图片待核实限制：局部文字无法确认。', ['sku-one']),
    kind: 'image',
  }
  const inputs = [second, unknown, first]
  const raw = {
    title: '协议夹具',
    sections: [
      {
        id: 'section-real',
        title: '示例章节',
        facts: [
          {
            id: 'fact-real',
            text: first.text,
            skuIds: [...first.skuIds],
            inputFactIds: ['F001'],
            conditions: ['前提原文F001'],
            exceptions: ['不支持扩展'],
            steps: ['先核对2mm', '再按示例步骤处理'],
            risk: 'normal' as const,
            protected: false,
          },
        ],
      },
    ],
    conflicts: [
      {
        id: 'conflict-real',
        scope: 'facts' as const,
        factIds: ['fact-real'],
        sectionIds: [],
        skuIds: ['sku-one'],
        reason: '此处仅示例保留冲突字段。',
      },
    ],
    unknowns: ['原文F001和real-a不替换。'],
    coverage: [
      { inputFactId: 'F001', disposition: 'used' as const, reason: '' },
      {
        inputFactId: 'F002',
        disposition: 'out-of-scope' as const,
        reason: '示例配景不作商品能力。',
      },
    ],
  }
  return { first, second, unknown, inputs, raw }
}
function expectCode(action: () => unknown, code: ProductFusionWireErrorCode) {
  try {
    action()
    throw Error('预期的新协议契约错误未发生')
  } catch (cause) {
    expect(cause).toBeInstanceOf(ProductFusionWireError)
    expect((cause as ProductFusionWireError).code).toBe(code)
    if (
      [
        'duplicate-coverage',
        'missing-coverage',
        'unknown-coverage',
        'unknown-used-as-proof',
        'used-without-reference',
        'excluded-with-reference',
        'excluded-without-reason',
        'coverage-fact-mismatch',
      ].includes(code)
    )
      expect((cause as ProductFusionWireError).message).toMatch(/F\d{3,}（真实输入：[^）]+）/u)
    return cause as ProductFusionWireError
  }
}

describe('精确商品融合输入别名', () => {
  it('按冻结真实ID排序稳定建表，不改输入顺序/原文/SKU，映射和版本参与指纹', () => {
    const { inputs } = fixture()
    const before = structuredClone(inputs)
    const aliases = createProductFusionAliases(inputs)
    expect(aliases.version).toBe(PRODUCT_FUSION_WIRE_VERSION)
    expect(aliases.aliasToInputId).toEqual({ F001: 'real-a', F002: 'real-b', F003: 'real-unknown' })
    expect(createProductFusionAliases([...inputs].reverse())).toEqual(aliases)
    expect(aliases.fingerprint).toMatch(/^[a-f0-9]{64}$/u)
    expect(createProductFusionAliases([input('another-id', '正文')]).fingerprint).not.toBe(
      aliases.fingerprint,
    )
    expect(inputs).toEqual(before)
    expect(Object.isFrozen(aliases.aliasToInputId)).toBe(true)
    expectCode(() => createProductFusionAliases([inputs[0]!, inputs[0]!]), 'duplicate-input-id')
    expectCode(
      () => createProductFusionAliases([input('F001', '保留字冲突')]),
      'invalid-alias-table',
    )
  })

  it('context/manual/诊断/人工问题精确同表往返，普通id与正文中所有hash字串不替换', () => {
    const { inputs, first, second, unknown } = fixture()
    const aliases = createProductFusionAliases(inputs)
    const context = {
      inputFacts: [first, second],
      programRetainedUnknowns: [
        { inputFactId: unknown.id, text: unknown.text, skuIds: unknown.skuIds },
      ],
      productIdentity: { originalTitleInputIds: [first.id] },
      batchSkuScope: {
        commonInputFactIds: [second.id],
        inputScopes: [{ inputFactId: first.id, skuIds: first.skuIds }],
      },
      inputSourceGroups: [{ sourceIds: [first.id], inputFactIds: [first.id, second.id] }],
      humanAnswerReferences: [
        {
          answerInputFactId: first.id,
          relatedInputFactIds: [second.id],
          questionId: first.id,
          question: `正文${first.id} F001`,
          skuIds: first.skuIds,
        },
      ],
      manualRegeneration: {
        previousCandidate: {
          sections: [
            {
              id: first.id,
              facts: [
                { id: first.id, text: first.text, inputFactIds: [first.id], skuIds: first.skuIds },
              ],
            },
          ],
          coverage: [{ inputFactId: first.id, factIds: [first.id] }],
        },
        validationDetails: [
          {
            inputFactId: second.id,
            inputText: second.text,
            factDetails: [{ id: first.id, inputFactIds: [first.id], text: first.text }],
            coverageRows: [{ inputFactId: second.id, factIds: [first.id] }],
          },
        ],
      },
      other: { id: first.id, text: `字串${first.id} F001`, hash: first.id },
    }
    const before = structuredClone(context)
    const wire = encodeProductFusionInputReferences(context, aliases)
    expect(wire.inputFacts.map((row) => row.id)).toEqual(['F001', 'F002'])
    expect(wire.programRetainedUnknowns[0]!.inputFactId).toBe('F003')
    expect(wire.humanAnswerReferences[0]).toMatchObject({
      answerInputFactId: 'F001',
      relatedInputFactIds: ['F002'],
      questionId: first.id,
    })
    expect(wire.manualRegeneration.validationDetails[0]).toMatchObject({
      inputFactId: 'F002',
      factDetails: [{ id: first.id, inputFactIds: ['F001'], text: first.text }],
    })
    expect(wire.manualRegeneration.previousCandidate.coverage[0]).toEqual({
      inputFactId: 'F001',
      factIds: [first.id],
    })
    expect(wire.other).toEqual(context.other)
    expect(wire.inputSourceGroups[0]!.sourceIds).toEqual([first.id])
    expect(restoreProductFusionInputReferences(wire, aliases)).toEqual(context)
    expect(context).toEqual(before)
  })

  it.each(['F000', 'F004', 'f001', 'F001x', 'F001,F002', ' F001', 'real-a'])(
    '还原拒绝未知/大小写/拼接/raw引用%s',
    (id) => {
      const aliases = createProductFusionAliases(fixture().inputs)
      expectCode(
        () => restoreProductFusionInputReferences({ inputFactIds: [id] }, aliases),
        'unknown-alias',
      )
    },
  )

  it('重复别名或未知真ID不能去重/猜配，表被改动也不能继续', () => {
    const aliases = createProductFusionAliases(fixture().inputs)
    expectCode(
      () => restoreProductFusionInputReferences({ inputFactIds: ['F001', 'F001'] }, aliases),
      'duplicate-reference',
    )
    expectCode(
      () => encodeProductFusionInputReferences({ inputFactId: 'not-a-real-input' }, aliases),
      'unknown-input-id',
    )
    expectCode(
      () =>
        restoreProductFusionInputReferences(
          { inputFactId: 'F001' },
          { ...aliases, fingerprint: 'changed' },
        ),
      'invalid-alias-table',
    )
  })

  it('JSON自有危险键完整保留在无原型对象，不改变原型或静默吞掉额外字段', () => {
    const { inputs } = fixture()
    const aliases = createProductFusionAliases(inputs)
    const raw = JSON.parse(
      '{"inputFactId":"real-a","__proto__":{"productFusionWirePolluted":true},"constructor":{"prototype":{"productFusionWirePolluted":true}}}',
    ) as Record<string, unknown>
    const wire = encodeProductFusionInputReferences(raw, aliases)
    expect(Object.getPrototypeOf(wire)).toBeNull()
    expect(Object.hasOwn(wire, '__proto__')).toBe(true)
    expect(Object.hasOwn(wire, 'constructor')).toBe(true)
    expect(wire.productFusionWirePolluted).toBeUndefined()
    expect(Object.hasOwn(Object.prototype, 'productFusionWirePolluted')).toBe(false)
    expect(JSON.stringify(restoreProductFusionInputReferences(wire, aliases))).toBe(
      JSON.stringify(raw),
    )
  })
})

describe('新融合wire只从事实反引生成coverage.factIds', () => {
  it('返回完整真ID包，省略反向抄写不省输入处置，正文/顺序/SKU/冲突/未知原样保留', () => {
    const { inputs, raw, first } = fixture()
    const before = structuredClone({ inputs, raw })
    const restored = restoreProductFusionOutput(raw, inputs)
    expect(restored).toMatchObject({
      schemaVersion: 1,
      inputs,
      coveredSkuIds: ['sku-one', 'sku-two'],
    })
    expect(restored.sections[0]!.facts[0]).toEqual({
      ...raw.sections[0]!.facts[0],
      inputFactIds: [first.id],
    })
    expect(restored.coverage).toContainEqual({
      inputFactId: first.id,
      disposition: 'used',
      reason: '',
      factIds: ['fact-real'],
    })
    expect(restored.coverage).toContainEqual({
      inputFactId: 'real-b',
      disposition: 'out-of-scope',
      reason: '示例配景不作商品能力。',
      factIds: [],
    })
    expect(restored.coverage.some((row) => row.inputFactId === 'real-unknown')).toBe(false)
    expect(restored.conflicts).toEqual(raw.conflicts)
    expect(restored.unknowns).toEqual(raw.unknowns)
    expect({ inputs, raw }).toEqual(before)
  })

  it('兼容提供factIds时只接受真实反引集合，错关联和重复factId均拒绝', () => {
    const { inputs, raw } = fixture()
    expect(
      restoreProductFusionOutput(
        {
          ...raw,
          coverage: raw.coverage.map((row, i) => ({
            ...row,
            factIds: i === 0 ? ['fact-real'] : [],
          })),
        },
        inputs,
      ).coverage,
    ).toHaveLength(2)
    for (const factIds of [[], ['invented-fact'], ['fact-real', 'fact-real']])
      expectCode(
        () =>
          restoreProductFusionOutput(
            { ...raw, coverage: [{ ...raw.coverage[0], factIds }, raw.coverage[1]] },
            inputs,
          ),
        'coverage-fact-mismatch',
      )
  })

  it('缺处置、重复处置不能由已有事实补造，不忽略未覆盖资料', () => {
    const { inputs, raw } = fixture()
    expectCode(
      () => restoreProductFusionOutput({ ...raw, coverage: [raw.coverage[0]] }, inputs),
      'missing-coverage',
    )
    expectCode(
      () =>
        restoreProductFusionOutput(
          { ...raw, coverage: [...raw.coverage, raw.coverage[0]] },
          inputs,
        ),
      'duplicate-coverage',
    )
  })

  it('同一输入可被多个真实事实反引，集合相同的兼容factIds顺序不改变事实或步骤', () => {
    const { inputs, raw } = fixture()
    raw.sections[0]!.facts.push({
      ...structuredClone(raw.sections[0]!.facts[0]!),
      id: 'another-fact',
    })
    const restored = restoreProductFusionOutput(
      {
        ...raw,
        coverage: [{ ...raw.coverage[0], factIds: ['another-fact', 'fact-real'] }, raw.coverage[1]],
      },
      inputs,
    )
    expect(restored.coverage.find((row) => row.inputFactId === 'real-a')!.factIds).toEqual([
      'fact-real',
      'another-fact',
    ])
    expect(restored.sections[0]!.facts.map((fact) => fact.inputFactIds)).toEqual([
      ['real-a'],
      ['real-a'],
    ])
    expect(restored.sections[0]!.facts[1]!.steps).toEqual(raw.sections[0]!.facts[1]!.steps)
  })

  it('别名和反向覆盖不能代替内容校验，模型漏数字/否定时保原返且既有严格校验仍拒绝', () => {
    const { inputs, raw } = fixture()
    const fact = raw.sections[0]!.facts[0]!
    fact.text = '模型返回的遗漏正文。'
    fact.conditions = []
    fact.exceptions = []
    fact.steps = []
    const restored = restoreProductFusionOutput(raw, inputs)
    expect(restored.sections[0]!.facts[0]).toEqual({ ...fact, inputFactIds: ['real-a'] })
    expect(validateProductKnowledgeStructure(restored)).toContain('关键原文遗漏：2mm')
    expect(validateProductKnowledgeStructure(restored)).toContain('关键原文遗漏：不支持扩展')
  })

  it('使用但没有反引、排除却仍被引用、排除没有理由都真实失败', () => {
    const { inputs, raw } = fixture()
    expectCode(
      () =>
        restoreProductFusionOutput(
          { ...raw, coverage: [raw.coverage[0], { ...raw.coverage[1], disposition: 'used' }] },
          inputs,
        ),
      'used-without-reference',
    )
    expectCode(
      () =>
        restoreProductFusionOutput(
          {
            ...raw,
            coverage: [
              { ...raw.coverage[0], disposition: 'unclear', reason: '不能肯定' },
              raw.coverage[1],
            ],
          },
          inputs,
        ),
      'excluded-with-reference',
    )
    expectCode(
      () =>
        restoreProductFusionOutput(
          { ...raw, coverage: [raw.coverage[0], { ...raw.coverage[1], reason: '' }] },
          inputs,
        ),
      'excluded-without-reason',
    )
  })

  it('used无反引的纠正反馈精确定位原wire别名，乱序输入不能误报F编号且原raw保留', () => {
    const { inputs, raw, second } = fixture()
    const bad = {
      ...raw,
      coverage: [raw.coverage[0], { ...raw.coverage[1], disposition: 'used' }],
    }
    const before = JSON.stringify({ inputs, bad })
    const error = expectCode(
      () => restoreProductFusionOutput(bad, inputs),
      'used-without-reference',
    )
    expect(error.message).toContain(`F002（真实输入：${second.id}）`)
    expect(error.message).not.toContain(`F001（真实输入：${second.id}）`)
    expect(JSON.stringify({ inputs, bad })).toBe(before)
  })

  it('同时收集不同输入的无反引与缺处置，保首错代码及原文且正确输入不误报', () => {
    const { inputs, raw, second, first } = fixture()
    const third = input('real-c', '另一张图的兼容型号已经在正文出现，但没有声明真实反引。')
    const allInputs = [...inputs, third]
    const bad = {
      ...raw,
      sections: structuredClone(raw.sections),
      coverage: [raw.coverage[0], { ...raw.coverage[1], disposition: 'used' }],
    }
    bad.sections[0]!.facts[0]!.text += third.text
    const before = JSON.stringify({ allInputs, bad })
    const error = expectCode(
      () => restoreProductFusionOutput(bad, allInputs),
      'used-without-reference',
    )
    expect(error.message.split('\n')[0]).toBe(
      `输入声明使用但没有事实反引：F002（真实输入：${second.id}）`,
    )
    expect(error.message).toContain('普通输入缺少显式处置：F003（真实输入：real-c）')
    expect(error.message).not.toContain(`F001（真实输入：${first.id}）`)
    expect(error.message).not.toContain('F004（真实输入：real-unknown）')
    // 首错继续由原输入遍历次序决定，不能因全量收集改成按编号或错误类别优先。
    const reordered = expectCode(
      () => restoreProductFusionOutput(bad, [third, ...inputs]),
      'missing-coverage',
    )
    expect(reordered.message.split('\n')[0]).toBe('普通输入缺少显式处置：F003（真实输入：real-c）')
    expect(reordered.message).toContain(
      `输入声明使用但没有事实反引：F002（真实输入：${second.id}）`,
    )
    expect(JSON.stringify({ allInputs, bad })).toBe(before)
  })

  it('排除理由与另一输入的双向覆盖错误都完整反馈，仍拒绝而不替模型生成关系', () => {
    const { inputs, raw } = fixture()
    const bad = {
      ...raw,
      coverage: [
        { ...raw.coverage[0], factIds: ['wrong-fact'] },
        { ...raw.coverage[1], reason: '' },
      ],
    }
    const before = JSON.stringify({ inputs, bad })
    const error = expectCode(
      () => restoreProductFusionOutput(bad, inputs),
      'excluded-without-reason',
    )
    expect(error.message.split('\n')[0]).toBe('排除输入必须有真实理由：F002（真实输入：real-b）')
    expect(error.message).toContain('兼容factIds与事实真实反引不一致：F001（真实输入：real-a）')
    expect(error.message).not.toContain('输入声明使用但没有事实反引')
    expect(JSON.stringify({ inputs, bad })).toBe(before)
    // 正确处置保持旧正文/正向引用与推导索引，收集错误不能影响合法接受集合。
    const accepted = restoreProductFusionOutput(raw, inputs)
    expect(accepted.sections[0]!.facts[0]!.inputFactIds).toEqual(['real-a'])
    expect(accepted.coverage.find((row) => row.inputFactId === 'real-a')!.factIds).toEqual([
      'fact-real',
    ])
    expect(accepted.coverage.find((row) => row.inputFactId === 'real-b')!.factIds).toEqual([])
  })

  it('正文出现两项资料仍不能代替反引，两项used无反引在同一次错误中全部报告', () => {
    const { inputs, raw } = fixture()
    const third = input('real-c', '第三项兼容型号C7。')
    const allInputs = [...inputs, third]
    const bad = {
      ...raw,
      sections: structuredClone(raw.sections),
      coverage: [
        raw.coverage[0],
        { ...raw.coverage[1], disposition: 'used', factIds: ['fact-real'] },
        { inputFactId: 'F003', disposition: 'used', factIds: ['fact-real'], reason: '' },
      ],
    }
    bad.sections[0]!.facts[0]!.text += '图片配景仅用于本协议排除处置示例。' + third.text
    const before = JSON.stringify({ allInputs, bad })
    const error = expectCode(
      () => restoreProductFusionOutput(bad, allInputs),
      'used-without-reference',
    )
    expect(error.message).toContain('输入声明使用但没有事实反引：F002（真实输入：real-b）')
    expect(error.message).toContain('输入声明使用但没有事实反引：F003（真实输入：real-c）')
    expect(error.message).toContain('兼容factIds与事实真实反引不一致：F002（真实输入：real-b）')
    expect(error.message).toContain('兼容factIds与事实真实反引不一致：F003（真实输入：real-c）')
    expect(error.message).not.toContain('F001（真实输入：real-a）')
    expect(JSON.stringify({ allInputs, bad })).toBe(before)
  })

  it('未知冒用同时列出全部实际错误输入别名及真ID，不能只反馈知识factId', () => {
    const { inputs, raw, unknown } = fixture()
    const allInputs = [...inputs, { ...unknown, id: 'real-unknown-z' }]
    const bad = { ...raw, sections: structuredClone(raw.sections) }
    bad.sections[0]!.facts[0]!.inputFactIds.push('F003', 'F004')
    const before = JSON.stringify({ allInputs, bad })
    const error = expectCode(
      () => restoreProductFusionOutput(bad, allInputs),
      'unknown-used-as-proof',
    )
    expect(error.message).toContain('F003（真实输入：real-unknown）')
    expect(error.message).toContain('F004（真实输入：real-unknown-z）')
    expect(error.message).toContain('fact-real')
    expect(JSON.stringify({ allInputs, bad })).toBe(before)
  })

  it('未知不能作为事实引用或由模型处置，程序拥有的canonical元数据仍由后续流程补回', () => {
    const { inputs, raw } = fixture()
    const sections = structuredClone(raw.sections)
    sections[0]!.facts[0]!.inputFactIds.push('F003')
    expectCode(
      () => restoreProductFusionOutput({ ...raw, sections }, inputs),
      'unknown-used-as-proof',
    )
    expectCode(
      () =>
        restoreProductFusionOutput(
          {
            ...raw,
            coverage: [
              ...raw.coverage,
              { inputFactId: 'F003', disposition: 'unclear', reason: '仅为未知' },
            ],
          },
          inputs,
        ),
      'unknown-coverage',
    )
  })

  it('结构仍严格且事实引用/普通事实ID重复不由本机修理', () => {
    const { inputs, raw } = fixture()
    expectCode(
      () => restoreProductFusionOutput({ ...raw, unexpected: [] }, inputs),
      'invalid-output-schema',
    )
    const repeated = structuredClone(raw.sections)
    repeated[0]!.facts.push(structuredClone(repeated[0]!.facts[0]!))
    expectCode(
      () => restoreProductFusionOutput({ ...raw, sections: repeated }, inputs),
      'duplicate-fact-id',
    )
    const mixed = structuredClone(raw.sections)
    mixed[0]!.facts[0]!.inputFactIds.push('real-b')
    expectCode(
      () => restoreProductFusionOutput({ ...raw, sections: mixed }, inputs),
      'unknown-alias',
    )
  })

  it.each(['__proto__', 'constructor'])(
    '原模型JSON带额外%s键必须先拒绝，不能在转换时吞键或污染原型',
    (key) => {
      const { inputs, raw } = fixture()
      const unsafe = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>
      Object.defineProperty(unsafe, key, {
        value: { productFusionWirePolluted: true },
        enumerable: true,
      })
      const before = JSON.stringify(unsafe)
      expectCode(() => restoreProductFusionOutput(unsafe, inputs), 'invalid-output-schema')
      expect(JSON.stringify(unsafe)).toBe(before)
      expect(Object.hasOwn(unsafe, key)).toBe(true)
      expect(Object.getPrototypeOf(unsafe)).toBe(Object.prototype)
      expect(Object.hasOwn(Object.prototype, 'productFusionWirePolluted')).toBe(false)
    },
  )

  it.each([' F001', 'F001 '])('完整输出的原始别名%s不能被schema.trim洗成正确引用', (id) => {
    const { inputs, raw } = fixture()
    raw.sections[0]!.facts[0]!.inputFactIds = [id]
    raw.coverage[0]!.inputFactId = id
    expectCode(() => restoreProductFusionOutput(raw, inputs), 'unknown-alias')
  })
})
