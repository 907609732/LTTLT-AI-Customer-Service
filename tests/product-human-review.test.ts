// @vitest-environment node
import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
  storedKnowledgePackageIds,
} from './helpers/knowledge-harness'
import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync, rmSync } from 'node:fs'

import { join } from 'node:path'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import {
  createProductHumanQuestion,
  createProductHumanReviewService,
  humanReviewSourceFingerprint,
  productHumanAnswerInput,
  PRODUCT_HUMAN_ANSWER_LABEL,
} from '../electron/knowledge/product-human-review'
import { productKnowledgeHash, productSourceValue } from '../electron/knowledge/product-pack'
import { productHumanReviewStateSchema } from '../src/shared/contracts/product-human-review'
import type { ProductInputFact } from '../src/shared/contracts/product-knowledge'
import type { KnowledgeSource } from '../src/shared/contracts/knowledge'
import { inspectKnowledgeBackup, restoreKnowledgeBackup } from '../electron/knowledge/backup'

const cleanups: (() => void)[] = []
afterEach(() => {
  disposeKnowledgeResources(cleanups)
})

/** 全部数据均为临时三库；无模型端口，人工保存不能触发旧问答审核或正式包发布。 */
function setup() {
  const directory = createKnowledgeTestDirectory('product-human-review-')
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  let repo = createKnowledgeRepository({ directory, workspaceId: 'human-test', now: () => 1000 })
  cleanups.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '测试门卡' })
  const root = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 'shop',
    productId: 'product',
    title: '测试门卡',
  })
  const sku = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 'shop',
    productId: 'product',
    skuId: 'sku1',
  })
  const source = repo.saveSource({
    kind: 'platform',
    storeId: 'shop',
    bindingId: root.id,
    label: '平台静态资料',
    text: JSON.stringify({
      title: '测试门卡',
      description: '仅支持NFC门锁',
      skus: [{ skuId: 'sku1' }],
    }),
  })
  const fact: ProductInputFact = {
    id: 'original',
    text: '仅支持NFC门锁',
    kind: 'static',
    skuIds: [],
    protected: false,
    anchors: [],
    evidence: [
      {
        kind: 'source',
        sourceId: source.id,
        revision: source.revision,
        path: ['description'],
        fingerprint: productKnowledgeHash('仅支持NFC门锁'),
      },
    ],
  }
  const question = createProductHumanQuestion(repo, {
    kind: 'semantic',
    text: '请确认本商品适用条件',
    details: ['图上限制必须保留'],
    batchIndexes: [0],
    inputs: [fact],
  })
  const skuQuestion = createProductHumanQuestion(repo, {
    kind: 'unknown',
    text: '该规格数量尚不明确',
    details: [],
    batchIndexes: [1],
    inputs: [{ ...fact, id: 'sku-original', skuIds: ['sku1'] }],
  })
  const created = repo.createJob({
    kind: 'learn',
    storeId: 'shop',
    payload: {
      productLearning: true,
      bindingId: root.id,
      inputFingerprint: 'frozen-source',
      bindingFingerprint: 'frozen-bindings',
      inputs: [fact],
    },
  })
  const humanReview = productHumanReviewStateSchema.parse({
    schemaVersion: 1,
    revision: 0,
    sourceFingerprint: humanReviewSourceFingerprint(created),
    phase: 'awaiting-answers',
    questions: [question, skuQuestion],
    answers: [],
  })
  repo.updateJob(created.id, {
    expectedRevision: created.revision,
    status: 'paused',
    checkpoint: {
      humanReview,
      batchIndex: 2,
      batchInputIds: [[fact.id], ['sku-original']],
      batches: [{ marker: 'passed' }],
      submittedCalls: 19,
      state: 'ready',
      auditMarker: 'preserve',
    },
  })
  const changed = vi.fn()
  const validate = vi.fn(() => {
    if (!repo.productPacks.inputCurrent(fact, root.id)) throw Error('原始输入已变化')
  })
  const service = () =>
    createProductHumanReviewService({
      repository: repo,
      jobFor: (storeId, id) => {
        const job = repo.getJob(id)
        if (!job || job.storeId !== storeId) throw Error('任务不属于当前店铺')
        return job
      },
      validate,
      changed,
    })
  const job = () => repo.getJob(created.id)!
  const patch = (changes: Record<string, unknown>) =>
    repo.updateJob(created.id, {
      expectedRevision: job().revision,
      checkpoint: { ...job().checkpoint, ...changes },
    })
  const review = () => productHumanReviewStateSchema.parse(job().checkpoint.humanReview)
  const save = (
    answers = [
      {
        questionId: question.id,
        decision: 'answer' as const,
        text: '仅支持具备NFC功能的指定门锁。',
      },
    ],
  ) =>
    service().save({
      action: 'product-review-save',
      storeId: 'shop',
      jobId: created.id,
      expectedReviewRevision: review().revision,
      sourceFingerprint: review().sourceFingerprint,
      answers,
    })
  const sourceUpdate = (
    value: KnowledgeSource,
    update: Partial<
      Pick<KnowledgeSource, 'text' | 'removed' | 'bindingId' | 'storeId' | 'locator'>
    >,
  ) =>
    repo.saveSource({
      id: value.id,
      expectedRevision: value.revision,
      kind: value.kind,
      storeId: value.storeId,
      bindingId: value.bindingId,
      label: value.label,
      text: value.text,
      removed: value.removed,
      locator: value.locator,
      assetIds: value.assetIds,
      ...update,
    })
  return {
    directory,
    get repo() {
      return repo
    },
    root,
    sku,
    source,
    fact,
    question,
    skuQuestion,
    job,
    patch,
    review,
    save,
    service,
    validate,
    changed,
    sourceUpdate,
    reopen: () => {
      repo.dispose()
      repo = createKnowledgeRepository({
        directory,
        workspaceId: 'human-reopened',
        now: () => 1000,
      })
    },
  }
}

