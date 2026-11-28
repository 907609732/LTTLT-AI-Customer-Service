// @vitest-environment node
import { expect, it } from 'vitest'
import type {
  ImageLearningResult,
  ProductInputFact,
} from '../src/shared/contracts/product-knowledge'
import {
  assembleProductImageUnknowns,
  productBatchSkuIds,
  productRetainedUnknownInputs,
} from '../src/shared/knowledge/product-scope'
import { validateProductKnowledgeStructure } from '../src/shared/knowledge/product-package'
import {
  IMAGE_PREPROCESSING_VERSION,
  IMAGE_UNDERSTANDING_PROMPT_VERSION,
  imageUnderstandingCacheKey,
} from '../electron/knowledge/image-understanding'
import {
  createProductFusionAliases,
  encodeProductFusionInputReferences,
  restoreProductFusionOutput,
} from '../electron/knowledge/product-fusion-wire'
import {
  ProductFusionGroupsError,
  encodeProductFusionGroups,
  restoreProductFusionGroupsOutput,
  type ProductFusionGroupsOptions,
} from '../electron/knowledge/product-fusion-groups'

/** 合成像素证明仅测试分组契约，不冒充真实识图、功能验证或人工知识。 */
function pixel(id = 'pixel-one', sha = 'sha-one'): ImageLearningResult {
  return {
    schemaVersion: 1,
    id,
    contentHash: sha,
    assetId: sha,
    cacheKey: imageUnderstandingCacheKey({ contentHash: sha, modelFingerprint: 'fixture-model' }),
    promptVersion: IMAGE_UNDERSTANDING_PROMPT_VERSION,
    preprocessingVersion: IMAGE_PREPROCESSING_VERSION,
    modelFingerprint: 'fixture-model',
    contextFingerprint: '',
    viewMode: 'single',
    status: 'complete',
    finishReason: 'stop',
    createdAt: 1,
    rawResponse: JSON.stringify([
      JSON.stringify({
        facts: [
          { text: '图中文字45mm，不支持复制。', kind: 'visible', conditions: [], sequence: null },
        ],
        unknowns: ['原图第2/2区域：字样未辨清。'],
      }),
    ]),
    result: {
      facts: [
        { text: '图中文字45mm，不支持复制。', kind: 'visible', anchors: ['45mm', '不支持复制'] },
      ],
      unknowns: ['原图第2/2区域：字样未辨清。'],
    },
  }
}
function image(
  id: string,
  skuIds: string[],
  text = '图中文字45mm，不支持复制。',
  result = pixel(),
): ProductInputFact {
  return {
    id,
    text,
    skuIds,
    kind: 'image',
    anchors: ['45mm', '不支持复制'],
    protected: false,
    evidence: [
      {
        kind: 'image',
        sourceId: 'source-' + id,
        revision: 1,
        resultId: result.id,
        imageSha256: result.contentHash,
        bindingId: 'binding-' + id,
      },
    ],
  }
}
function fixture() {
  const row = pixel()
  const common = image('z-common', [])
  const sku = image('a-sku', ['sku-three'])
  const unknown = (id: string, skuIds: string[]) => ({
    ...image(id, skuIds, '图片待核实限制：原图第2/2区域：字样未辨清。'),
    anchors: [],
  })
  return {
    inputs: [sku, unknown('u-sku', ['sku-three']), common, unknown('u-common', [])],
    common,
    sku,
    options: { pixelResults: [row] } satisfies ProductFusionGroupsOptions,
  }
}
function payload(inputs: ProductInputFact[]) {
  const retained = new Set(productRetainedUnknownInputs(inputs).map((input) => input.id))
  return {
    skuIds: productBatchSkuIds(inputs),
    inputFacts: inputs.filter((input) => !retained.has(input.id)),
    programRetainedUnknowns: inputs
      .filter((input) => retained.has(input.id))
      .map((input) => ({ inputFactId: input.id, text: input.text, skuIds: input.skuIds })),
    inputScope: {
      inputFactCount: inputs.length,
      imageInputFactCount: inputs.filter((input) => input.kind === 'image').length,
    },
    batchSkuScope: {
      productSkuIds: productBatchSkuIds(inputs),
      batchSkuIds: productBatchSkuIds(inputs),
      commonInputFactIds: inputs.filter((input) => !input.skuIds.length).map((input) => input.id),
      inputScopes: inputs.map((input) => ({ inputFactId: input.id, skuIds: input.skuIds })),
    },
    inputSourceGroups: [
      {
        sourceIds: [
          ...new Set(
            inputs.flatMap((input) =>
              input.evidence.flatMap((evidence) =>
                evidence.kind === 'image' ? [evidence.sourceId] : [],
              ),
            ),
          ),
        ].sort(),
        inputFactIds: inputs.map((input) => input.id),
      },
    ],
    other: { id: 'z-common', text: '原文z-common F001不可替换' },
  }
}
function output(wire: ReturnType<typeof payload>) {
  return {
    title: '纯协议夹具',
    sections: [
      {
        id: 'section',
        title: '可见文字',
        facts: wire.inputFacts.map((input, i) => ({
          id: 'fact-' + i,
          text: input.text,
          inputFactIds: [input.id],
          skuIds: input.skuIds,
          conditions: input.conditions ?? [],
          exceptions: input.exceptions ?? [],
          steps: input.steps ?? [],
          risk: 'normal' as const,
          protected: input.protected,
        })),
      },
    ],
    conflicts: [],
    unknowns: [],
    coverage: wire.inputFacts.map((input) => ({
      inputFactId: input.id,
      disposition: 'used',
      reason: '',
    })),
  }
}
function errorCode(action: () => unknown, code: string) {
  try {
    action()
    throw Error('预期契约错误未发生')
  } catch (cause) {
    expect(cause).toBeInstanceOf(ProductFusionGroupsError)
    expect((cause as ProductFusionGroupsError).code).toBe(code)
    return cause as ProductFusionGroupsError
  }
}

