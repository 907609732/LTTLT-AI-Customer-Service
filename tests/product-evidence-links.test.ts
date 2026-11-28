// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type {
  ProductInputFact,
  ProductKnowledgePackage,
} from '../src/shared/contracts/product-knowledge'
import {
  PRODUCT_EVIDENCE_LINKS_VERSION,
  buildProductEvidenceLinks,
} from '../electron/knowledge/product-evidence-links'

/** 合成资料只验证来源定位，不证明任何商品能力或模型语义已经通过。 */
function input(id: string, text: string, skuIds = ['sku-b', 'sku-a']): ProductInputFact {
  return {
    id,
    text,
    skuIds,
    kind: 'image',
    anchors: ['约4g'],
    protected: false,
    conditions: ['需先核对型号'],
    exceptions: ['不含挂链'],
    steps: ['先添加', '后验证'],
    evidence: [
      {
        kind: 'image',
        sourceId: `source-${id}`,
        revision: 2,
        resultId: 'result-one',
        imageSha256: 'sha-one',
        bindingId: `binding-${id}`,
      },
    ],
  }
}
function fixture() {
  const ordinary = input('ordinary', '约4g，不含挂链。正文F001、result-one不作字符串替换。')
  const unknown = input('unknown', '图片待核实限制：原图第2/3区域：末位型号无法辨清。', [
    'sku-a',
    'sku-b',
  ])
  unknown.anchors = []
  const source: ProductInputFact = {
    ...input('text-source', '需要开票先咨询客服。'),
    kind: 'service',
    evidence: [
      {
        kind: 'source',
        sourceId: 'service',
        revision: 3,
        path: ['shipping', 1],
        quote: '完整原文',
        fingerprint: 'source-hash',
      },
    ],
  }
  const manualUnknown: ProductInputFact = {
    ...input('manual-unknown', '人工待核实限制：尚未确认保修条件。'),
    kind: 'manual',
    evidence: [{ kind: 'manual', entryId: 'answer-1', revision: 4, fingerprint: 'manual-hash' }],
  }
  const content: ProductKnowledgePackage = {
    schemaVersion: 1,
    title: '来源定位合成包',
    coveredSkuIds: ['sku-a', 'sku-b'],
    inputs: [unknown, source, ordinary, manualUnknown],
    sections: [
      {
        id: 'section',
        title: '规格与服务',
        facts: [
          {
            id: 'fact',
            text: '输出约4g，不含挂链。',
            skuIds: ['sku-a', 'sku-b'],
            inputFactIds: ['ordinary', 'text-source'],
            conditions: ['需先核对型号'],
            exceptions: ['不含挂链'],
            steps: ['先添加', '后验证'],
            risk: 'normal',
            protected: false,
          },
        ],
      },
    ],
    conflicts: [],
    unknowns: [unknown.text, manualUnknown.text],
    coverage: [],
  }
  return { ordinary, unknown, source, manualUnknown, content }
}
function entry(content: ProductKnowledgePackage) {
  return buildProductEvidenceLinks(content).facts[0]!
}