it('旧任务或未收集完整的状态不会被自报phase当成完整，已处理和通过分列', () => {
  const f = setup()
  expect(f.service().read('shop', f.job().id)).toMatchObject({
    collectionComplete: true,
    processedBatches: 2,
    passedBatches: 1,
    totalBatches: 2,
  })
  f.patch({ batchIndex: 1 })
  expect(f.service().read('shop', f.job().id).collectionComplete).toBe(false)
  f.patch({ batchIndex: 2, humanReview: { ...f.review(), phase: 'collecting' } })
  expect(f.service().read('shop', f.job().id).collectionComplete).toBe(false)
  f.patch({ humanReview: undefined })
  expect(f.service().read('shop', f.job().id)).toMatchObject({
    phase: 'collecting',
    collectionComplete: false,
    questions: [],
  })
})

/** 图片预览基于真实资产与冻结image证据；不让显示用assetId进入持久问题或答案指纹。 */
function setupImageQuestion() {
  const f = setup()
  const asset = f.repo.addAsset(readFileSync('tests/fixtures/knowledge-ingestion/image.png'), {
    name: 'image.png',
    mimeType: 'image/png',
  })
  const source = f.repo.saveSource({
    kind: 'platform',
    storeId: 'shop',
    bindingId: f.sku.id,
    label: 'SKU图片',
    assetIds: [asset.id],
    text: JSON.stringify({
      image: {
        image_path: 'images/sku_1.png',
        assetId: asset.id,
        sha256: asset.sha256,
      },
    }),
  })
  const fact: ProductInputFact = {
    id: 'image-input',
    kind: 'image',
    text: '图片型号文字不清晰',
    skuIds: ['sku1'],
    anchors: [],
    protected: false,
    evidence: [
      {
        kind: 'image',
        sourceId: source.id,
        revision: source.revision,
        bindingId: f.sku.id,
        imageSha256: asset.sha256,
        resultId: 'pixel-result',
      },
    ],
  }
  const question = createProductHumanQuestion(f.repo, {
    kind: 'unknown',
    text: '请补充型号和适用条件',
    details: [],
    batchIndexes: [0],
    inputs: [fact],
  })
  const job = f.repo.createJob({
    kind: 'learn',
    storeId: 'shop',
    payload: {
      productLearning: true,
      bindingId: f.root.id,
      inputs: [fact],
    },
  })
  f.repo.updateJob(job.id, {
    expectedRevision: job.revision,
    status: 'paused',
    checkpoint: {
      batchIndex: 1,
      batchInputIds: [[fact.id]],
      state: 'ready',
      humanReview: {
        schemaVersion: 1,
        revision: 0,
        sourceFingerprint: humanReviewSourceFingerprint(job),
        phase: 'awaiting-answers',
        questions: [question],
        answers: [],
      },
    },
  })
  return { ...f, asset, source, question, imageJob: () => f.repo.getJob(job.id)! }
}