it('仅同像素同profile跨scope压成一个普通原料，通用canonical优先，未知和完整来源仍分别保留', () => {
  const f = fixture(),
    original = payload(f.inputs),
    before = structuredClone({ f, original })
  const encoded = encodeProductFusionGroups(original, f.inputs, f.options)
  expect(encoded.hasGroups).toBe(true)
  expect(encoded.messagesPayload.inputFacts).toHaveLength(1)
  expect(encoded.messagesPayload.inputFacts[0]!.skuIds).toEqual([])
  expect(encoded.messagesPayload.inputFacts[0]!.text).toBe(f.common.text)
  const grouped = encoded.messagesPayload.inputFacts[0] as ProductInputFact & {
    originalScopes: { skuIds: string[]; occurrences: number }[]
  }
  expect(grouped.originalScopes).toEqual([
    { skuIds: [], occurrences: 1 },
    { skuIds: ['sku-three'], occurrences: 1 },
  ])
  expect(encoded.messagesPayload.programRetainedUnknowns).toHaveLength(2)
  expect(encoded.messagesPayload.batchSkuScope.inputScopes).toHaveLength(3)
  expect(encoded.messagesPayload.inputSourceGroups[0]!.inputFactIds).toHaveLength(3)
  expect(encoded.messagesPayload.other).toEqual(original.other)
  expect(encoded.messagesPayload.inputSourceGroups[0]!.sourceIds).toEqual(
    original.inputSourceGroups[0]!.sourceIds,
  )
  const changedSource = structuredClone(f.inputs)
  const changedEvidence = changedSource[0]!.evidence[0]!
  if (changedEvidence.kind !== 'image') throw Error('夹具必须保持真实图像证据类型')
  changedEvidence.revision = 2
  expect(
    encodeProductFusionGroups(payload(changedSource), changedSource, f.options).contextFingerprint,
  ).not.toBe(encoded.contextFingerprint)
  expect({ f, original }).toEqual(before)
})

it('actual可选限制字段仍缺省时，允许现有compact投影的三个空数组而不改原profile', () => {
  const f = fixture(),
    wire = structuredClone(payload(f.inputs)),
    before = structuredClone(f.inputs)
  for (const input of wire.inputFacts) {
    input.conditions = []
    input.exceptions = []
    input.steps = []
  }
  const encoded = encodeProductFusionGroups(wire, f.inputs, f.options)
  expect(encoded.hasGroups).toBe(true)
  expect(encoded.messagesPayload.inputFacts[0]).toMatchObject({
    conditions: [],
    exceptions: [],
    steps: [],
  })
  expect(Object.hasOwn(f.common, 'conditions')).toBe(false)
  expect(f.inputs).toEqual(before)
})

