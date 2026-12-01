// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type {
  ImageLearningResult,
  ProductInputFact,
} from '../src/shared/contracts/product-knowledge'
import { productKnowledgePackageSchema } from '../src/shared/contracts/product-knowledge'
import { validateProductKnowledgeStructure } from '../src/shared/knowledge/product-package'
import {
  assembleProductImageUnknowns,
  productRetainedUnknownInputs,
} from '../src/shared/knowledge/product-scope'
import {
  PRODUCT_FUSION_COVERAGE_WIRE_VERSION,
  productFusionCoverageOutputWireSchema,
  restoreProductFusionCoverageOutput,
} from '../electron/knowledge/product-fusion-coverage'
import {
  ProductFusionWireError,
  createProductFusionAliases,
  restoreProductFusionOutput,
  type ProductFusionWireErrorCode,
} from '../electron/knowledge/product-fusion-wire'
import {
  ProductFusionGroupsError,
  encodeProductFusionGroups,
  restoreProductFusionCoverageGroupsOutput,
  restoreProductFusionGroupsOutput,
  type ProductFusionGroupsOptions,
} from '../electron/knowledge/product-fusion-groups'
import {
  IMAGE_PREPROCESSING_VERSION,
  IMAGE_UNDERSTANDING_PROMPT_VERSION,
  imageUnderstandingCacheKey,
} from '../electron/knowledge/image-understanding'

type Wire = z.input<typeof productFusionCoverageOutputWireSchema>
/** 合成原料只验证精确传输与程序校验，不充当真实商品语义或独立审查结果。 */
function input(id: string, text: string, skuIds: string[] = []): ProductInputFact {
  return {
    id,
    text,
    skuIds,
    kind: 'static',
    protected: false,
    anchors: [],
    conditions: [],
    exceptions: [],
    steps: [],
    evidence: [
      {
        kind: 'source',
        sourceId: `source-${id}`,
        revision: 1,
        path: [],
        fingerprint: `hash-${id}`,
      },
    ],
  }
}
function fixture() {
  const first = {
    ...input('real-a', '型号M1，厚度2mm，不支持复制。', ['sku-one', 'sku-two']),
    anchors: ['2mm', '不支持复制'],
  }
  const second = input('real-b', '图片配景不作为商品能力。')
  const unknown = {
    ...input('real-unknown', '图片待核实限制：型号末位看不清。', ['sku-one']),
    kind: 'image' as const,
  }
  const inputs = [second, unknown, first]
  const raw: Wire = {
    title: '合成协议夹具',
    sections: [
      {
        id: 'section',
        title: '规格与使用',
        facts: [
          {
            id: 'fact-a',
            text: first.text,
            skuIds: [...first.skuIds],
            conditions: ['先核对原文F001'],
            exceptions: ['不支持复制'],
            steps: ['先核对2mm', '再使用'],
            protected: false,
            risk: 'normal',
          },
        ],
      },
    ],
    conflicts: [],
    unknowns: ['原文中的F001和real-a不可替换。'],
    coverage: [
      { inputFactId: 'F001', disposition: 'used', factIds: ['fact-a'], reason: '' },
      {
        inputFactId: 'F002',
        disposition: 'out-of-scope',
        factIds: [],
        reason: '仅为配景，不说明商品能力。',
      },
    ],
  }
  return { first, second, unknown, inputs, raw }
}
function expectCode(action: () => unknown, code: ProductFusionWireErrorCode) {
  try {
    action()
    throw Error('预期的图契约错误没有发生')
  } catch (cause) {
    expect(cause).toBeInstanceOf(ProductFusionWireError)
    expect((cause as ProductFusionWireError).code).toBe(code)
  }
}