it('旧问题按需投影当前真实图片且逐项回答保留原图来源/SKU，不修改历史问题', () => {
  const f = setupImageQuestion(),
    before = f.imageJob()
  const view = f.service().read('shop', before.id)
  expect(view.questions[0]!.sourceRefs[0]).toMatchObject({
    sourceId: f.source.id,
    imagePath: 'images/sku_1.png',
    imageAssetId: f.asset.id,
  })
  expect(f.imageJob()).toEqual(before)
  const saved = f.service().save({
    action: 'product-review-save',
    storeId: 'shop',
    jobId: before.id,
    expectedReviewRevision: view.reviewRevision,
    sourceFingerprint: view.sourceFingerprint,
    answers: [
      {
        questionId: f.question.id,
        decision: 'answer',
        text: '该图为M1，仅适用于具备NFC功能的门锁',
      },
    ],
  })
  const input = f.service().completionInputs(f.imageJob())[0]!
  expect(input).toMatchObject({
    text: '该图为M1，仅适用于具备NFC功能的门锁',
    skuIds: ['sku1'],
    protected: true,
  })
  const stored = f.repo.getSource(saved.questions[0]!.answer!.sourceId)!
  const answer = JSON.parse(stored.text).answer
  expect(answer.questionId).toBe(f.question.id)
  expect(answer.sourceRefs).toEqual(f.question.sourceRefs)
  expect(answer.sourceRefs[0]).not.toHaveProperty('imageAssetId')
  expect(f.service().answerReferences([input])).toEqual([
    {
      answerInputFactId: input.id,
      questionId: f.question.id,
      question: f.question.text,
      decision: 'answer',
      skuIds: ['sku1'],
      relatedInputFactIds: f.question.inputFactIds,
      sources: [{ sourceId: f.source.id, label: 'SKU图片', imagePath: 'images/sku_1.png' }],
    },
  ])
})

it.each(['pixels', 'removed', 'foreign'] as const)(
  '来源%s已变时不把当前图片冒充原问题配图',
  (change) => {
    const f = setupImageQuestion()
    if (change === 'foreign') {
      const foreign = f.repo.bindProduct({
        canonicalId: f.root.canonicalId,
        storeId: 'other',
        productId: 'other',
      })
      const source = f.repo.saveSource({
        kind: 'platform',
        storeId: 'other',
        bindingId: foreign.id,
        label: '外店图片',
        text: f.source.text,
        assetIds: [f.asset.id],
      })
      const job = f.imageJob()
      const state = productHumanReviewStateSchema.parse(job.checkpoint.humanReview)
      state.questions[0]!.sourceRefs[0]!.sourceId = source.id
      f.repo.updateJob(job.id, {
        expectedRevision: job.revision,
        checkpoint: { ...job.checkpoint, humanReview: state },
      })
    } else if (change === 'removed') f.sourceUpdate(f.source, { removed: true })
    else
      f.sourceUpdate(f.source, {
        text: JSON.stringify({
          image: {
            image_path: 'images/sku_1.png',
            assetId: f.asset.id,
            sha256: 'changed-pixels',
          },
        }),
      })
    expect(
      f.service().read('shop', f.imageJob().id).questions[0]!.sourceRefs[0],
    ).not.toHaveProperty('imageAssetId')
  },
)