describe('商品逐依据审查定位索引', () => {
  it('只列事实真实引用，完整保留所有原文/范围/证据与可选限制字段，不增加语义结论', () => {
    const f = fixture(),
      before = structuredClone(f)
    const links = buildProductEvidenceLinks(f.content)
    expect(PRODUCT_EVIDENCE_LINKS_VERSION).toBe('product-evidence-links-v1-location-only')
    expect(links.purpose).toBe('evidence-location-only')
    expect(links.semanticApproval).toBe(false)
    const fact = links.facts[0]!
    expect(fact.factId).toBe('fact')
    expect(fact.ordinaryRefs).toEqual(
      [f.ordinary, f.source].map(({ id, ...original }) => ({ inputFactId: id, ...original })),
    )
    expect(fact.retainedUnknownRefs).toEqual([])
    expect(fact.missingInputFactIds).toEqual([])
    expect(fact.ambiguousInputFactIds).toEqual([])
    expect(fact.sameImageUnknownCandidates).toEqual([
      {
        inputFactId: 'unknown',
        matches: [
          {
            ordinaryInputFactId: 'ordinary',
            resultId: 'result-one',
            imageSha256: 'sha-one',
            regionRelation: 'unavailable',
            unknownRegion: { index: 2, count: 3 },
            ordinaryEvidenceIndexes: [0],
            unknownEvidenceIndexes: [0],
          },
        ],
      },
    ])
    expect(links).not.toHaveProperty('passed')
    expect(fact).not.toHaveProperty('sameImageUnknownIds')
    expect(f).toEqual(before)
  })

  it('返回独立副本，调用者修改索引的证据、文本和数组不会改JSON真源', () => {
    const f = fixture(),
      before = structuredClone(f.content),
      fact = entry(f.content)
    fact.ordinaryRefs[0]!.text = '调用方临时编辑'
    fact.ordinaryRefs[0]!.skuIds.push('new-sku')
    fact.ordinaryRefs[0]!.steps!.reverse()
    const evidence = fact.ordinaryRefs[1]!.evidence[0]!
    if (evidence.kind !== 'source') throw Error('夹具必须保持原文字来源')
    evidence.path.push('new-field')
    evidence.quote = '修改副本'
    fact.sameImageUnknownCandidates[0]!.matches[0]!.ordinaryEvidenceIndexes.push(5)
    expect(f.content).toEqual(before)
  })

  it('实际直接引用的图片未知和人工未知另列，不能冒充普通依据或从未知产生自证明候选', () => {
    const f = fixture()
    f.content.sections[0]!.facts[0]!.inputFactIds = ['unknown', 'manual-unknown']
    const fact = entry(f.content)
    expect(fact.ordinaryRefs).toEqual([])
    expect(fact.retainedUnknownRefs).toEqual(
      [f.unknown, f.manualUnknown].map(({ id, ...original }) => ({ inputFactId: id, ...original })),
    )
    expect(fact.sameImageUnknownCandidates).toEqual([])
    expect(fact.missingInputFactIds).toEqual([])
  })

  it('直接引用的未知仍可作为同图候选重复定位，但不增加图边或肯定事实', () => {
    const f = fixture()
    f.content.sections[0]!.facts[0]!.inputFactIds.push('unknown')
    const before = structuredClone(f.content),
      fact = entry(f.content)
    expect(fact.retainedUnknownRefs.map((row) => row.inputFactId)).toEqual(['unknown'])
    expect(fact.sameImageUnknownCandidates.map((row) => row.inputFactId)).toEqual(['unknown'])
    expect(f.content).toEqual(before)
  })

  it('缺失引用逐字列出，不补造原料；重复真实ID列歧义而不任选首条', () => {
    const f = fixture(),
      copy = structuredClone(f.ordinary)
    copy.text = '同ID的另一段真实原文'
    f.content.inputs.push(copy)
    f.content.sections[0]!.facts[0]!.inputFactIds = [
      'missing',
      'ordinary',
      'text-source',
      'missing',
    ]
    const fact = entry(f.content)
    expect(fact.missingInputFactIds).toEqual(['missing', 'missing'])
    expect(fact.ambiguousInputFactIds).toEqual(['ordinary'])
    expect(fact.ordinaryRefs.map((row) => row.inputFactId)).toEqual(['text-source'])
    expect(fact.sameImageUnknownCandidates).toEqual([])
  })

  it('同ID多条未知不选任一作为限制候选，直接引用时也明确歧义', () => {
    const f = fixture()
    f.content.inputs.push({
      ...structuredClone(f.unknown),
      text: '图片待核实限制：另一段不明确原文',
    })
    f.content.sections[0]!.facts[0]!.inputFactIds.push('unknown')
    const fact = entry(f.content)
    expect(fact.sameImageUnknownCandidates).toEqual([])
    expect(fact.retainedUnknownRefs).toEqual([])
    expect(fact.ambiguousInputFactIds).toEqual(['unknown'])
  })

  it('重复事实ID与重复引用均保留原记录，不靠索引去重洗掉原始契约错误', () => {
    const f = fixture(),
      fact = f.content.sections[0]!.facts[0]!
    fact.inputFactIds = ['ordinary', 'ordinary']
    f.content.sections[0]!.facts.push(structuredClone(fact))
    const links = buildProductEvidenceLinks(f.content)
    expect(links.facts.map((fact) => fact.factId)).toEqual(['fact', 'fact'])
    expect(links.facts[0]!.ordinaryRefs.map((row) => row.inputFactId)).toEqual([
      'ordinary',
      'ordinary',
    ])
    expect(links.facts[0]!.sameImageUnknownCandidates[0]!.matches).toHaveLength(2)
  })

  const unrelated: { name: string; change(f: ReturnType<typeof fixture>): void }[] = [
    {
      name: '相同SHA但不同resultId绝不关联',
      change: (f) => {
        const e = f.unknown.evidence[0]!
        if (e.kind === 'image') e.resultId = 'other-result'
      },
    },
    {
      name: '相同resultId但不同SHA绝不关联',
      change: (f) => {
        const e = f.unknown.evidence[0]!
        if (e.kind === 'image') e.imageSha256 = 'other-sha'
      },
    },
    {
      name: '不同SKU集合不借同像素套用未知',
      change: (f) => {
        f.unknown.skuIds = ['sku-a']
      },
    },
    {
      name: '通用未知不直接套给SKU专属输入',
      change: (f) => {
        f.unknown.skuIds = []
      },
    },
    {
      name: '相同SKU重复项不被规范成合法范围',
      change: (f) => {
        f.unknown.skuIds = ['sku-a', 'sku-b', 'sku-a']
      },
    },
    {
      name: '仅同sourceId不能替代真实像素身份',
      change: (f) => {
        const e = f.unknown.evidence[0]!,
          o = f.ordinary.evidence[0]!
        if (e.kind === 'image' && o.kind === 'image') {
          e.sourceId = o.sourceId
          e.resultId = 'different'
        }
      },
    },
    {
      name: '文字quote含resultId也不是图像证据',
      change: (f) => {
        f.ordinary.evidence = [
          {
            kind: 'source',
            sourceId: 's',
            revision: 1,
            path: [],
            quote: 'result-one sha-one',
            fingerprint: 'h',
          },
        ]
      },
    },
    {
      name: '未引用该图片输入时不借其它全包资料关联',
      change: (f) => {
        f.content.sections[0]!.facts[0]!.inputFactIds = ['text-source']
      },
    },
  ]
  for (const item of unrelated)
    it(item.name, () => {
      const f = fixture()
      item.change(f)
      expect(entry(f.content).sameImageUnknownCandidates).toEqual([])
    })

  it('按真实input原范围定位，不按模型输出SKU猜候选适用或补关联', () => {
    const f = fixture()
    f.content.sections[0]!.facts[0]!.skuIds = ['different-output-sku']
    expect(entry(f.content).sameImageUnknownCandidates.map((row) => row.inputFactId)).toEqual([
      'unknown',
    ])
    expect(f.content.sections[0]!.facts[0]!.skuIds).toEqual(['different-output-sku'])
  })

  it('相同像素多个来源位置仅聚合证据索引，原证据完整顺序和重复均保留', () => {
    const f = fixture()
    const extra = structuredClone(f.ordinary.evidence[0]!)
    if (extra.kind !== 'image') throw Error('必须保持合成图证据')
    extra.sourceId = 'another-position'
    f.ordinary.evidence.unshift({ kind: 'manual', entryId: 'm', revision: 1, fingerprint: 'h' })
    f.ordinary.evidence.push(extra, structuredClone(extra))
    f.unknown.evidence.push(structuredClone(f.unknown.evidence[0]!))
    const fact = entry(f.content)
    expect(fact.ordinaryRefs[0]!.evidence).toEqual(f.ordinary.evidence)
    expect(fact.sameImageUnknownCandidates[0]!.matches).toEqual([
      {
        ordinaryInputFactId: 'ordinary',
        resultId: 'result-one',
        imageSha256: 'sha-one',
        regionRelation: 'unavailable',
        unknownRegion: { index: 2, count: 3 },
        ordinaryEvidenceIndexes: [1, 2, 3],
        unknownEvidenceIndexes: [0, 1],
      },
    ])
  })

  it('同事实多条真实图依据共享未知时逐条列matches，不把只匹配其中一个结果的未知扩到其它图', () => {
    const f = fixture(),
      second = input('second', '第二张图原文')
    const alternate = structuredClone(second.evidence[0]!)
    if (alternate.kind !== 'image') throw Error('必须保持合成图证据')
    alternate.resultId = 'second-result'
    alternate.imageSha256 = 'second-sha'
    second.evidence.push(alternate)
    f.content.inputs.push(second)
    f.content.sections[0]!.facts[0]!.inputFactIds.push(second.id)
    const matches = entry(f.content).sameImageUnknownCandidates[0]!.matches
    expect(matches.map((row) => row.ordinaryInputFactId)).toEqual(['ordinary', 'second'])
    expect(matches.map((row) => row.resultId)).toEqual(['result-one', 'result-one'])
    expect(matches[1]!.ordinaryEvidenceIndexes).toEqual([0])
  })

  it('明确不同未知region分别展示且始终未确认匹配，不从普通正文的区域或步骤号猜定位', () => {
    const f = fixture()
    f.ordinary.text = '原图第1/3区域：步骤2：本区域文字，不代表结构化定位证明。'
    const other = input('region-one', '图片待核实限制：原图第1/3区域：另一处字样不清。')
    f.content.inputs.push(other)
    const candidates = entry(f.content).sameImageUnknownCandidates
    expect(candidates.map((row) => row.inputFactId)).toEqual(['unknown', 'region-one'])
    expect(candidates.map((row) => row.matches[0]!.unknownRegion)).toEqual([
      { index: 2, count: 3 },
      { index: 1, count: 3 },
    ])
    expect(candidates.flatMap((row) => row.matches).map((row) => row.regionRelation)).toEqual([
      'unavailable',
      'unavailable',
    ])
    expect(
      candidates
        .flatMap((row) => row.matches)
        .every((row) => !Object.hasOwn(row, 'ordinaryRegion')),
    ).toBe(true)
  })

  const unlocated = [
    '图片待核实限制：原始单图型号无法辨认。',
    '图片待核实限制：正文引用“原图第2/3区域：”但没有程序定位前缀。',
    '图片待核实限制：原图第0/3区域：非法序号',
    '图片待核实限制：原图第4/3区域：超过区域总数',
    '图片待核实限制：原图第2/0区域：非法总数',
    '图片待核实限制：原图第9007199254740992/9007199254740993区域：非安全整数',
    '图片待核实限制：原图第02/03区域：不是程序规范格式',
  ]
  for (const text of unlocated)
    it(`无可信未知区域前缀仍只列同图未定位候选：${text}`, () => {
      const f = fixture()
      f.unknown.text = text
      const match = entry(f.content).sameImageUnknownCandidates[0]!.matches[0]!
      expect(match.regionRelation).toBe('unavailable')
      expect(match).not.toHaveProperty('unknownRegion')
    })

  it('未知分类严格复用原helper，静态文字中的同名前缀不擅自变成程序未知', () => {
    const f = fixture()
    f.unknown.kind = 'static'
    f.content.sections[0]!.facts[0]!.inputFactIds.push('unknown')
    const fact = entry(f.content)
    expect(fact.retainedUnknownRefs).toEqual([])
    expect(fact.ordinaryRefs.map((row) => row.inputFactId)).toEqual([
      'ordinary',
      'text-source',
      'unknown',
    ])
    expect(fact.sameImageUnknownCandidates).toEqual([])
  })

  it('人工未知实际带同图真实证据时也只作未定位候选，人工身份不升级能力', () => {
    const f = fixture()
    f.manualUnknown.evidence.push(structuredClone(f.ordinary.evidence[0]!))
    const fact = entry(f.content)
    expect(fact.sameImageUnknownCandidates.map((row) => row.inputFactId)).toEqual([
      'unknown',
      'manual-unknown',
    ])
    expect(fact.sameImageUnknownCandidates[1]!.matches[0]).toMatchObject({
      regionRelation: 'unavailable',
      unknownEvidenceIndexes: [1],
    })
    expect(fact.sameImageUnknownCandidates[1]!.matches[0]).not.toHaveProperty('unknownRegion')
  })

  it('可选限制字段缺省保持缺省，输入ID的原型关键字仍精确安全定位', () => {
    const f = fixture()
    delete f.ordinary.conditions
    delete f.ordinary.exceptions
    delete f.ordinary.steps
    f.ordinary.id = '__proto__'
    f.content.sections[0]!.facts[0]!.inputFactIds = ['__proto__']
    const ref = entry(f.content).ordinaryRefs[0]!
    expect(ref.inputFactId).toBe('__proto__')
    expect(ref).not.toHaveProperty('conditions')
    expect(ref).not.toHaveProperty('exceptions')
    expect(ref).not.toHaveProperty('steps')
  })

  it('空事实包返回空索引且不持有模块级资料缓存', () => {
    const f = fixture()
    f.content.sections = []
    expect(buildProductEvidenceLinks(f.content)).toEqual({
      purpose: 'evidence-location-only',
      semanticApproval: false,
      facts: [],
    })
    expect(buildProductEvidenceLinks(fixture().content).facts).toHaveLength(1)
  })
})
