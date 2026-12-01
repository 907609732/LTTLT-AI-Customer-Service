// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { productKnowledgeHash, productSourceValue } from '../electron/knowledge/product-pack'
import {
  buildProductAutoFillContext,
  productAutoFillOutputSchema,
  validateProductAutoFillSuggestions,
  PRODUCT_AUTO_FILL_PROMPT,
  PRODUCT_AUTO_FILL_LEGACY_PROMPT,
  ProductAutoFillReferenceError,
} from '../electron/knowledge/product-auto-fill'
import {
  productHumanQuestionSchema,
  type ProductHumanQuestion,
} from '../src/shared/contracts/product-human-review'
import type { ProductInputFact } from '../src/shared/contracts/product-knowledge'
import type { KnowledgeSource } from '../src/shared/contracts/knowledge'

const cleanup: (() => void)[] = []
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose()),
)

/** 像素记录只是本机合成夹具，不作真实图片语义质量结论，也不请求任何模型。 */
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'product-auto-fill-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repository = createKnowledgeRepository({ directory, workspaceId: 'test' })
  cleanup.push(() => repository.dispose())
  const canonical = repository.saveCanonical({ title: '隔离商品' })
  const root = repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'shop',
    productId: 'p',
    title: '隔离商品',
  })
  const red = repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'shop',
    productId: 'p',
    skuId: 'red',
  })
  const blue = repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'shop',
    productId: 'p',
    skuId: 'blue',
  })
  const raw = {
    productId: 'p',
    title: '营销标题：多用途门卡',
    merchantCode: 'product-code',
    description: '仅支持M1型号。\n图片资源：共32张（轮播/详情/SKU）\n安装时保持室内干燥。',
    attributes: [
      { name: '开锁方式', value: '指纹锁/密码锁' },
      { name: '库存', value: '900' },
    ],
    images: ['https://private.invalid/image?token=private-token'],
    price: 19,
    stock: 900,
    capturedAt: 123,
    skus: [
      {
        skuId: 'red',
        specs: [{ name: '颜色', value: '红色' }],
        merchantCode: 'red-code',
        barcode: 'red-barcode',
        price: 19,
        stock: 10,
        imageUrl: 'https://private.invalid/red',
      },
      {
        skuId: 'blue',
        specs: [{ name: '颜色', value: '蓝色' }],
        merchantCode: 'blue-code',
        barcode: 'blue-barcode',
        price: 29,
        stock: 20,
      },
    ],
  }
  const source = repository.saveSource({
    storeId: 'shop',
    bindingId: root.id,
    kind: 'platform',
    label: '平台静态资料',
    text: JSON.stringify(raw),
  })
  const sourceFact = (
    id: string,
    text: string,
    path: (string | number)[],
    skuIds: string[] = [],
  ): ProductInputFact => ({
    id,
    text,
    kind: skuIds.length ? 'sku' : 'static',
    skuIds,
    anchors: [],
    protected: false,
    evidence: [
      {
        kind: 'source',
        sourceId: source.id,
        revision: source.revision,
        path,
        fingerprint: productKnowledgeHash(productSourceValue(source, path)),
      },
    ],
  })
  const facts: ProductInputFact[] = [
    sourceFact('title', raw.title, ['title']),
    {
      ...sourceFact('description', raw.description, ['description']),
      anchors: ['M1', '32张'],
      conditions: ['仅支持M1型号'],
    },
    sourceFact('attribute', '平台分类/属性记录：开锁方式=指纹锁/密码锁', ['attributes', 0]),
    sourceFact('red-spec', '颜色=红色', ['skus', 0, 'specs'], ['red']),
    sourceFact('blue-spec', '颜色=蓝色', ['skus', 1, 'specs'], ['blue']),
  ]
  const bytes = readFileSync('tests/fixtures/knowledge-ingestion/image.png')
  const asset = repository.addAsset(bytes, { name: 'image.png', mimeType: 'image/png' })
  const pixel = repository.productPacks.imageResults.put({
    schemaVersion: 1,
    id: 'pure-pixel-result',
    cacheKey: 'pure-pixel-key',
    contentHash: asset.sha256,
    assetId: asset.id,
    promptVersion: 'fixture',
    preprocessingVersion: 'fixture',
    modelFingerprint: 'mock-model',
    contextFingerprint: '',
    status: 'complete',
    rawResponse: '[]',
    result: {
      facts: [{ text: '图片可见使用示意图', kind: 'visible', anchors: [] }],
      unknowns: ['型号末位“X”无法辨认。'],
    },
    createdAt: 1,
    finishReason: 'stop',
  })
  const image = (bindingId: string, suffix: string, imageAsset = asset) =>
    repository.saveSource({
      storeId: 'shop',
      bindingId,
      kind: 'platform',
      label: `平台商品图片学习资料：${suffix}`,
      text: JSON.stringify({
        productId: 'p',
        image: {
          group: 'detail',
          position: 1,
          image_path: `images/${suffix.replaceAll(':', '_')}.png`,
          download_status: 'saved',
          assetId: imageAsset.id,
          sha256: imageAsset.sha256,
        },
      }),
      assetIds: [imageAsset.id],
    })
  const rootImage = image(root.id, 'detail:1:')
  const redImage = image(red.id, 'sku:1:red')
  const blueImage = image(blue.id, 'sku:1:blue')
  const imageFact = (
    id: string,
    material: KnowledgeSource,
    skuIds: string[],
    text = '图片可见使用示意图',
  ): ProductInputFact => ({
    id,
    text,
    kind: 'image',
    skuIds,
    protected: false,
    anchors: [],
    evidence: [
      {
        kind: 'image',
        sourceId: material.id,
        revision: material.revision,
        resultId: pixel.id,
        imageSha256: asset.sha256,
        bindingId: material.bindingId!,
      },
    ],
  })
  facts.push(
    imageFact('image-common', rootImage, []),
    imageFact('image-red', redImage, ['red']),
    imageFact('image-blue', blueImage, ['blue']),
    imageFact('image-unknown', rootImage, [], '图片待核实限制：型号末位“X”无法辨认。'),
  )
  const otherAsset = repository.addAsset(Buffer.concat([bytes, Buffer.from('unrelated-image')]), {
    name: 'other.png',
    mimeType: 'image/png',
  })
  image(root.id, 'detail:2:', otherAsset)
  repository.saveSource({
    storeId: 'shop',
    bindingId: root.id,
    kind: 'platform',
    label: '平台商品图片学习资料：detail:3:',
    text: '{"image":{"download_status":"failed"}}',
  })
  const foreign = repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'other-shop',
    productId: 'p',
    title: 'OTHER-SHOP-SECRET',
  })
  const foreignSource = repository.saveSource({
    storeId: 'other-shop',
    bindingId: foreign.id,
    kind: 'platform',
    label: '平台静态资料',
    text: '{"title":"OTHER-SHOP-SECRET","description":"私有说明"}',
  })
  const question = (
    id = 'q-common',
    skuIds: string[] = [],
    refs = [rootImage],
    inputFactIds = ['image-unknown'],
  ): ProductHumanQuestion =>
    productHumanQuestionSchema.parse({
      id,
      kind: 'unknown',
      text: '请核实对应商品的适配条件。',
      details: ['请保留仅支持M1型号的范围，并核对例外条件。'],
      batchIndexes: [0],
      inputFactIds,
      skuIds,
      sourceRefs: refs.map((item) => ({ sourceId: item.id, label: item.label })),
    })
  const build = (questions = [question()], protocolVersion?: 1 | 2) =>
    buildProductAutoFillContext(repository, {
      storeId: 'shop',
      bindingId: root.id,
      questions,
      actualInputs: facts,
      protocolVersion,
    })
  // 仓储更新只接收公开输入字段，不能把查询返回的 hash/updatedAt 等持久属性反向提交。
  const replaceSource = (previous: KnowledgeSource, text: string) =>
    repository.saveSource({
      id: previous.id,
      expectedRevision: previous.revision,
      kind: previous.kind,
      storeId: previous.storeId,
      bindingId: previous.bindingId,
      label: previous.label,
      locator: previous.locator,
      assetIds: previous.assetIds,
      text,
    })
  return {
    repository,
    root,
    red,
    blue,
    source,
    rootImage,
    redImage,
    blueImage,
    foreignSource,
    facts,
    raw,
    pixel,
    question,
    build,
    replaceSource,
  }
}