it('保存只写人工来源和回答CAS，原预算/检查点保留，不审核FAQ或发布包', () => {
  const f = setup(),
    beforeSources = f.repo.listSources().length
  const view = f.save()
  expect(view.reviewRevision).toBe(1)
  expect(f.repo.listSources()).toHaveLength(beforeSources + 1)
  expect(f.repo.rows('entries')).toHaveLength(0)
  expect(storedKnowledgePackageIds(f.directory, f.root.id)).toHaveLength(0)
  expect(f.repo.productPacks.getState(f.root.id).authoritative).toBe(false)
  expect(f.job().checkpoint).toMatchObject({ submittedCalls: 19, auditMarker: 'preserve' })
  expect(f.changed).toHaveBeenCalledTimes(1)
  const answer = f.review().answers[0]!,
    source = f.repo.getSource(answer.sourceId)!
  expect(source).toMatchObject({
    kind: 'manual',
    bindingId: f.root.id,
    label: PRODUCT_HUMAN_ANSWER_LABEL,
    revision: 1,
  })
  const input = productHumanAnswerInput(source)!
  expect(input.text).toBe('仅支持具备NFC功能的指定门锁。')
  expect(input).toMatchObject({ kind: 'manual', protected: true, skuIds: [] })
  expect(input.text).not.toContain(f.question.text)
  expect(input.evidence[0]).toMatchObject({
    path: ['answer'],
    fingerprint: productKnowledgeHash(JSON.parse(source.text).answer),
  })
  expect(f.repo.productPacks.inputCurrent(input, f.root.id)).toBe(true)
})

it('无变更自动保存复用原source且不增加任务/审核/仓储revision', () => {
  const f = setup()
  f.save()
  const before = f.job(),
    sources = f.repo.listSources(),
    revision = f.repo.revision
  const view = f.save()
  expect(view.reviewRevision).toBe(1)
  expect(f.job()).toEqual(before)
  expect(f.repo.listSources()).toEqual(sources)
  expect(f.repo.revision).toBe(revision)
  expect(f.changed).toHaveBeenCalledTimes(1)
})

it('人工未知正文加完整scope超字段容量免费阻断，原文与来源都不截断/半写', () => {
  const f = setup()
  const state = f.review()
  state.questions[0]!.text = '问'.repeat(9990)
  f.patch({ humanReview: state })
  const sources = f.repo.listSources().length
  expect(() =>
    f.service().save({
      action: 'product-review-save',
      storeId: 'shop',
      jobId: f.job().id,
      expectedReviewRevision: 0,
      sourceFingerprint: state.sourceFingerprint,
      answers: [{ questionId: f.question.id, decision: 'keep-unknown', text: '继续等待核实' }],
    }),
  ).toThrow('字段容量')
  expect(f.repo.listSources()).toHaveLength(sources)
  expect(f.review().answers).toHaveLength(0)
  expect(f.review().questions[0]!.text).toHaveLength(9990)
  expect(f.changed).not.toHaveBeenCalled()
})

it('所有问题答完才补全，keep-unknown保原问题/说明与SKU且不是受保护肯定事实', () => {
  const f = setup()
  f.save()
  expect(() => f.service().completionInputs(f.job())).toThrow('全部')
  f.service().save({
    action: 'product-review-save',
    storeId: 'shop',
    jobId: f.job().id,
    expectedReviewRevision: 1,
    sourceFingerprint: f.review().sourceFingerprint,
    answers: [{ questionId: f.skuQuestion.id, decision: 'keep-unknown', text: '等待供货商核实' }],
  })
  const inputs = f.service().completionInputs(f.job())
  expect(inputs).toHaveLength(2)
  expect(inputs[0]!.protected).toBe(true)
  expect(inputs[1]).toMatchObject({
    protected: false,
    skuIds: ['sku1'],
    text: '人工待核实限制：该规格数量尚不明确；人工说明：等待供货商核实',
  })
  expect(inputs.every((input) => f.repo.productPacks.inputCurrent(input, f.root.id))).toBe(true)
})

