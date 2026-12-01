// @vitest-environment node
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import type {
  ImageLearningResult,
  ProductInputFact,
} from '../src/shared/contracts/product-knowledge'
import { validateProductKnowledgeStructure } from '../src/shared/knowledge/product-package'
import {
  IMAGE_PREPROCESSING_VERSION,
  IMAGE_UNDERSTANDING_PROMPT_VERSION,
  imageUnderstandingCacheKey,
} from '../electron/knowledge/image-understanding'
import {
  ProductFusionWireError,
  restoreProductFusionOutput,
} from '../electron/knowledge/product-fusion-wire'
import {
  PRODUCT_LITERAL_CITATION_RULE_VERSION,
  normalizeLiteralExceptionCitations,
} from '../electron/knowledge/product-literal-citations'
import {
  restoreProductFusionGroupsOutput,
  restoreProductFusionGroupsWithLiteralCitations,
} from '../electron/knowledge/product-fusion-groups'

const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

/** 夹具仅证明关系投影和严格拒绝，不产生真实商品知识或独立语义通过结论。 */
function fixture() {
  const sourceText = '* 本产品不包含卡包、卡套、挂链等。'
  const note: ProductInputFact = {
    id: 'b-note',
    text: sourceText,
    kind: 'image',
    skuIds: [],
    anchors: [],
    protected: false,
    evidence: [
      {
        kind: 'image',
        sourceId: 'image-source',
        bindingId: 'binding',
        revision: 1,
        resultId: 'pixel',
        imageSha256: 'pixel-sha',
      },
    ],
  }
  const base: ProductInputFact = {
    id: 'a-base',
    text: '产品为NFC门卡。',
    kind: 'static',
    skuIds: [],
    anchors: [],
    protected: false,
    evidence: [
      {
        kind: 'source',
        sourceId: 'static-source',
        revision: 1,
        path: [],
        fingerprint: 'source-hash',
      },
    ],
  }
  const row: ImageLearningResult = {
    schemaVersion: 1,
    id: 'pixel',
    contentHash: 'pixel-sha',
    assetId: 'pixel-asset',
    cacheKey: imageUnderstandingCacheKey({
      contentHash: 'pixel-sha',
      modelFingerprint: 'mock-model',
    }),
    promptVersion: IMAGE_UNDERSTANDING_PROMPT_VERSION,
    preprocessingVersion: IMAGE_PREPROCESSING_VERSION,
    modelFingerprint: 'mock-model',
    contextFingerprint: '',
    viewMode: 'single',
    status: 'complete',
    finishReason: 'stop',
    rawResponse: '[]',
    createdAt: 1,
    result: { facts: [{ text: sourceText, kind: 'visible', anchors: [] }], unknowns: [] },
  }
  const raw = {
    title: '字面例外引用夹具',
    sections: [
      {
        id: 'section',
        title: '商品说明',
        facts: [
          {
            id: 'f008',
            text: base.text,
            inputFactIds: ['F001'],
            skuIds: [] as string[],
            conditions: [],
            exceptions: ['本产品不包含卡包、卡套、挂链等'],
            steps: [],
            risk: 'normal' as const,
            protected: false,
          },
        ],
      },
    ],
    conflicts: [],
    unknowns: [],
    coverage: [
      { inputFactId: 'F001', disposition: 'used' as const, factIds: ['f008'], reason: '' },
      { inputFactId: 'F002', disposition: 'used' as const, factIds: ['f008'], reason: '' },
    ],
  }
  return { inputs: [base, note], note, base, row, raw, options: { pixelResults: [row] } }
}

function expectUnrecovered(f: ReturnType<typeof fixture>) {
  const before = JSON.stringify(f)
  const result = normalizeLiteralExceptionCitations(f.raw, f.inputs, f.options)
  expect(result.normalizedRaw).toBe(f.raw)
  expect(result.trace).toEqual([])
  expect(() => restoreProductFusionOutput(result.normalizedRaw, f.inputs)).toThrow(
    ProductFusionWireError,
  )
  expect(JSON.stringify(f)).toBe(before)
}