it.each(['text', 'kind', 'anchors', 'protected', 'conditions', 'exceptions', 'steps', 'skuIds'])(
  '非canonical原wire成员的%s被改也必须拒绝，不能合并后静默丢掉',
  (field) => {
    const f = fixture(),
      wire = structuredClone(payload(f.inputs)),
      before = structuredClone(f.inputs)
    const member = wire.inputFacts.find((input) => input.id === f.sku.id)!
    if (field === 'text') member.text += '改写'
    if (field === 'kind') member.kind = 'static'
    if (field === 'anchors') member.anchors = [...member.anchors].reverse()
    if (field === 'protected') member.protected = true
    if (field === 'conditions') member.conditions = ['不同前提']
    if (field === 'exceptions') member.exceptions = ['不同例外']
    if (field === 'steps') member.steps = ['不同操作']
    if (field === 'skuIds') member.skuIds = []
    errorCode(() => encodeProductFusionGroups(wire, f.inputs, f.options), 'input-profile-mismatch')
    expect(f.inputs).toEqual(before)
  },
)

it('严格解码后按每原scope展开独立事实和coverage，原JSON文字/条件/步骤保全且仍需原完整校验', () => {
  const f = fixture(),
    encoded = encodeProductFusionGroups(payload(f.inputs), f.inputs, f.options)
  const raw = output(encoded.messagesPayload),
    before = structuredClone({ raw, inputs: f.inputs })
  const decoded = restoreProductFusionGroupsOutput(raw, f.inputs, f.options)
  const facts = decoded.sections[0]!.facts
  expect(facts).toHaveLength(2)
  expect(facts.map((fact) => fact.skuIds)).toEqual([[], ['sku-three']])
  expect(facts.map((fact) => fact.inputFactIds)).toEqual([['z-common'], ['a-sku']])
  for (const fact of facts)
    expect(fact).toMatchObject({
      text: raw.sections[0]!.facts[0]!.text,
      conditions: [],
      exceptions: [],
      steps: [],
    })
  expect(new Set(facts.map((fact) => fact.id)).size).toBe(2)
  expect(decoded.inputs).toEqual(f.inputs)
  expect(decoded.coverage).toHaveLength(2)
  for (const row of decoded.coverage)
    expect(row.factIds).toEqual(
      facts.filter((fact) => fact.inputFactIds.includes(row.inputFactId)).map((fact) => fact.id),
    )
  const complete = assembleProductImageUnknowns(decoded)
  expect(complete.coverage).toHaveLength(4)
  expect(validateProductKnowledgeStructure(complete)).toEqual([])
  expect(complete.unknowns).toHaveLength(2)
  expect(
    restoreProductFusionGroupsOutput(raw, [...f.inputs].reverse(), f.options).sections,
  ).toEqual(decoded.sections)
  expect({ raw, inputs: f.inputs }).toEqual(before)
})

it.each([
  'missing-proof',
  'partial',
  'no-stop',
  'old-prompt',
  'old-preprocess',
  'bad-cache',
  'bad-model-cache',
  'mixed-pixel',
])('像素证明%s不完整时完全退化v1，不加分组字段或强改输出', (mode) => {
  const f = fixture()
  if (mode === 'missing-proof') f.options.pixelResults = []
  if (mode === 'partial') f.options.pixelResults[0]!.status = 'partial'
  if (mode === 'no-stop') f.options.pixelResults[0]!.finishReason = 'length'
  if (mode === 'old-prompt') f.options.pixelResults[0]!.promptVersion = 'old'
  if (mode === 'old-preprocess') f.options.pixelResults[0]!.preprocessingVersion = 'old'
  if (mode === 'bad-cache') f.options.pixelResults[0]!.cacheKey = 'not-matching'
  if (mode === 'bad-model-cache') f.options.pixelResults[0]!.modelFingerprint = 'different-model'
  if (mode === 'mixed-pixel')
    f.inputs[0]!.evidence.push({
      kind: 'image',
      sourceId: 'other-source',
      revision: 1,
      resultId: 'other-result',
      imageSha256: 'other-sha',
      bindingId: 'other-binding',
    })
  const original = payload(f.inputs),
    encoded = encodeProductFusionGroups(original, f.inputs, f.options)
  const v1 = encodeProductFusionInputReferences(original, createProductFusionAliases(f.inputs))
  expect(encoded.hasGroups).toBe(false)
  expect(JSON.stringify(encoded.messagesPayload)).toBe(JSON.stringify(v1))
  expect(encoded.contextFingerprint).toBe(createProductFusionAliases(f.inputs).fingerprint)
  const raw = output(v1)
  expect(restoreProductFusionGroupsOutput(raw, f.inputs, f.options)).toEqual(
    restoreProductFusionOutput(raw, f.inputs),
  )
})