describe('单一coverage图前瞻协议', () => {
  it('精确反演唯一声明，原输入/正文/条件/例外/步骤/范围及raw不变，未知由原程序流程保留', () => {
    const f = fixture(),
      before = structuredClone(f)
    expect(PRODUCT_FUSION_COVERAGE_WIRE_VERSION).toBe('product-fusion-coverage-graph-v4')
    expect(productFusionCoverageOutputWireSchema.safeParse(f.raw).success).toBe(true)
    const restored = restoreProductFusionCoverageOutput(f.raw, f.inputs)
    expect(restored.inputs).toEqual(f.inputs)
    expect(restored.sections[0]!.facts[0]).toEqual({
      ...f.raw.sections[0]!.facts[0],
      inputFactIds: ['real-a'],
    })
    expect(restored.coverage).toEqual([
      { ...f.raw.coverage[1], inputFactId: 'real-b' },
      { ...f.raw.coverage[0], inputFactId: 'real-a' },
    ])
    expect(f).toEqual(before)
    const final = assembleProductImageUnknowns(restored)
    expect(validateProductKnowledgeStructure(final)).toEqual([])
    expect(final.coverage.find((row) => row.inputFactId === f.unknown.id)).toMatchObject({
      disposition: 'unclear',
      factIds: [],
    })
    expect(final.unknowns).toContain('图片待核实限制：型号末位看不清。（适用SKU：sku-one）')
    expect(final.unknowns).toContain('原文中的F001和real-a不可替换。')
    expect(productKnowledgePackageSchema.safeParse(final).success).toBe(true)
    expect(Object.hasOwn(restored, 'passed')).toBe(false)
  })

  it('多输入同事实与一输入多事实均逐边反演，不靠相似度补边且不重排知识步骤', () => {
    const f = fixture()
    f.second.skuIds = [...f.first.skuIds]
    f.raw.coverage[1] = {
      inputFactId: 'F002',
      disposition: 'duplicate',
      factIds: ['fact-a'],
      reason: '显式合并',
    }
    f.raw.sections[0]!.facts.push({
      ...f.raw.sections[0]!.facts[0]!,
      id: 'fact-b',
      text: '第二条独立原文F002',
      steps: ['步骤甲', '步骤乙'],
    })
    f.raw.coverage[0]!.factIds.push('fact-b')
    const restored = restoreProductFusionCoverageOutput(f.raw, f.inputs)
    expect(restored.sections[0]!.facts.map((fact) => fact.inputFactIds)).toEqual([
      ['real-a', 'real-b'],
      ['real-a'],
    ])
    expect(restored.sections[0]!.facts[1]!.steps).toEqual(['步骤甲', '步骤乙'])
    expect(restored.coverage.find((row) => row.inputFactId === 'real-b')!.factIds).toEqual([
      'fact-a',
    ])
  })

  const invalid: {
    name: string
    code: ProductFusionWireErrorCode
    change(f: ReturnType<typeof fixture>): unknown
  }[] = [
    {
      name: '旧fact.inputFactIds即使为空也严拒',
      code: 'invalid-output-schema',
      change: (f) => ({
        ...f.raw,
        sections: [
          { ...f.raw.sections[0], facts: [{ ...f.raw.sections[0]!.facts[0], inputFactIds: [] }] },
        ],
      }),
    },
    {
      name: 'coverage.factIds不能省略',
      code: 'invalid-output-schema',
      change: (f) => ({
        ...f.raw,
        coverage: [{ inputFactId: 'F001', disposition: 'used', reason: '' }, f.raw.coverage[1]],
      }),
    },
    {
      name: 'coverage.reason不能省略',
      code: 'invalid-output-schema',
      change: (f) => ({
        ...f.raw,
        coverage: [
          { inputFactId: 'F001', disposition: 'used', factIds: ['fact-a'] },
          f.raw.coverage[1],
        ],
      }),
    },
    {
      name: '章节多余SKU字段',
      code: 'invalid-output-schema',
      change: (f) => ({ ...f.raw, sections: [{ ...f.raw.sections[0], skuIds: [] }] }),
    },
    {
      name: '最外层假审核证书',
      code: 'invalid-output-schema',
      change: (f) => ({ ...f.raw, reviewCertificate: 'not-real' }),
    },
    {
      name: 'unknowns对象',
      code: 'invalid-output-schema',
      change: (f) => ({ ...f.raw, unknowns: [{ text: '不能转成肯定事实' }] }),
    },
    {
      name: 'used缺真实去向',
      code: 'used-without-reference',
      change: (f) => {
        f.raw.coverage[0]!.factIds = []
      },
    },
    {
      name: 'duplicate缺真实去向',
      code: 'used-without-reference',
      change: (f) => {
        f.raw.coverage[0]!.disposition = 'duplicate'
        f.raw.coverage[0]!.factIds = []
      },
    },
    {
      name: '排除却指向事实',
      code: 'excluded-with-reference',
      change: (f) => {
        f.raw.coverage[0]!.disposition = 'marketing'
        f.raw.coverage[0]!.reason = '模型声称排除'
      },
    },
    {
      name: '排除理由空白',
      code: 'excluded-without-reason',
      change: (f) => {
        f.raw.coverage[1]!.reason = '  '
      },
    },
    {
      name: '覆盖缺一普通输入',
      code: 'missing-coverage',
      change: (f) => {
        f.raw.coverage.pop()
      },
    },
    {
      name: '覆盖重复输入',
      code: 'duplicate-coverage',
      change: (f) => {
        f.raw.coverage.push({ ...f.raw.coverage[0]! })
      },
    },
    {
      name: '重复fact引用',
      code: 'duplicate-reference',
      change: (f) => {
        f.raw.coverage[0]!.factIds.push('fact-a')
      },
    },
    {
      name: '不存在的fact引用',
      code: 'coverage-fact-mismatch',
      change: (f) => {
        f.raw.coverage[0]!.factIds = ['ghost']
      },
    },
    {
      name: '重复知识factID',
      code: 'duplicate-fact-id',
      change: (f) => {
        f.raw.sections[0]!.facts.push({ ...f.raw.sections[0]!.facts[0]! })
      },
    },
    {
      name: '跨章节重复知识factID',
      code: 'duplicate-fact-id',
      change: (f) => {
        f.raw.sections.push({
          id: 'other',
          title: '第二章',
          facts: [{ ...f.raw.sections[0]!.facts[0]! }],
        })
      },
    },
    {
      name: '孤立事实没有任何真入边',
      code: 'used-without-reference',
      change: (f) => {
        f.raw.sections[0]!.facts.push({ ...f.raw.sections[0]!.facts[0]!, id: 'orphan' })
      },
    },
    {
      name: '未知别名',
      code: 'unknown-alias',
      change: (f) => {
        f.raw.coverage[0]!.inputFactId = 'F999'
      },
    },
    {
      name: '真ID不可冒充传输别名',
      code: 'unknown-alias',
      change: (f) => {
        f.raw.coverage[0]!.inputFactId = 'real-a'
      },
    },
    {
      name: '小写别名',
      code: 'unknown-alias',
      change: (f) => {
        f.raw.coverage[0]!.inputFactId = 'f001'
      },
    },
    {
      name: '带空白别名',
      code: 'invalid-output-schema',
      change: (f) => {
        f.raw.coverage[0]!.inputFactId = ' F001'
      },
    },
    {
      name: 'fact引用不能trim救错',
      code: 'invalid-output-schema',
      change: (f) => {
        f.raw.coverage[0]!.factIds = ['fact-a ']
      },
    },
    {
      name: 'factID不能trim救错',
      code: 'invalid-output-schema',
      change: (f) => {
        f.raw.sections[0]!.facts[0]!.id = ' fact-a'
      },
    },
    {
      name: '待核输入不能声明used',
      code: 'unknown-coverage',
      change: (f) => {
        f.raw.coverage.push({
          inputFactId: 'F003',
          disposition: 'used',
          factIds: ['fact-a'],
          reason: '',
        })
      },
    },
    {
      name: '待核输入不能由模型排除或重做unclear',
      code: 'unknown-coverage',
      change: (f) => {
        f.raw.coverage.push({
          inputFactId: 'F003',
          disposition: 'unclear',
          factIds: [],
          reason: '模型试图代处置',
        })
      },
    },
  ]
  it.each(invalid)('$name', ({ code, change }) => {
    const f = fixture(),
      changed = change(f)
    expectCode(
      () => restoreProductFusionCoverageOutput(changed === undefined ? f.raw : changed, f.inputs),
      code,
    )
  })

  it('一次反馈全部关系错误，不删遗漏普通输入或逐次隐藏后续错误', () => {
    const f = fixture()
    f.raw.coverage = []
    expect(() => restoreProductFusionCoverageOutput(f.raw, f.inputs)).toThrow(
      /F002（真实输入：real-b）[\s\S]*F001（真实输入：real-a）[\s\S]*fact-a/u,
    )
  })
  it('冻结输入重复或保留别名冲突仍在原边界拒绝', () => {
    const f = fixture()
    expectCode(
      () => restoreProductFusionCoverageOutput(f.raw, [...f.inputs, f.first]),
      'duplicate-input-id',
    )
    expectCode(
      () => restoreProductFusionCoverageOutput(f.raw, [input('F001', '保留符号')]),
      'invalid-alias-table',
    )
  })
  it('新旧wire不交叉消费，旧缺反引失败不能靠进入新decoder变成功', () => {
    const f = fixture()
    const legacy = {
      ...f.raw,
      sections: [
        {
          ...f.raw.sections[0],
          facts: [{ ...f.raw.sections[0]!.facts[0], inputFactIds: ['F001'] }],
        },
      ],
    }
    expect(
      restoreProductFusionOutput(legacy, f.inputs).sections[0]!.facts[0]!.inputFactIds,
    ).toEqual(['real-a'])
    expectCode(() => restoreProductFusionCoverageOutput(legacy, f.inputs), 'invalid-output-schema')
    expectCode(() => restoreProductFusionOutput(f.raw, f.inputs), 'invalid-output-schema')
    legacy.sections[0]!.facts[0]!.inputFactIds = []
    expectCode(() => restoreProductFusionOutput(legacy, f.inputs), 'invalid-output-schema')
    expectCode(() => restoreProductFusionCoverageOutput(legacy, f.inputs), 'invalid-output-schema')
  })
  it('不同冻结来源即使同F编号也分别还原本批真ID/证据，没有全局引用表复用', () => {
    const a = input('store-a-input', '同文'),
      b = input('store-b-input', '同文')
    const raw: Wire = {
      title: '夹具',
      sections: [{ id: 's', title: '正文', facts: [{ id: 'f', text: '同文', skuIds: [] }] }],
      conflicts: [],
      unknowns: [],
      coverage: [{ inputFactId: 'F001', disposition: 'used', factIds: ['f'], reason: '' }],
    }
    expect(createProductFusionAliases([a]).fingerprint).not.toBe(
      createProductFusionAliases([b]).fingerprint,
    )
    const first = restoreProductFusionCoverageOutput(raw, [a]),
      second = restoreProductFusionCoverageOutput(raw, [b])
    expect(first.sections[0]!.facts[0]!.inputFactIds).toEqual([a.id])
    expect(second.sections[0]!.facts[0]!.inputFactIds).toEqual([b.id])
    expect(second.inputs[0]!.evidence).toEqual(b.evidence)
  })
})