it('旧CAS、重复questionId、陌生问题、错店和renderer伪造scope均拒绝且不留部分来源', () => {
  const f = setup(),
    old = f.review(),
    before = f.repo.listSources().length
  const input = {
    action: 'product-review-save' as const,
    storeId: 'shop',
    jobId: f.job().id,
    expectedReviewRevision: old.revision,
    sourceFingerprint: old.sourceFingerprint,
    answers: [{ questionId: f.question.id, decision: 'answer' as const, text: '仅用于指定门锁' }],
  }
  expect(() =>
    f.service().save({ ...input, answers: [...input.answers, ...input.answers] }),
  ).toThrow('重复')
  expect(() =>
    f.service().save({
      ...input,
      answers: [...input.answers, { ...input.answers[0]!, questionId: 'foreign-question' }],
    }),
  ).toThrow('不存在')
  expect(f.repo.listSources()).toHaveLength(before)
  expect(f.review().revision).toBe(0)
  expect(() => f.service().save({ ...input, storeId: 'other' })).toThrow('店铺')
  expect(() => f.service().read('other', f.job().id)).toThrow('店铺')
  expect(() =>
    f.service().save({
      ...input,
      answers: [{ ...input.answers[0]!, ...JSON.parse('{"skuIds":["other-sku"]}') }],
    }),
  ).toThrow()
  f.service().save(input)
  expect(() => f.service().save(input)).toThrow('revision')
  expect(f.repo.listSources()).toHaveLength(before + 1)
})

it.each(['forged-fingerprint', 'partial-batches', 'submitted', 'changed-source'] as const)(
  '人工回答遇到 %s 时不写任何来源或改变审核',
  (cause) => {
    const f = setup()
    const humanReview = f.review()
    if (cause === 'forged-fingerprint')
      f.patch({ humanReview: { ...humanReview, sourceFingerprint: 'forged' } })
    if (cause === 'partial-batches') f.patch({ batchIndex: 1 })
    if (cause === 'submitted') f.patch({ state: 'submitted' })
    if (cause === 'changed-source')
      f.sourceUpdate(f.source, {
        text: JSON.stringify({
          title: '测试门卡',
          description: '仅支持另一个型号',
          skus: [{ skuId: 'sku1' }],
        }),
      })
    const beforeSources = f.repo.listSources()
    const beforeJob = f.job()
    expect(() => f.save()).toThrow(
      cause === 'forged-fingerprint'
        ? '来源'
        : cause === 'changed-source'
          ? '原始输入'
          : '全部处理',
    )
    expect(f.repo.listSources()).toEqual(beforeSources)
    expect(f.job()).toEqual(beforeJob)
    expect(f.repo.listEntries().total).toBe(0)
    expect(f.repo.productPacks.read(f.root.id).published).toBeNull()
  },
)

it('重新回答原子撤销旧source当前适用并保留历史，未来复学只返回当前指针', () => {
  const f = setup()
  f.save()
  const oldSource = f.repo.getSource(f.review().answers[0]!.sourceId)!,
    oldInput = productHumanAnswerInput(oldSource)!
  f.save([{ questionId: f.question.id, decision: 'answer', text: '仅用于M1门锁，不支持复制' }])
  const current = f.repo.getSource(f.review().answers[0]!.sourceId)!
  expect(current.id).not.toBe(oldSource.id)
  expect(f.repo.getSource(oldSource.id)?.removed).toBe(true)
  expect(f.repo.sourceVersions(oldSource.id)).toHaveLength(2)
  expect(f.repo.productPacks.inputCurrent(oldInput, f.root.id)).toBe(false)
  expect(f.service().sourceInputs(oldSource)).toEqual([])
  expect(f.service().sourceInputs(current)[0]?.text).toBe('仅用于M1门锁，不支持复制')
  f.reopen()
  expect(f.service().read('shop', f.job().id).reviewRevision).toBe(2)
  expect(f.service().sourceInputs(f.repo.getSource(current.id)!)[0]?.text).toBe(
    '仅用于M1门锁，不支持复制',
  )
})