it.each(['text', 'kind', 'anchors', 'protected', 'conditions', 'exceptions', 'steps'])(
  'profile的%s有任何逐字/字段存在性差异就不跨scope分组',
  (field) => {
    const f = fixture(),
      first = f.inputs[0]!
    if (field === 'text') first.text += ' '
    if (field === 'kind') first.kind = 'static'
    if (field === 'anchors') first.anchors = [...first.anchors].reverse()
    if (field === 'protected') first.protected = true
    if (field === 'conditions') first.conditions = []
    if (field === 'exceptions') first.exceptions = ['另一个否定']
    if (field === 'steps') first.steps = ['先A', '后B']
    expect(encodeProductFusionGroups(payload(f.inputs), f.inputs, f.options).hasGroups).toBe(false)
  },
)

it('完整区域未知不同或缺失时不分组，重复未知也不能被集合去重掩盖', () => {
  for (const mode of ['region', 'missing', 'duplicate']) {
    const f = fixture()
    if (mode === 'region') f.inputs[1]!.text = f.inputs[1]!.text.replace('第2/2', '第1/2')
    if (mode === 'missing') f.inputs.splice(1, 1)
    if (mode === 'duplicate') f.inputs.push({ ...f.inputs[1]!, id: 'another-unknown' })
    expect(encodeProductFusionGroups(payload(f.inputs), f.inputs, f.options).hasGroups).toBe(false)
  }
})

it('人工问题涉及分组时须明确blocked，不能把某scope人工上下文借给其他scope', () => {
  const f = fixture(),
    original = {
      ...payload(f.inputs),
      humanAnswerReferences: [
        {
          answerInputFactId: 'z-common',
          relatedInputFactIds: ['a-sku'],
          originalQuestionInputFactIds: ['historical-outside-batch'],
        },
      ],
    }
  errorCode(() => encodeProductFusionGroups(original, f.inputs, f.options), 'unsafe-human-context')
  const blocked = { ...f.options, blockedInputIds: ['a-sku'] }
  const encoded = encodeProductFusionGroups(original, f.inputs, blocked)
  expect(encoded.hasGroups).toBe(false)
  expect(encoded.messagesPayload.humanAnswerReferences[0]!.originalQuestionInputFactIds).toEqual([
    'historical-outside-batch',
  ])
})

it('人工问题只留旧像素ID时仍由实际图片来源拦住分组，独立来源不全局阻断', () => {
  const f = fixture()
  const original = {
    ...payload(f.inputs),
    humanAnswerReferences: [
      {
        // 当前core已把不再属于本批的历史relatedInputFactIds投影到此只读定位字段。
        originalQuestionInputFactIds: ['old-pixel-input-id'],
        sources: [{ sourceId: 'source-a-sku', imagePath: 'images/original.png' }],
        answer: '保留旧问题与对应图片的人工限制。',
      },
    ],
  }
  errorCode(() => encodeProductFusionGroups(original, f.inputs, f.options), 'unsafe-human-context')
  const independent = structuredClone(original)
  independent.humanAnswerReferences[0]!.sources[0]!.sourceId = 'independent-source'
  const encoded = encodeProductFusionGroups(independent, f.inputs, f.options)
  expect(encoded.hasGroups).toBe(true)
  expect(encoded.messagesPayload.humanAnswerReferences).toEqual(independent.humanAnswerReferences)
})

it('旧人工ID对应图片已blocked时完全退化v1，历史问题、来源与人工全文保留', () => {
  const f = fixture(),
    original = {
      ...payload(f.inputs),
      humanAnswerReferences: [
        {
          originalQuestionInputFactIds: ['old-pixel-input-id'],
          sources: [{ sourceId: 'source-a-sku', imagePath: 'images/original.png' }],
          answer: '仅针对原图及原SKU，不可转移人工结论。',
        },
      ],
    }
  const encoded = encodeProductFusionGroups(original, f.inputs, {
    ...f.options,
    blockedInputIds: ['a-sku'],
  })
  expect(encoded.hasGroups).toBe(false)
  expect(JSON.stringify(encoded.messagesPayload)).toBe(
    JSON.stringify(
      encodeProductFusionInputReferences(original, createProductFusionAliases(f.inputs)),
    ),
  )
  expect(encoded.messagesPayload.humanAnswerReferences).toEqual(original.humanAnswerReferences)
})