describe('反演后的原最终校验仍独立执行', () => {
  it.each(['扩大', '缩小', '通用缩SKU'] as const)('SKU%s仍拒，不由反演修正原范围', (mode) => {
    const f = fixture()
    if (mode === '通用缩SKU') f.first.skuIds = []
    f.raw.sections[0]!.facts[0]!.skuIds = mode === '扩大' ? [] : ['sku-one']
    const final = assembleProductImageUnknowns(restoreProductFusionCoverageOutput(f.raw, f.inputs))
    expect(validateProductKnowledgeStructure(final).some((error) => /SKU/u.test(error))).toBe(true)
    expect(final.sections[0]!.facts[0]!.skuIds).toEqual(f.raw.sections[0]!.facts[0]!.skuIds)
  })
  it('数值和否定缺失仍由原对应目标锚点校验拒绝', () => {
    const f = fixture()
    f.raw.sections[0]!.facts[0]!.text = '型号M1，厚度3mm'
    f.raw.sections[0]!.facts[0]!.exceptions = []
    f.raw.sections[0]!.facts[0]!.steps = []
    const final = assembleProductImageUnknowns(restoreProductFusionCoverageOutput(f.raw, f.inputs))
    expect(validateProductKnowledgeStructure(final)).toEqual(
      expect.arrayContaining(['关键原文遗漏：2mm', '关键原文遗漏：不支持复制']),
    )
  })
  it.each(['正文', '条件', '例外', '步骤顺序', '标记', '排除'] as const)(
    '人工protected的%s变化仍拒',
    (mode) => {
      const protectedInput = {
        ...input('protected', '人工保护原文', ['sku-one']),
        kind: 'manual' as const,
        protected: true,
        conditions: ['条件甲'],
        exceptions: ['例外乙'],
        steps: ['先甲', '后乙'],
      }
      const raw: Wire = {
        title: '夹具',
        sections: [
          {
            id: 's',
            title: '人工',
            facts: [
              {
                id: 'f',
                text: protectedInput.text,
                skuIds: ['sku-one'],
                protected: true,
                conditions: ['条件甲'],
                exceptions: ['例外乙'],
                steps: ['先甲', '后乙'],
              },
            ],
          },
        ],
        conflicts: [],
        unknowns: [],
        coverage: [{ inputFactId: 'F001', disposition: 'used', factIds: ['f'], reason: '' }],
      }
      expect(
        validateProductKnowledgeStructure(
          restoreProductFusionCoverageOutput(raw, [protectedInput]),
        ),
      ).toEqual([])
      const fact = raw.sections[0]!.facts[0]!
      if (mode === '正文') fact.text = '改写人工原文'
      if (mode === '条件') fact.conditions = []
      if (mode === '例外') fact.exceptions = []
      if (mode === '步骤顺序') fact.steps = ['后乙', '先甲']
      if (mode === '标记') fact.protected = false
      if (mode === '排除') {
        raw.sections[0]!.facts = []
        raw.coverage[0] = {
          inputFactId: 'F001',
          disposition: 'out-of-scope',
          factIds: [],
          reason: '不能以此排除人工保护',
        }
      }
      expect(
        validateProductKnowledgeStructure(
          restoreProductFusionCoverageOutput(raw, [protectedInput]),
        ),
      ).toContain(mode === '排除' ? '受保护人工知识被排除' : '受保护人工知识被修改')
    },
  )
  it('无锚点的无关正文可能结构合格，decoder绝不伪造语义passed或审核证据', () => {
    const actual = input('real-model', '只说明型号M1')
    const raw: Wire = {
      title: '夹具',
      sections: [
        { id: 's', title: '正文', facts: [{ id: 'f', text: '无依据承诺24小时发货', skuIds: [] }] },
      ],
      conflicts: [],
      unknowns: [],
      coverage: [{ inputFactId: 'F001', disposition: 'used', factIds: ['f'], reason: '' }],
    }
    const restored = restoreProductFusionCoverageOutput(raw, [actual])
    expect(validateProductKnowledgeStructure(restored)).toEqual([])
    expect(restored.sections[0]!.facts[0]!.text).toBe(raw.sections[0]!.facts[0]!.text)
    for (const field of ['passed', 'validation', 'review'])
      expect(Object.hasOwn(restored, field)).toBe(false)
    // 此合成反例明确展示结构检查的边界；生产必须继续真实独立检查，不能把本测试描述为语义通过。
  })
})