it('原始静态JSON和完整问题详情进入实际user消息，孤立图片汇总被删除且邻行和原库保留', () => {
  const f = fixture()
  const context = f.build()
  expect(context.messages[0]).toEqual({ role: 'system', content: PRODUCT_AUTO_FILL_PROMPT })
  const body = JSON.parse(String(context.messages[1]!.content)) as {
    productStaticRaw: { data: { description: string; skus: unknown[] } }
    questions: { id: string; details: string[] }[]
    inputFacts: { id: string; text: string; anchors: string[] }[]
    schemaExample: unknown
  }
  expect(body.productStaticRaw.data.description).toBe('仅支持M1型号。\n安装时保持室内干燥。')
  expect(
    body.inputFacts.find((input) => context.inputAliases[input.id] === 'description'),
  ).toMatchObject({
    text: body.productStaticRaw.data.description,
    anchors: ['M1'],
  })
  expect(body.questions[0]!.details).toEqual(f.question().details)
  expect(context.questionAliases[body.questions[0]!.id]).toBe(f.question().id)
  expect(JSON.stringify(body)).not.toContain('private.invalid')
  expect(JSON.stringify(body)).not.toMatch(/"(?:price|stock|capturedAt|imageUrl)"/u)
  expect(JSON.stringify(body.productStaticRaw.data)).not.toContain('"images"')
  expect(JSON.stringify(body)).not.toContain('OTHER-SHOP-SECRET')
  expect(f.repository.getSource(f.source.id)!.text).toContain('图片资源：共32张')
  expect(f.repository.listJobs({ storeId: 'shop' }).total).toBe(0)
  expect(f.repository.productPacks.read(f.root.id).draft).toBeNull()
  expect(f.repository.productPacks.imageResults.get(f.pixel.cacheKey)).toEqual(f.pixel)
  expect(productAutoFillOutputSchema.parse(body.schemaExample).suggestions[0]!.questionId).toBe(
    'Q1',
  )
})