it('显式错canonical SKU、漏处置、无引用used、错误兼容factIds均真拒，绝不硬补引用', () => {
  const f = fixture(),
    encoded = encodeProductFusionGroups(payload(f.inputs), f.inputs, f.options)
  const raw = output(encoded.messagesPayload)
  const wrongScope = structuredClone(raw)
  wrongScope.sections[0]!.facts[0]!.skuIds = ['sku-three']
  errorCode(
    () => restoreProductFusionGroupsOutput(wrongScope, f.inputs, f.options),
    'canonical-sku-mismatch',
  )
  errorCode(
    () => restoreProductFusionGroupsOutput({ ...raw, coverage: [] }, f.inputs, f.options),
    'missing-coverage',
  )
  errorCode(
    () =>
      restoreProductFusionGroupsOutput(
        { ...raw, sections: [{ ...raw.sections[0], facts: [] }] },
        f.inputs,
        f.options,
      ),
    'used-without-reference',
  )
  errorCode(
    () =>
      restoreProductFusionGroupsOutput(
        { ...raw, coverage: raw.coverage.map((row) => ({ ...row, factIds: ['unrelated-fact'] })) },
        f.inputs,
        f.options,
      ),
    'coverage-fact-mismatch',
  )
})

it('多SKU canonical只接受范围集合换序，展开保原序且重复/漏项/多项仍拒', () => {
  const f = fixture()
  // 没有通用scope时由稳定scope排序选canonical；范围内部原序仍属于原输入。
  for (const input of f.inputs)
    input.skuIds = input.skuIds.length ? ['sku-z', 'sku-y'] : ['sku-b', 'sku-a']
  const encoded = encodeProductFusionGroups(payload(f.inputs), f.inputs, f.options)
  expect(encoded.hasGroups).toBe(true)
  const raw = output(encoded.messagesPayload)
  expect(raw.sections[0]!.facts[0]!.skuIds).toEqual(['sku-b', 'sku-a'])
  raw.sections[0]!.facts[0]!.skuIds = ['sku-a', 'sku-b']
  const restored = restoreProductFusionGroupsOutput(raw, f.inputs, f.options)
  expect(restored.sections[0]!.facts.map((fact) => fact.skuIds)).toEqual([
    ['sku-b', 'sku-a'],
    ['sku-z', 'sku-y'],
  ])
  for (const skuIds of [['sku-a', 'sku-b', 'sku-b'], ['sku-a'], ['sku-a', 'sku-b', 'sku-c']]) {
    const wrong = structuredClone(raw)
    wrong.sections[0]!.facts[0]!.skuIds = skuIds
    errorCode(
      () => restoreProductFusionGroupsOutput(wrong, f.inputs, f.options),
      'canonical-sku-mismatch',
    )
  }
})

it('原scope集合不同的引用不能被合成一个事实，普通static引用也不能随图组扩到SKU', () => {
  const f = fixture(),
    ordinary: ProductInputFact = {
      ...image('static-input', []),
      kind: 'static',
      text: '另一条真实说明',
    }
  const inputs = [...f.inputs, ordinary],
    encoded = encodeProductFusionGroups(payload(inputs), inputs, f.options),
    raw = output(encoded.messagesPayload)
  const first = raw.sections[0]!.facts[0]!,
    second = raw.sections[0]!.facts[1]!
  first.inputFactIds.push(...second.inputFactIds)
  raw.sections[0]!.facts = [first]
  errorCode(() => restoreProductFusionGroupsOutput(raw, inputs, f.options), 'mixed-scope-sets')
})

it('冲突引用全部映射到展开facts，保留原冲突范围/理由而不制造通过结论', () => {
  const f = fixture(),
    encoded = encodeProductFusionGroups(payload(f.inputs), f.inputs, f.options),
    raw = output(encoded.messagesPayload)
  const conflict = {
    id: 'c',
    scope: 'facts' as const,
    factIds: [raw.sections[0]!.facts[0]!.id],
    sectionIds: [],
    skuIds: ['sku-three'],
    reason: '模型报告的冲突，尚待核对',
  }
  const decoded = restoreProductFusionGroupsOutput(
    { ...raw, conflicts: [conflict] },
    f.inputs,
    f.options,
  )
  expect(decoded.conflicts[0]).toEqual({
    ...conflict,
    factIds: decoded.sections[0]!.facts.map((fact) => fact.id),
  })
})

it('分组只展开范围；模型漏掉单位/否定时不由程序补正文，原严格校验仍会拒绝', () => {
  const f = fixture(),
    encoded = encodeProductFusionGroups(payload(f.inputs), f.inputs, f.options),
    raw = output(encoded.messagesPayload)
  raw.sections[0]!.facts[0]!.text = '模型返回的遗漏文字。'
  const decoded = restoreProductFusionGroupsOutput(raw, f.inputs, f.options)
  expect(decoded.sections[0]!.facts.every((fact) => fact.text === '模型返回的遗漏文字。')).toBe(
    true,
  )
  expect(validateProductKnowledgeStructure(assembleProductImageUnknowns(decoded))).toContain(
    '关键原文遗漏：45mm',
  )
})