function pixel(): ImageLearningResult {
  return {
    schemaVersion: 1,
    id: 'pixel-current',
    contentHash: 'pixel-sha',
    assetId: 'asset',
    cacheKey: imageUnderstandingCacheKey({ contentHash: 'pixel-sha', modelFingerprint: 'model' }),
    promptVersion: IMAGE_UNDERSTANDING_PROMPT_VERSION,
    preprocessingVersion: IMAGE_PREPROCESSING_VERSION,
    modelFingerprint: 'model',
    contextFingerprint: '',
    viewMode: 'single',
    status: 'complete',
    finishReason: 'stop',
    createdAt: 1,
    rawResponse: 'fixture only',
    result: {
      facts: [{ text: '长度45mm，不支持复制。', kind: 'visible', anchors: ['45mm', '不支持复制'] }],
      unknowns: ['型号末位不清'],
    },
  }
}
function groupedFixture() {
  const row = pixel()
  const image = (id: string, skuIds: string[], unknown = false): ProductInputFact => ({
    ...input(id, unknown ? '图片待核实限制：型号末位不清' : row.result.facts[0]!.text, skuIds),
    kind: 'image',
    anchors: unknown ? [] : ['45mm', '不支持复制'],
    evidence: [
      {
        kind: 'image',
        sourceId: `source-${id}`,
        bindingId: `binding-${id}`,
        revision: 1,
        resultId: row.id,
        imageSha256: row.contentHash,
      },
    ],
  })
  return {
    inputs: [
      image('z-common', []),
      image('a-sku', ['sku-one']),
      image('u-common', [], true),
      image('u-sku', ['sku-one'], true),
    ],
    options: { pixelResults: [row] } satisfies ProductFusionGroupsOptions,
  }
}
function groupedWire(inputs: ProductInputFact[], options: ProductFusionGroupsOptions) {
  const retained = new Set(productRetainedUnknownInputs(inputs).map((input) => input.id))
  const payload = {
    inputFacts: inputs.filter((input) => !retained.has(input.id)),
    programRetainedUnknowns: inputs
      .filter((input) => retained.has(input.id))
      .map((input) => ({ inputFactId: input.id, text: input.text, skuIds: input.skuIds })),
  }
  const encoded = encodeProductFusionGroups(payload, inputs, options)
  const raw: Wire = {
    title: '图像协议夹具',
    sections: [
      {
        id: 's',
        title: '图文',
        facts: encoded.messagesPayload.inputFacts.map((input, index) => ({
          id: `fact-${index}`,
          text: input.text,
          skuIds: input.skuIds,
          conditions: input.conditions,
          exceptions: input.exceptions,
          steps: input.steps,
          protected: input.protected,
        })),
      },
    ],
    conflicts: [],
    unknowns: [],
    coverage: encoded.messagesPayload.inputFacts.map((input, index) => ({
      inputFactId: input.id,
      disposition: 'used',
      factIds: [`fact-${index}`],
      reason: '',
    })),
  }
  return { raw, encoded }
}