it('同图的通用及多SKU真实关系明确列出，不挑第一个SKU，也不倾倒无关图片分析', () => {
  const f = fixture()
  const context = f.build()
  const body = JSON.parse(String(context.messages[1]!.content)) as {
    images: {
      skuInstruction: string
      skuIds: string[]
      includesCommon: boolean
      sourceIds: string[]
    }[]
    inputFacts: { id: string }[]
  }
  expect(body.images).toHaveLength(1)
  expect(body.images[0]).toMatchObject({
    skuIds: ['blue', 'red'],
    includesCommon: true,
    sourceIds: [f.rootImage.id],
  })
  expect(body.images[0]!.skuInstruction).toContain('你当前图片分析的SKU是：商品通用')
  expect(body.images[0]!.skuInstruction).toContain('red（颜色=红色）')
  expect(body.images[0]!.skuInstruction).toContain('blue（颜色=蓝色）')
  expect(body.images[0]!.skuInstruction).toContain('不能唯一指定单一SKU')
  expect(body.inputFacts.map((input) => context.inputAliases[input.id])).not.toContain('image-red')
  expect(body.inputFacts.map((input) => context.inputAliases[input.id])).not.toContain('image-blue')
})

it('仅价格库存时间或URL变化不改变静态实际messages和指纹，真正静态变化会失效', () => {
  const f = fixture()
  const before = f.build()
  f.raw.price = 99
  f.raw.stock = 800
  f.raw.capturedAt = 999
  f.raw.images = ['https://changed.invalid/image?sig=new']
  f.raw.skus[0]!.price = 88
  f.raw.skus[0]!.stock = 700
  f.raw.skus[0]!.imageUrl = 'https://changed.invalid/sku'
  const changed = f.replaceSource(f.source, JSON.stringify(f.raw))
  const after = f.build()
  expect(after.messages).toEqual(before.messages)
  expect(after.fingerprint).toBe(before.fingerprint)
  f.replaceSource(changed, JSON.stringify({ ...f.raw, merchantCode: 'new-static-code' }))
  expect(f.build().fingerprint).not.toBe(before.fingerprint)
})