it.each(['text', 'scope', 'removed', 'revision'] as const)(
  '人工来源%s变动使旧input失效且补全拒绝',
  (change) => {
    const f = setup()
    f.save()
    const source = f.repo.getSource(f.review().answers[0]!.sourceId)!,
      oldInput = productHumanAnswerInput(source)!
    const body = JSON.parse(source.text) as {
      schemaVersion: number
      ownerJobId: string
      answer: { text: string; skuIds: string[] }
    }
    if (change === 'text') body.answer.text = '伪造的新能力'
    if (change === 'scope') body.answer.skuIds = ['sku1']
    const next = f.sourceUpdate(
      source,
      change === 'removed'
        ? { removed: true }
        : change === 'revision'
          ? { locator: { line: 2 } }
          : { text: JSON.stringify(body) },
    )
    if (change !== 'revision')
      expect(f.repo.productPacks.inputCurrent(oldInput, f.root.id)).toBe(false)
    if (change === 'removed') expect(f.service().sourceInputs(next)).toEqual([])
    else expect(() => f.service().sourceInputs(next)).toThrow()
    expect(() => f.service().completionInputs(f.job())).toThrow()
  },
)

it('坏reserved JSON/空肯定回答明确拒绝，不退回普通JSON行；普通来源返回null', () => {
  const f = setup()
  expect(productHumanAnswerInput(f.source)).toBeNull()
  const invalid = {
    ...f.source,
    kind: 'manual' as const,
    label: PRODUCT_HUMAN_ANSWER_LABEL,
    revision: 1,
  }
  expect(() => productHumanAnswerInput(invalid)).toThrow()
  f.save()
  const source = f.repo.getSource(f.review().answers[0]!.sourceId)!,
    body = JSON.parse(source.text)
  body.answer.text = ''
  expect(() => productHumanAnswerInput({ ...source, text: JSON.stringify(body) })).toThrow(
    '不能为空',
  )
})

it('已有问题的跨店来源或已解除SKU不能借人工回答扩大scope', () => {
  const f = setup()
  const foreign = f.repo.bindProduct({
    canonicalId: f.root.canonicalId,
    storeId: 'other',
    productId: 'foreign-product',
  })
  const source = f.repo.saveSource({
    kind: 'manual',
    storeId: 'other',
    bindingId: foreign.id,
    label: '其他店私有资料',
    text: '别店事实',
  })
  const state = f.review()
  state.questions[0]!.sourceRefs = [{ sourceId: source.id, label: '不能信任这个可变标签' }]
  f.patch({ humanReview: state })
  expect(() => f.save()).toThrow('其他店铺')
  f.patch({ humanReview: { ...state, questions: [f.question, f.skuQuestion] } })
  f.repo.unlinkBinding(f.sku.id, f.sku.revision)
  expect(() =>
    f.service().save({
      action: 'product-review-save',
      storeId: 'shop',
      jobId: f.job().id,
      expectedReviewRevision: 0,
      sourceFingerprint: f.review().sourceFingerprint,
      answers: [{ questionId: f.skuQuestion.id, decision: 'answer', text: '仅此规格适用' }],
    }),
  ).toThrow('SKU')
})