/** 仅对合成图构造旧契约对照，验证拒绝集合未变；生产/历史模型raw绝不经过此函数转换。 */
function legacyGraphFixture(raw: Wire) {
  return {
    ...raw,
    sections: raw.sections.map((section) => ({
      ...section,
      facts: section.facts.map((fact) => ({
        ...fact,
        inputFactIds: raw.coverage
          .filter((row) => row.factIds.includes(fact.id))
          .map((row) => row.inputFactId),
      })),
    })),
  }
}
function scopeError(action: () => unknown) {
  try {
    action()
    throw Error('预期范围契约错误没有发生')
  } catch (cause) {
    expect(cause).toBeInstanceOf(ProductFusionGroupsError)
    return cause as ProductFusionGroupsError
  }
}

describe('coverage图复用原严格像素scope展开', () => {
  it('同图跨SKU按真实原范围展开，原输入/来源/未知逐项保留', () => {
    const f = groupedFixture(),
      { raw, encoded } = groupedWire(f.inputs, f.options),
      before = structuredClone({ raw, inputs: f.inputs })
    expect(encoded.hasGroups).toBe(true)
    expect(raw.sections[0]!.facts).toHaveLength(1)
    const restored = assembleProductImageUnknowns(
      restoreProductFusionCoverageGroupsOutput(raw, f.inputs, f.options),
    )
    expect(restored).toEqual(
      assembleProductImageUnknowns(
        restoreProductFusionGroupsOutput(legacyGraphFixture(raw), f.inputs, f.options),
      ),
    )
    expect(restored.inputs).toEqual(f.inputs)
    expect(restored.sections[0]!.facts).toHaveLength(2)
    for (const input of f.inputs) {
      const coverage = restored.coverage.find((row) => row.inputFactId === input.id)!
      if (input.text.startsWith('图片待核实限制：')) {
        expect(coverage).toMatchObject({ disposition: 'unclear', factIds: [] })
        continue
      }
      const fact = restored.sections
        .flatMap((section) => section.facts)
        .find((fact) => coverage.factIds.includes(fact.id))!
      expect(fact).toMatchObject({
        text: input.text,
        skuIds: input.skuIds,
        inputFactIds: [input.id],
        conditions: [],
        exceptions: [],
        steps: [],
      })
    }
    expect(validateProductKnowledgeStructure(restored)).toEqual([])
    expect({ raw, inputs: f.inputs }).toEqual(before)
  })
  it('同scope多个真实来源也保留全部引用，不因canonical缩成一条丢来源', () => {
    const f = groupedFixture(),
      original = f.inputs[0]!
    f.inputs.push({
      ...structuredClone(original),
      id: 'y-second-common',
      evidence: [
        {
          kind: 'image',
          sourceId: 'second-common-source',
          bindingId: 'second-common-binding',
          revision: 1,
          resultId: f.options.pixelResults[0]!.id,
          imageSha256: f.options.pixelResults[0]!.contentHash,
        },
      ],
    })
    const { raw } = groupedWire(f.inputs, f.options)
    const restored = assembleProductImageUnknowns(
      restoreProductFusionCoverageGroupsOutput(raw, f.inputs, f.options),
    )
    expect(restored.sections[0]!.facts.find((fact) => !fact.skuIds.length)!.inputFactIds).toEqual([
      'y-second-common',
      'z-common',
    ])
    expect(restored.sections[0]!.facts.find((fact) => fact.skuIds.length)!.inputFactIds).toEqual([
      'a-sku',
    ])
    expect(validateProductKnowledgeStructure(restored)).toEqual([])
  })
  it('不同originalScopes集合混入同fact仍拒，不能仅因canonical均为通用就通过', () => {
    const f = groupedFixture()
    f.inputs.push(input('b-static-common', '独立通用资料'))
    const { raw } = groupedWire(f.inputs, f.options)
    const first = raw.sections[0]!.facts[0]!.id
    raw.sections[0]!.facts = [raw.sections[0]!.facts[0]!]
    raw.coverage.forEach((row) => {
      row.factIds = [first]
    })
    expect(() => restoreProductFusionCoverageGroupsOutput(raw, f.inputs, f.options)).toThrow(
      '混合不同原scope集合',
    )
  })
  it('canonical范围不能由模型改成单SKU，旧范围断言仍严格', () => {
    const f = groupedFixture(),
      { raw } = groupedWire(f.inputs, f.options)
    raw.sections[0]!.facts[0]!.skuIds = ['sku-one']
    expect(() => restoreProductFusionCoverageGroupsOutput(raw, f.inputs, f.options)).toThrow(
      'SKU必须等于canonical输入范围',
    )
  })
  it('两个事实的混scope错误一次完整反馈，包含全部F及真实原范围，首code与旧入口相同', () => {
    const f = groupedFixture()
    f.inputs.push(input('b-static-one', '独立通用甲'), input('c-static-two', '独立通用乙'))
    const { raw, encoded } = groupedWire(f.inputs, f.options)
    const group = encoded.messagesPayload.inputFacts.find((input) => input.kind === 'image')!
    const first = encoded.messagesPayload.inputFacts.find((input) => input.text === '独立通用甲')!
    const second = encoded.messagesPayload.inputFacts.find((input) => input.text === '独立通用乙')!
    const base = raw.sections[0]!.facts[0]!
    raw.sections[0]!.facts = [
      { ...base, id: 'mixed-one', text: `${group.text}；${first.text}` },
      { ...base, id: 'mixed-two', text: `${group.text}；${second.text}` },
    ]
    raw.coverage = [
      {
        inputFactId: group.id,
        disposition: 'used',
        factIds: ['mixed-one', 'mixed-two'],
        reason: '',
      },
      { inputFactId: first.id, disposition: 'used', factIds: ['mixed-one'], reason: '' },
      { inputFactId: second.id, disposition: 'used', factIds: ['mixed-two'], reason: '' },
    ]
    const before = structuredClone({ raw, inputs: f.inputs })
    const old = scopeError(() =>
      restoreProductFusionGroupsOutput(legacyGraphFixture(raw), f.inputs, f.options),
    )
    const all = scopeError(() => restoreProductFusionCoverageGroupsOutput(raw, f.inputs, f.options))
    expect(all.code).toBe(old.code)
    expect(all.code).toBe('mixed-scope-sets')
    expect(old.message).toContain('mixed-one')
    expect(old.message).not.toContain('mixed-two')
    expect(all.message).toContain('mixed-one')
    expect(all.message).toContain('mixed-two')
    for (const input of [group, first, second]) expect(all.message).toContain(input.id)
    expect(all.message).toContain('canonicalSkuIds=[]')
    expect(all.message).toContain('originalScopes=[[],["sku-one"]]')
    expect(all.message).toContain('originalScopes=[[]]')
    expect({ raw, inputs: f.inputs }).toEqual(before)
  })
  it('不同fact的canonical-SKU和混scope一起报告，首个错误类别仍按旧fact检查顺序', () => {
    const f = groupedFixture()
    f.inputs.push(input('b-static-one', '独立通用甲'), input('c-static-two', '独立通用乙'))
    const { raw, encoded } = groupedWire(f.inputs, f.options)
    const group = encoded.messagesPayload.inputFacts.find((input) => input.kind === 'image')!
    const first = encoded.messagesPayload.inputFacts.find((input) => input.text === '独立通用甲')!
    const second = encoded.messagesPayload.inputFacts.find((input) => input.text === '独立通用乙')!
    const base = raw.sections[0]!.facts[0]!
    raw.sections[0]!.facts = [
      { ...base, id: 'sku-wrong-first', text: first.text, skuIds: ['sku-one'] },
      { ...base, id: 'mixed-second', text: `${group.text}；${second.text}` },
    ]
    raw.coverage = [
      { inputFactId: group.id, disposition: 'used', factIds: ['mixed-second'], reason: '' },
      { inputFactId: first.id, disposition: 'used', factIds: ['sku-wrong-first'], reason: '' },
      { inputFactId: second.id, disposition: 'used', factIds: ['mixed-second'], reason: '' },
    ]
    const old = scopeError(() =>
      restoreProductFusionGroupsOutput(legacyGraphFixture(raw), f.inputs, f.options),
    )
    const all = scopeError(() => restoreProductFusionCoverageGroupsOutput(raw, f.inputs, f.options))
    expect(all.code).toBe(old.code)
    expect(all.code).toBe('canonical-sku-mismatch')
    expect(all.message).toContain('sku-wrong-first')
    expect(all.message).toContain('factSkuIds=["sku-one"]')
    expect(all.message).toContain('mixed-second')
    expect(all.message).toContain('混合不同原scope集合')
    for (const input of [group, first, second]) expect(all.message).toContain(input.id)
  })
  it('无完整pixel证明时不合并，仍分别还原通用和SKU事实', () => {
    const f = groupedFixture(),
      options = { pixelResults: [] },
      { raw, encoded } = groupedWire(f.inputs, options)
    expect(encoded.hasGroups).toBe(false)
    expect(raw.sections[0]!.facts).toHaveLength(2)
    const restored = assembleProductImageUnknowns(
      restoreProductFusionCoverageGroupsOutput(raw, f.inputs, options),
    )
    expect(
      restored.sections[0]!.facts.map((fact) => fact.inputFactIds)
        .flat()
        .sort(),
    ).toEqual(['a-sku', 'z-common'])
    expect(validateProductKnowledgeStructure(restored)).toEqual([])
  })
})