it('服务配送及采集覆盖进入静态JSON，优先当前本店服务来源且时间戳不触发新建议', () => {
  const f = fixture()
  f.replaceSource(
    f.source,
    JSON.stringify({
      ...f.raw,
      serviceCommitments: [{ name: '发货', value: '旧规则' }],
      collectionCoverage: { description: { status: 'captured', source: '静态正文', reason: '' } },
    }),
  )
  const values = {
    productId: 'p',
    capturedAt: Date.now(),
    serviceCommitments: [{ name: '发货', value: '48小时内发货，特殊情况另行确认' }],
    shipping: {
      templateName: '本店运费模板',
      freeRegions: ['地区甲'],
      paidRules: [{ regions: ['地区乙'], ruleText: '按本店规则核实运费' }],
      excludedRegions: ['地区丙'],
    },
    collectionCoverage: {
      services: { status: 'captured', source: '本店页面', reason: '' },
      shipping: { status: 'captured', source: '本店页面', reason: '' },
    },
  }
  const source = f.repository.saveSource({
    storeId: 'shop',
    bindingId: f.root.id,
    kind: 'platform',
    label: '平台服务与配送资料',
    text: JSON.stringify(values),
  })
  f.facts.push({
    id: 'service',
    text: '本店采集规则：48小时内发货，特殊情况另行确认；不是当前订单保证。',
    kind: 'service',
    skuIds: [],
    protected: false,
    anchors: ['48小时', '特殊情况另行确认'],
    evidence: [
      {
        kind: 'source',
        sourceId: source.id,
        revision: source.revision,
        path: ['serviceCommitments', 0],
        fingerprint: productKnowledgeHash(productSourceValue(source, ['serviceCommitments', 0])),
      },
    ],
  })
  const before = f.build()
  const body = JSON.parse(String(before.messages[1]!.content)) as {
    productStaticRaw: { serviceSourceId: string; data: Record<string, unknown> }
    inputFacts: { id: string; text: string }[]
  }
  expect(body.productStaticRaw.serviceSourceId).toBe(source.id)
  expect(body.productStaticRaw.data.serviceCommitments).toEqual(values.serviceCommitments)
  expect(body.productStaticRaw.data.shipping).toEqual(values.shipping)
  expect(body.productStaticRaw.data.collectionCoverage).toEqual({
    description: { status: 'captured', source: '静态正文', reason: '' },
    ...values.collectionCoverage,
  })
  expect(
    body.inputFacts.find((input) => before.inputAliases[input.id] === 'service')!.text,
  ).toContain('不是当前订单保证')
  f.replaceSource(source, JSON.stringify({ ...values, capturedAt: Date.now() + 1 }))
  expect(f.build().fingerprint).toBe(before.fingerprint)
})

it('建议引用真实普通资料并保留限制，返回后不创建manual来源或正式包', () => {
  const f = fixture()
  const context = f.build()
  const text = context.inputs.find((input) => input.id === 'description')!.text
  const raw = {
    suggestions: [
      { questionId: 'q-common', decision: 'answer', text, inputFactIds: ['description'] },
    ],
  }
  const count = f.repository.listSources({ storeId: 'shop', bindingId: f.root.id }).length
  expect(validateProductAutoFillSuggestions(raw, context)).toEqual(raw.suggestions)
  expect(f.repository.listSources({ storeId: 'shop', bindingId: f.root.id })).toHaveLength(count)
  expect(f.repository.productPacks.read(f.root.id).published).toBeNull()
  expect(() =>
    validateProductAutoFillSuggestions(
      { suggestions: [{ ...raw.suggestions[0], text: '支持M1型号' }] },
      context,
    ),
  ).toThrow('关键原文')
})