it('只追加显式used目标的一条精确F反引，原raw/所有正文与数组保留且仍执行原严格恢复', () => {
  const f = fixture(),
    before = structuredClone(f),
    rawBytes = JSON.stringify(f.raw)
  expect(() => restoreProductFusionOutput(f.raw, f.inputs)).toThrow(/没有事实反引/u)
  expect(() => restoreProductFusionGroupsOutput(f.raw, f.inputs, f.options)).toThrow(
    /没有事实反引/u,
  )
  const projected = normalizeLiteralExceptionCitations(f.raw, f.inputs, f.options)
  const normalized = projected.normalizedRaw as typeof f.raw
  expect(projected.trace).toEqual([
    {
      ruleVersion: PRODUCT_LITERAL_CITATION_RULE_VERSION,
      inputFactId: 'b-note',
      inputAlias: 'F002',
      factId: 'f008',
      exceptionIndex: 0,
      field: 'exceptions[0]',
      sourceTextHash: hash(f.note.text),
      formattedSourceTextHash: hash(f.raw.sections[0]!.facts[0]!.exceptions[0]!),
      beforeRefs: ['F001'],
      afterRefs: ['F001', 'F002'],
    },
  ])
  expect(normalized.sections[0]!.facts[0]!.inputFactIds).toEqual(['F001', 'F002'])
  const withoutNewRef = structuredClone(normalized)
  withoutNewRef.sections[0]!.facts[0]!.inputFactIds.pop()
  expect(withoutNewRef).toEqual(f.raw)
  expect(normalized.sections[0]!.facts[0]!.exceptions).toBe(f.raw.sections[0]!.facts[0]!.exceptions)
  expect(normalized.coverage).toBe(f.raw.coverage)
  expect(JSON.stringify(f.raw)).toBe(rawBytes)
  expect(f).toEqual(before)
  const content = restoreProductFusionOutput(normalized, f.inputs)
  expect(content.sections[0]!.facts[0]!.inputFactIds).toEqual(['a-base', 'b-note'])
  expect(validateProductKnowledgeStructure(content)).toEqual([])
  const current = restoreProductFusionGroupsWithLiteralCitations(f.raw, f.inputs, f.options)
  expect(current.content).toEqual(content)
  expect(current.literalCitationTrace).toEqual(projected.trace)
  // 该入口未产生passed、审核证书或模型请求，随后独立校验仍由原学习流程负责。
  expect(Object.hasOwn(current, 'passed')).toBe(false)
})

it.each([
  '* 本产品不包含卡包、卡套、挂链等。',
  '* 本产品不包含卡包、卡套、挂链等',
  '本产品不包含卡包、卡套、挂链等。',
  '本产品不包含卡包、卡套、挂链等',
])('仅允许一次明确格式候选：%s', (source) => {
  const f = fixture()
  f.note.text = source
  f.row.result.facts[0]!.text = source
  expect(normalizeLiteralExceptionCitations(f.raw, f.inputs, f.options).trace).toHaveLength(1)
})

it('SKU集合换序允许，原目标范围数组保持原序', () => {
  const f = fixture()
  f.note.skuIds = ['sku-b', 'sku-a']
  f.raw.sections[0]!.facts[0]!.skuIds = ['sku-a', 'sku-b']
  const result = normalizeLiteralExceptionCitations(f.raw, f.inputs, f.options)
  expect(result.trace).toHaveLength(1)
  expect((result.normalizedRaw as typeof f.raw).sections[0]!.facts[0]!.skuIds).toEqual([
    'sku-a',
    'sku-b',
  ])
})