it('真实任务的已审核canonical人工证据允许共享历史定位，回答仍只归当前root且不展示外店原文', () => {
  const f = setup()
  const foreign = f.repo.bindProduct({
    canonicalId: f.root.canonicalId,
    storeId: 'other',
    productId: 'other-product',
  })
  const source = f.repo.saveSource({
    kind: 'manual',
    storeId: 'other',
    bindingId: foreign.id,
    label: '同款历史来源',
    text: '外店私有原料不能作为问题excerpt展示',
  })
  const draft = f.repo.saveDraft({
    scope: { kind: 'canonical', canonicalId: f.root.canonicalId },
    question: '已审核同款安装条件',
    answer: '必须先断电',
    origin: 'manual',
    sourceRefs: [{ sourceId: source.id, revision: source.revision }],
  })
  f.repo.publish({
    entryId: draft.id,
    expectedDraftRevision: draft.revision,
    expectedSourceRevisions: { [source.id]: source.revision },
  })
  const fact: ProductInputFact = {
    id: 'shared-approved-manual',
    text: '问：已审核同款安装条件\n答：必须先断电',
    kind: 'manual',
    skuIds: [],
    protected: true,
    anchors: [],
    evidence: [
      {
        kind: 'manual',
        entryId: draft.id,
        revision: draft.revision,
        fingerprint: productKnowledgeHash({
          question: draft.question,
          answer: draft.answer,
          scope: draft.scope,
        }),
      },
    ],
  }
  f.repo.put('jobs', { ...f.job(), payload: { ...f.job().payload, inputs: [f.fact, fact] } })
  const question = createProductHumanQuestion(f.repo, {
    kind: 'semantic',
    text: '请确认已审核同款安装条件是否适用',
    details: [],
    batchIndexes: [0],
    inputs: [fact],
  })
  expect(question.sourceRefs).toEqual([{ sourceId: source.id, label: source.label }])
  f.patch({ humanReview: { ...f.review(), questions: [question] } })
  f.service().save({
    action: 'product-review-save',
    storeId: 'shop',
    jobId: f.job().id,
    expectedReviewRevision: 0,
    sourceFingerprint: f.review().sourceFingerprint,
    answers: [{ questionId: question.id, decision: 'answer', text: '本商品安装前必须先断电' }],
  })
  const saved = f.repo.getSource(f.review().answers[0]!.sourceId)!
  expect(saved).toMatchObject({ storeId: 'shop', bindingId: f.root.id })
  expect(f.service().completionInputs(f.job())[0]).toMatchObject({
    text: '本商品安装前必须先断电',
    protected: true,
  })
  expect(f.service().sourceInputs(saved)).toHaveLength(1)
  f.sourceUpdate(source, { text: '历史依据改动' })
  expect(() => f.service().completionInputs(f.job())).toThrow('其他店铺')
})

it.each(['missing-input', 'wrong-fingerprint', 'unapproved', 'unrelated-source'] as const)(
  '仅同family或伪造问题不能借%s外店历史来源',
  (failure) => {
    const f = setup()
    const foreign = f.repo.bindProduct({
      canonicalId: f.root.canonicalId,
      storeId: 'other',
      productId: 'other-product',
    })
    const source = f.repo.saveSource({
      kind: 'manual',
      storeId: 'other',
      bindingId: foreign.id,
      label: '外店历史',
      text: '原料',
    })
    const extra = f.repo.saveSource({
      kind: 'manual',
      storeId: 'other',
      bindingId: foreign.id,
      label: '未授权的私有来源',
      text: '其他原料',
    })
    const draft = f.repo.saveDraft({
      scope: { kind: 'canonical', canonicalId: f.root.canonicalId },
      question: '条件',
      answer: '先断电',
      sourceRefs: [{ sourceId: source.id, revision: source.revision }],
    })
    if (failure !== 'unapproved')
      f.repo.publish({
        entryId: draft.id,
        expectedDraftRevision: draft.revision,
        expectedSourceRevisions: { [source.id]: source.revision },
      })
    const fact: ProductInputFact = {
      ...f.fact,
      id: 'shared',
      kind: 'manual',
      evidence: [
        {
          kind: 'manual',
          entryId: draft.id,
          revision: draft.revision,
          fingerprint:
            failure === 'wrong-fingerprint'
              ? 'forged'
              : productKnowledgeHash({
                  question: draft.question,
                  answer: draft.answer,
                  scope: draft.scope,
                }),
        },
      ],
    }
    if (failure !== 'missing-input')
      f.repo.put('jobs', { ...f.job(), payload: { ...f.job().payload, inputs: [f.fact, fact] } })
    const question = {
      ...f.question,
      inputFactIds: [fact.id],
      sourceRefs: [
        {
          sourceId: failure === 'unrelated-source' ? extra.id : source.id,
          label: '不能信任问题声明的来源权限',
        },
      ],
    }
    f.patch({ humanReview: { ...f.review(), questions: [question] } })
    const count = f.repo.listSources().length
    expect(() => f.save()).toThrow('其他店铺')
    expect(f.repo.listSources()).toHaveLength(count)
    expect(f.review().answers).toHaveLength(0)
  },
)