it('unknown不能成为肯定依据，标题分类不能单独升级能力，真实未知建议允许保留', () => {
  const f = fixture()
  const context = f.build()
  const suggestion = {
    questionId: 'q-common',
    decision: 'answer',
    text: '支持所有门锁',
    inputFactIds: ['image-unknown'],
  }
  expect(() => validateProductAutoFillSuggestions({ suggestions: [suggestion] }, context)).toThrow(
    '未知限制',
  )
  for (const id of ['title', 'attribute'])
    expect(() =>
      validateProductAutoFillSuggestions(
        { suggestions: [{ ...suggestion, inputFactIds: [id] }] },
        context,
      ),
    ).toThrow('标题或平台分类')
  expect(
    validateProductAutoFillSuggestions(
      {
        suggestions: [
          {
            ...suggestion,
            decision: 'keep-unknown',
            text: '当前无法确认，请人工核实。',
            inputFactIds: [],
          },
        ],
      },
      context,
    ),
  ).toHaveLength(1)
})

it('通用问题不能借单SKU，多SKU回答必须覆盖每个SKU的真实依据', () => {
  const f = fixture()
  expect(() =>
    validateProductAutoFillSuggestions(
      {
        suggestions: [
          {
            questionId: 'q-common',
            decision: 'answer',
            text: '颜色=红色',
            inputFactIds: ['red-spec'],
          },
        ],
      },
      f.build(),
    ),
  ).toThrow('不适用')
  const question = f.question(
    'q-multi',
    ['red', 'blue'],
    [f.redImage, f.blueImage],
    ['red-spec', 'blue-spec'],
  )
  const context = f.build([question])
  expect(() =>
    validateProductAutoFillSuggestions(
      {
        suggestions: [
          {
            questionId: question.id,
            decision: 'answer',
            text: '颜色=红色',
            inputFactIds: ['red-spec'],
          },
        ],
      },
      context,
    ),
  ).toThrow('全部SKU')
  expect(
    validateProductAutoFillSuggestions(
      {
        suggestions: [
          {
            questionId: question.id,
            decision: 'answer',
            text: '颜色=红色；颜色=蓝色',
            inputFactIds: ['red-spec', 'blue-spec'],
          },
        ],
      },
      context,
    ),
  ).toHaveLength(1)
})

it('未知问题/依据、重复或遗漏答案均拒绝，不让模型改问题和店铺范围', () => {
  const f = fixture()
  const context = f.build()
  const answer = {
    questionId: 'q-common',
    decision: 'keep-unknown',
    text: '无法确认',
    inputFactIds: [],
  }
  expect(() =>
    validateProductAutoFillSuggestions(
      { suggestions: [{ ...answer, questionId: 'forged' }] },
      context,
    ),
  ).toThrow('不存在的问题')
  expect(() =>
    validateProductAutoFillSuggestions(
      { suggestions: [{ ...answer, inputFactIds: ['forged-input'] }] },
      context,
    ),
  ).toThrow('未知或不适用')
  expect(() =>
    validateProductAutoFillSuggestions({ suggestions: [answer, answer] }, context),
  ).toThrow('重复或遗漏')
  expect(() => validateProductAutoFillSuggestions({ suggestions: [] }, context)).toThrow()
  const foreign: ProductInputFact = {
    id: 'foreign',
    text: '私有说明',
    kind: 'static',
    skuIds: [],
    protected: false,
    anchors: [],
    evidence: [
      {
        kind: 'source',
        sourceId: f.foreignSource.id,
        revision: f.foreignSource.revision,
        path: ['description'],
        fingerprint: productKnowledgeHash('私有说明'),
      },
    ],
  }
  expect(() =>
    buildProductAutoFillContext(f.repository, {
      storeId: 'shop',
      bindingId: f.root.id,
      questions: [f.question()],
      actualInputs: [...f.facts, foreign],
    }),
  ).toThrow('不属于当前商品')
})