it.each([
  'unknown',
  'protected-input',
  'protected-fact',
  'static-input',
  'partial',
  'length',
  'missing-stop',
  'old-prompt',
  'old-preprocess',
  'bad-cache',
  'bad-context',
  'missing-pixel',
  'duplicate-pixel',
  'wrong-sha',
  'mixed-evidence',
  'unobserved-text',
  'dynamic-pixel',
  'source-condition',
  'source-exception',
  'source-step',
  'wrong-scope',
  'missing-scope',
  'extra-scope',
  'duplicate-input-scope',
  'duplicate-fact-scope',
  'no-explicit-target',
  'multiple-targets',
  'wrong-target',
  'duplicate-disposition',
  'duplicate-exception',
  'quoted-substring',
  'changed-word',
  'changed-number',
  'internal-space',
  'unicode-normalization',
  'leading-space',
  'twice-prefix',
  'twice-period',
  'other-punctuation',
])('不符合最窄规则的%s不恢复，原严格引用校验仍真实拒绝', (mode) => {
  const f = fixture(),
    fact = f.raw.sections[0]!.facts[0]!,
    row = f.raw.coverage[1]!
  if (mode === 'unknown') {
    f.note.text = '图片待核实限制：本产品不包含卡包、卡套、挂链等'
    f.row.result.facts[0]!.text = f.note.text
    fact.exceptions = [f.note.text]
  }
  if (mode === 'protected-input') f.note.protected = true
  if (mode === 'protected-fact') fact.protected = true
  if (mode === 'static-input') f.note.kind = 'static'
  if (mode === 'partial') f.row.status = 'partial'
  if (mode === 'length') f.row.finishReason = 'length'
  if (mode === 'missing-stop') f.row.finishReason = ''
  if (mode === 'old-prompt') f.row.promptVersion = 'old'
  if (mode === 'old-preprocess') f.row.preprocessingVersion = 'old'
  if (mode === 'bad-cache') f.row.cacheKey = 'different-cache'
  if (mode === 'bad-context') f.row.contextFingerprint = 'different-context'
  if (mode === 'missing-pixel') f.options.pixelResults = []
  if (mode === 'duplicate-pixel') f.options.pixelResults.push(structuredClone(f.row))
  if (mode === 'wrong-sha') {
    const evidence = f.note.evidence[0]!
    if (evidence.kind !== 'image') throw Error('夹具证据错误')
    evidence.imageSha256 = 'other-sha'
  }
  if (mode === 'mixed-evidence') f.note.evidence.push(f.base.evidence[0]!)
  if (mode === 'unobserved-text')
    f.row.result.facts[0]!.text = '别的真实像素文字，不能替任意构造input背书。'
  if (mode === 'dynamic-pixel') f.row.result.facts[0]!.kind = 'dynamic'
  if (mode === 'source-condition') f.note.conditions = ['安装时断电']
  if (mode === 'source-exception') f.note.exceptions = ['另有例外']
  if (mode === 'source-step') f.note.steps = ['先核对型号']
  if (mode === 'wrong-scope') fact.skuIds = ['sku-other']
  if (mode === 'missing-scope') f.note.skuIds = ['sku-a']
  if (mode === 'extra-scope') {
    f.note.skuIds = ['sku-a']
    fact.skuIds = ['sku-a', 'sku-b']
  }
  if (mode === 'duplicate-input-scope') {
    f.note.skuIds = ['sku-a', 'sku-a']
    fact.skuIds = ['sku-a']
  }
  if (mode === 'duplicate-fact-scope') {
    f.note.skuIds = ['sku-a']
    fact.skuIds = ['sku-a', 'sku-a']
  }
  if (mode === 'no-explicit-target') row.factIds = []
  if (mode === 'multiple-targets') row.factIds = ['f008', 'f009']
  if (mode === 'wrong-target') row.factIds = ['f009']
  if (mode === 'duplicate-disposition') {
    // duplicate处置不能代替本规则要求的唯一显式used；旧协议依旧因缺反引而拒绝。
    Object.assign(row, { disposition: 'duplicate' })
  }
  if (mode === 'duplicate-exception') fact.exceptions.push(fact.exceptions[0]!)
  if (mode === 'quoted-substring') fact.exceptions = [`图片引文：“${fact.exceptions[0]}”`]
  if (mode === 'changed-word') fact.exceptions = ['本产品包含卡包、卡套、挂链等']
  if (mode === 'changed-number') {
    f.note.text = '* 重量4g。'
    f.row.result.facts[0]!.text = f.note.text
    fact.exceptions = ['重量5g']
  }
  if (mode === 'internal-space') fact.exceptions = ['本产品不包含卡包、 卡套、挂链等']
  if (mode === 'unicode-normalization') {
    f.note.text = '* ＮＦＣ卡不包含配件。'
    f.row.result.facts[0]!.text = f.note.text
    fact.exceptions = ['NFC卡不包含配件']
  }
  if (mode === 'leading-space') {
    f.note.text = ' ' + f.note.text
    f.row.result.facts[0]!.text = f.note.text
  }
  if (mode === 'twice-prefix') {
    f.note.text = '* ' + f.note.text
    f.row.result.facts[0]!.text = f.note.text
  }
  if (mode === 'twice-period') {
    f.note.text += '。'
    f.row.result.facts[0]!.text = f.note.text
  }
  if (mode === 'other-punctuation') fact.exceptions = ['本产品不包含卡包、卡套、挂链等.']
  expectUnrecovered(f)
})