it('问题ID保持范围与输入来源，展示原文不接受假excerpt，超长意见不截断', () => {
  const f = setup()
  const spec = {
    kind: 'unknown' as const,
    text: '请确认限制',
    details: ['必须保留否定'],
    batchIndexes: [1, 0, 1],
    inputs: [f.fact],
  }
  const first = createProductHumanQuestion(f.repo, spec)
  expect(createProductHumanQuestion(f.repo, { ...spec, batchIndexes: [0, 1] }).id).toBe(first.id)
  expect(
    createProductHumanQuestion(f.repo, { ...spec, inputs: [{ ...f.fact, skuIds: ['sku1'] }] }).id,
  ).not.toBe(first.id)
  expect(first.sourceRefs[0]).toMatchObject({
    sourceId: f.source.id,
    label: '平台静态资料',
    excerpt: String(productSourceValue(f.source, ['description'])),
  })
  expect(() => createProductHumanQuestion(f.repo, { ...spec, text: '字'.repeat(10001) })).toThrow()
  expect(() =>
    createProductHumanQuestion(f.repo, { ...spec, details: ['字'.repeat(10001)] }),
  ).toThrow()
  expect(() =>
    createProductHumanQuestion(f.repo, {
      ...spec,
      inputs: [
        {
          ...f.fact,
          evidence: [
            {
              kind: 'source',
              sourceId: f.source.id,
              revision: 1,
              path: ['description'],
              fingerprint: 'forged',
            },
          ],
        },
      ],
    }),
  ).toThrow('来源内容')
})

it('同款备份去掉jobs后自包含人工来源仍能复学，旧替换来源不会复活', () => {
  const f = setup()
  f.save()
  const oldId = f.review().answers[0]!.sourceId
  f.save([{ questionId: f.question.id, decision: 'answer', text: '本商品仅支持NFC门锁' }])
  const currentId = f.review().answers[0]!.sourceId
  const backup = f.repo.createBackup(join(f.directory, 'backups'), {
    canonicalId: f.root.canonicalId,
  })
  expect(inspectKnowledgeBackup(backup.directory).scope?.kind).toBe('family')
  const restored = join(f.directory, 'restored')
  restoreKnowledgeBackup({ directory: restored, backupDirectory: backup.directory })
  const repo = createKnowledgeRepository({ directory: restored, workspaceId: 'restored' })
  cleanups.push(() => repo.dispose())
  expect(repo.rows('jobs')).toHaveLength(0)
  const service = createProductHumanReviewService({
    repository: repo,
    jobFor: () => {
      throw Error('无任务')
    },
    validate: () => {
      throw Error('恢复不应校验不存在的任务')
    },
    changed() {},
  })
  const current = repo.getSource(currentId)!
  expect(service.sourceInputs(current)[0]).toMatchObject({
    text: '本商品仅支持NFC门锁',
    protected: true,
  })
  expect(service.sourceInputs(current)[0]!.evidence[0]).toMatchObject({
    sourceId: currentId,
    revision: 1,
    path: ['answer'],
  })
  expect(service.sourceInputs(repo.getSource(oldId)!)).toEqual([])
  // 范围恢复的旧问题refs只是历史定位快照；实际可校验input仅引用当前新人工来源。
  const copied = JSON.parse(current.text)
  copied.answer.sourceRefs = [
    { sourceId: 'historical-id-before-remap', label: '历史图', excerpt: '保留原始提问位置' },
  ]
  const remapped = repo.saveSource({
    kind: 'manual',
    storeId: 'shop',
    bindingId: f.root.id,
    label: PRODUCT_HUMAN_ANSWER_LABEL,
    text: JSON.stringify(copied),
  })
  const input = service.sourceInputs(remapped)[0]!
  expect(input.evidence).toHaveLength(1)
  expect(input.evidence[0]).toMatchObject({
    kind: 'source',
    sourceId: remapped.id,
    path: ['answer'],
  })
  expect(repo.productPacks.inputCurrent(input, f.root.id)).toBe(true)
})