it('v1保留旧消息结构和旧指纹，v2精确短别名覆盖全部问题并分别标记普通和限制依据', () => {
  const f = fixture()
  const questions = [f.question(), f.question('q-second')]
  const legacy = f.build(questions, 1)
  expect(legacy.messages[0]!.content).toBe(PRODUCT_AUTO_FILL_LEGACY_PROMPT)
  expect(legacy.questionAliases).toEqual({})
  expect(legacy.inputAliases).toEqual({})
  expect(legacy.fingerprint).toBe(
    productKnowledgeHash({
      version: 'product-auto-fill-v1',
      storeId: 'shop',
      bindingId: f.root.id,
      messages: legacy.messages,
    }),
  )
  const legacyBody = JSON.parse(String(legacy.messages[1]!.content)) as {
    questions: { id: string }[]
    inputFacts: { id: string }[]
    schemaExample: { suggestions: { questionId: string }[] }
  }
  expect(legacyBody.questions.map((question) => question.id)).toEqual(['q-common', 'q-second'])
  expect(legacyBody.inputFacts.map((fact) => fact.id)).toContain('description')
  expect(legacyBody.schemaExample.suggestions).toHaveLength(1)
  const context = f.build(questions)
  const body = JSON.parse(String(context.messages[1]!.content)) as {
    questions: {
      id: string
      allowedInputFactIds: string[]
      allowedAnswerInputFactIds: string[]
      allowedConstraintInputFactIds: string[]
    }[]
    inputFacts: { id: string }[]
    schemaExample: { suggestions: { questionId: string; inputFactIds: string[] }[] }
  }
  expect(context.protocolVersion).toBe(2)
  expect(body.questions.map((question) => question.id)).toEqual(['Q1', 'Q2'])
  expect(body.inputFacts.every((fact) => /^F\d+$/u.test(fact.id))).toBe(true)
  const unknown = Object.keys(context.inputAliases).find(
    (alias) => context.inputAliases[alias] === 'image-unknown',
  )!
  expect(body.questions[0]!.allowedInputFactIds).toContain(unknown)
  expect(body.questions[0]!.allowedConstraintInputFactIds).toContain(unknown)
  expect(body.questions[0]!.allowedAnswerInputFactIds).not.toContain(unknown)
  expect(body.schemaExample.suggestions).toEqual([
    expect.objectContaining({ questionId: 'Q1', inputFactIds: [] }),
    expect.objectContaining({ questionId: 'Q2', inputFactIds: [] }),
  ])
  expect(context.fingerprint).not.toBe(legacy.fingerprint)
  expect(
    validateProductAutoFillSuggestions(body.schemaExample, context).map((item) => item.questionId),
  ).toEqual(['q-common', 'q-second'])
})

it('混合观察只能以普通事实为依据并完整逐字保留限制，别名精确还原且错误返回可复制原句', () => {
  const f = fixture()
  const context = f.build()
  const alias = (id: string) =>
    Object.keys(context.inputAliases).find((key) => context.inputAliases[key] === id)!
  const suggestion = {
    questionId: 'Q1',
    decision: 'answer',
    text: '图片可见使用示意图；型号末位“X”无法辨认。',
    inputFactIds: [alias('image-common'), alias('image-unknown')],
  }
  expect(validateProductAutoFillSuggestions({ suggestions: [suggestion] }, context)).toEqual([
    { ...suggestion, questionId: 'q-common', inputFactIds: ['image-common', 'image-unknown'] },
  ])
  expect(() =>
    validateProductAutoFillSuggestions(
      { suggestions: [{ ...suggestion, text: '图片可见使用示意图；型号末位‘X’无法辨认。' }] },
      context,
    ),
  ).toThrow('型号末位“X”无法辨认。')
  expect(() =>
    validateProductAutoFillSuggestions(
      { suggestions: [{ ...suggestion, inputFactIds: [alias('image-unknown')] }] },
      context,
    ),
  ).toThrow(ProductAutoFillReferenceError)
  expect(() =>
    validateProductAutoFillSuggestions(
      { suggestions: [{ ...suggestion, inputFactIds: [alias('image-common').toLowerCase()] }] },
      context,
    ),
  ).toThrow(ProductAutoFillReferenceError)
  expect(() =>
    validateProductAutoFillSuggestions(
      { suggestions: [{ ...suggestion, inputFactIds: [alias('image-common'), 'image-common'] }] },
      context,
    ),
  ).toThrow('重复原料')
})