it('没有显式factIds字段也不恢复；已被另一事实引用时不迁移引用来满足处置', () => {
  const missing = fixture()
  const raw = structuredClone(missing.raw) as Omit<typeof missing.raw, 'coverage'> & {
    coverage: { inputFactId: string; disposition: 'used'; reason: string; factIds?: string[] }[]
  }
  delete raw.coverage[1]!.factIds
  const result = normalizeLiteralExceptionCitations(raw, missing.inputs, missing.options)
  expect(result.normalizedRaw).toBe(raw)
  expect(result.trace).toEqual([])
  expect(() => restoreProductFusionOutput(raw, missing.inputs)).toThrow(ProductFusionWireError)
  const existing = fixture()
  existing.raw.sections[0]!.facts.push({
    ...structuredClone(existing.raw.sections[0]!.facts[0]!),
    id: 'other',
    inputFactIds: ['F002'],
  })
  expectUnrecovered(existing)
})

it.each([
  'duplicate-coverage',
  'duplicate-fact',
  'missing-coverage',
  'unknown-alias',
  'duplicate-reference',
  'extra-key',
  'prototype-key',
])('投影前%s契约错误直接拒绝，不先归一元数据掩盖非法raw', (mode) => {
  const f = fixture()
  let raw: unknown = f.raw
  if (mode === 'duplicate-coverage') f.raw.coverage.push(structuredClone(f.raw.coverage[1]!))
  if (mode === 'duplicate-fact')
    f.raw.sections[0]!.facts.push(structuredClone(f.raw.sections[0]!.facts[0]!))
  if (mode === 'missing-coverage') f.raw.coverage.pop()
  if (mode === 'unknown-alias') f.raw.coverage[1]!.inputFactId = ' F002'
  if (mode === 'duplicate-reference') f.raw.sections[0]!.facts[0]!.inputFactIds.push('F001')
  if (mode === 'extra-key') raw = { ...f.raw, constructor: 'extra' }
  if (mode === 'prototype-key')
    raw = JSON.parse(JSON.stringify(f.raw).replace('{', '{"__proto__":{"polluted":true},'))
  const bytes = JSON.stringify(raw)
  expect(() => normalizeLiteralExceptionCitations(raw, f.inputs, f.options)).toThrow(
    ProductFusionWireError,
  )
  expect(() => restoreProductFusionOutput(raw, f.inputs)).toThrow(ProductFusionWireError)
  expect(JSON.stringify(raw)).toBe(bytes)
  expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false)
})

it('新group入口规范canonical引用后仍按同scope集合展开，旧v2保持拒绝', () => {
  const f = fixture()
  f.base.kind = 'image'
  f.base.evidence = structuredClone(f.note.evidence)
  f.row.result.facts.push({ text: f.base.text, kind: 'visible', anchors: [] })
  const inputs = [
    ...f.inputs,
    { ...structuredClone(f.base), id: 'z-base', skuIds: ['sku-z'] },
    { ...structuredClone(f.note), id: 'z-note', skuIds: ['sku-z'] },
  ]
  expect(() => restoreProductFusionGroupsOutput(f.raw, inputs, f.options)).toThrow(/没有事实反引/u)
  const result = restoreProductFusionGroupsWithLiteralCitations(f.raw, inputs, f.options)
  expect(result.literalCitationTrace).toHaveLength(1)
  expect(
    result.content.sections[0]!.facts.map((fact) => ({
      skuIds: fact.skuIds,
      inputFactIds: fact.inputFactIds,
    })),
  ).toEqual([
    { skuIds: [], inputFactIds: ['a-base', 'b-note'] },
    { skuIds: ['sku-z'], inputFactIds: ['z-base', 'z-note'] },
  ])
  expect(validateProductKnowledgeStructure(result.content)).toEqual([])
  // 若普通正文仅有通用scope，新入口也不能把它借图片组扩大到SKU。
  const mixed = fixture()
  const mixedInputs = [
    ...mixed.inputs,
    { ...structuredClone(mixed.note), id: 'z-note', skuIds: ['sku-z'] },
  ]
  expect(() =>
    restoreProductFusionGroupsWithLiteralCitations(mixed.raw, mixedInputs, mixed.options),
  ).toThrow(/混合不同原scope集合/u)
})
