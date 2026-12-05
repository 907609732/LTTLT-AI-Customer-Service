// @vitest-environment node
import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
  waitForKnowledgeJob,
} from './helpers/knowledge-harness'
import { rmSync } from 'node:fs'

import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { createKnowledgeSourcePipeline } from '../electron/knowledge/source-pipeline'
import {
  createKnowledgeProductLearning,
  PRODUCT_CHECK_PROMPT,
} from '../electron/knowledge/product-learning'
import { PRODUCT_FUSION_LITERAL_GROUPS_VERSION } from '../electron/knowledge/product-fusion-groups'
import { PRODUCT_AUTO_FILL_PROMPT } from '../electron/knowledge/product-auto-fill'
import { productLearningJobView } from '../electron/knowledge/product-learning-view'
import { humanReviewSourceFingerprint } from '../electron/knowledge/product-human-review'
import type { KnowledgeModelPort } from '../electron/knowledge-runtime'
import { estimateContextTokens } from '../electron/context-compression'
import type { ProductInputFact } from '../src/shared/contracts/product-knowledge'

const cleanup: (() => void)[] = []
afterEach(() => disposeKnowledgeResources(cleanup))

/** 隔离商品和模拟模型只验证协议/恢复；不能作为真实商品语义或真实供应商用量。 */
async function setup(automatic: KnowledgeModelPort['complete'], questionCount = 2) {
  const directory = createKnowledgeTestDirectory('product-auto-fill-')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'isolated' })
  cleanup.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '隔离门卡' })
  const binding = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 's',
    productId: 'p',
    title: '隔离门卡',
  })
  const source = repo.saveSource({
    kind: 'platform',
    storeId: 's',
    bindingId: binding.id,
    label: '平台静态资料',
    text: JSON.stringify({
      productId: 'p',
      title: '隔离门卡',
      description: '仅支持M1型号',
      skus: [],
    }),
  })
  const model = {
    complete: vi.fn<KnowledgeModelPort['complete']>(async (input) => {
      if (input.messages[0]?.content === PRODUCT_AUTO_FILL_PROMPT) return automatic(input)
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const payload = JSON.parse(String(input.messages[1]?.content)) as {
        inputFacts: ProductInputFact[]
      }
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
        const fact = payload.inputFacts.find((fact) => fact.text.includes('仅支持M1'))!
        return JSON.stringify({
          passed: false,
          issues: ['请核实资料'],
          questions: Array.from({ length: questionCount }, (_, index) => ({
            text: `请核对第${index + 1}项安装限制。`,
            inputFactIds: [fact.id],
          })),
        })
      }
      return JSON.stringify({
        title: '隔离门卡',
        sections: [
          {
            id: 's1',
            title: '规格说明',
            facts: payload.inputFacts.map((fact, index) => ({
              id: `f${index}`,
              text: fact.text,
              skuIds: fact.skuIds,
              inputFactIds: [fact.id],
              protected: fact.protected,
              conditions: fact.conditions ?? [],
              exceptions: fact.exceptions ?? [],
              steps: fact.steps ?? [],
              risk: 'normal',
            })),
          },
        ],
        conflicts: [],
        unknowns: [],
        coverage: payload.inputFacts.map((fact, index) => ({
          inputFactId: fact.id,
          disposition: 'used',
          factIds: [`f${index}`],
          reason: '',
        })),
      })
    }),
    identity: () => 'mock-model',
    modelMode: () => 'local' as const,
    receptionBusy: () => false,
    vision: () => ({ supported: true, reason: '', maxImages: 4 }),
  }
  const ports = {
    repository: repo,
    model,
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web' }),
  }
  // 冻结原V3父学习夹具，自动补齐及原坏响应断言继续验证对应历史协议。
  const learner = createKnowledgeProductLearning({
    ...ports,
    fusionWireVersion: PRODUCT_FUSION_LITERAL_GROUPS_VERSION,
  })
  cleanup.push(() => learner.dispose())
  const preview = await learner.estimate({
    storeId: 's',
    bindingId: binding.id,
    mode: 'standard',
    collectQuestions: true,
    unlimitedCalls: true,
    autoRetry: true,
  })
  const parentId = (await learner.start('s', binding.id, preview.estimateId)).jobId
  const f = { repo, learner, model, binding, source, parentId, ports }
  expect((await settled(f, parentId)).status).toBe('paused')
  const review = learner.humanReview.read('s', parentId)
  expect(review.questions).toHaveLength(questionCount)
  return { ...f, review }
}
async function settled(f: { repo: ReturnType<typeof createKnowledgeRepository> }, jobId: string) {
  return waitForKnowledgeJob((jobId) => f.repo.getJob(jobId), jobId, {
    attempts: 1000,
    intervalMs: 10,
  })
}
const unknown: KnowledgeModelPort['complete'] = async (input) => {
  input.onCompletionMetadata?.({
    finishReason: 'stop',
    usage: { inputTokens: 12, outputTokens: 8 },
  })
  const data = JSON.parse(String(input.messages[1]?.content)) as { questions: { id: string }[] }
  return JSON.stringify({
    suggestions: data.questions.map((question) => ({
      questionId: question.id,
      decision: 'keep-unknown',
      text: '现有资料无法确认，保留未知。',
      inputFactIds: [],
    })),
  })
}
function request(f: Awaited<ReturnType<typeof setup>>, requestId = 'auto-once') {
  return {
    action: 'product-review-auto-fill' as const,
    storeId: 's',
    jobId: f.parentId,
    expectedReviewRevision: f.review.reviewRevision,
    sourceFingerprint: f.review.sourceFingerprint,
    requestId,
  }
}

it('自动补齐沿pipeline只存建议保护真人回答，重复点击复用且没有知识包发布', async () => {
  const f = await setup(unknown)
  f.review = f.learner.humanReview.save({
    action: 'product-review-save',
    storeId: 's',
    jobId: f.parentId,
    expectedReviewRevision: f.review.reviewRevision,
    sourceFingerprint: f.review.sourceFingerprint,
    answers: [
      { questionId: f.review.questions[0]!.id, decision: 'answer', text: '人工确认仅支持M1型号。' },
    ],
  })
  const sources = f.repo.rows('sources')
  const before = f.repo.getJob(f.parentId)!
  const pipeline = createKnowledgeSourcePipeline({
    ...f.ports,
    chooseFiles: async () => [],
    chats: () => [],
  })
  cleanup.push(() => pipeline.dispose())
  const started = (await pipeline.request(request(f))) as { jobId: string; parentJobId: string }
  expect(f.learner.autoFillReview(request(f))).toEqual(started)
  expect(await settled(f, started.jobId)).toMatchObject({
    status: 'succeeded',
    checkpoint: {
      stage: 'done',
      submittedCalls: 1,
      autoFillIndex: 1,
      usage: { inputTokens: 12, outputTokens: 8, actualCalls: 1 },
    },
  })
  const view = f.learner.humanReview.read('s', f.parentId)
  const automaticRequests = f.model.complete.mock.calls.filter(
    ([input]) => input.messages[0]?.content === PRODUCT_AUTO_FILL_PROMPT,
  )
  expect(f.repo.getJob(started.jobId)!.checkpoint.estimates).toMatchObject({
    inputTokens: automaticRequests.reduce(
      (sum, [input]) => sum + estimateContextTokens(input.messages),
      0,
    ),
  })
  expect(view.questions[0]!.answer).toEqual(f.review.questions[0]!.answer)
  expect(view.questions[0]!.suggestion).toBeUndefined()
  expect(view.questions[1]!.suggestion).toMatchObject({ decision: 'keep-unknown' })
  expect(view.autoFill).toMatchObject({
    status: 'succeeded',
    submittedCalls: 1,
    completedBatches: 1,
  })
  expect(f.repo.getJob(f.parentId)!.checkpoint.submittedCalls).toBe(
    before.checkpoint.submittedCalls,
  )
  expect(f.repo.rows('sources')).toEqual(sources)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  const calls = f.model.complete.mock.calls.length
  expect(f.learner.autoFillReview(request(f, 'another-click'))).toEqual(started)
  expect(f.model.complete).toHaveBeenCalledTimes(calls)
}, 30000)

it('自动补齐JSON结构错误带具体诊断与真实问题示例只纠正一次，再错停止', async () => {
  const f = await setup(async (input) => {
    input.onCompletionMetadata?.({ finishReason: 'stop' })
    return '{"suggestions":[{"questionId":"wrong","decision":"answer","text":{},"inputFactIds":[]}]}'
  })
  const started = f.learner.autoFillReview(request(f))
  const child = await settled(f, started.jobId)
  expect(child).toMatchObject({
    status: 'failed',
    checkpoint: { submittedCalls: 2, totalRetries: 1, state: 'received' },
  })
  expect(child.error).toContain('纠正1次')
  const calls = f.model.complete.mock.calls.filter(
    ([input]) => input.messages[0]?.content === PRODUCT_AUTO_FILL_PROMPT,
  )
  expect(calls).toHaveLength(2)
  const correction = calls[1]![0].messages
    .filter((message) => message.role === 'user' && typeof message.content === 'string')
    .map((message) => JSON.parse(String(message.content)) as Record<string, unknown>)
    .find((message) => message.purpose === 'json-contract-correction')
  const base = JSON.parse(String(calls[0]![0].messages[1]?.content)) as {
    questions: { id: string }[]
  }
  expect(correction?.schemaExample).toEqual({
    suggestions: base.questions.map((question) => ({
      questionId: question.id,
      decision: 'keep-unknown',
      text: '现有资料尚不足以确认，请人工核实。',
      inputFactIds: [],
    })),
  })
  expect(
    f.learner.humanReview
      .read('s', f.parentId)
      .questions.every((question) => !question.answer && !question.suggestion),
  ).toBe(true)
}, 30000)

it('自动补齐连接结果未知不重发；普通继续阻断并保留真实提交', async () => {
  const f = await setup(async () => {
    throw Error('模拟连接中断，模型结果未知')
  })
  const child = await settled(f, f.learner.autoFillReview(request(f)).jobId)
  expect(child).toMatchObject({
    status: 'needs-confirmation',
    checkpoint: { submittedCalls: 1, totalRetries: 0, state: 'submitted' },
  })
  expect(() => f.learner.resume('s', child.id)).toThrow('普通继续不会重发')
  expect(() => f.learner.autoFillReview(request(f, 'different'))).toThrow('已有自动补齐任务')
}, 30000)

it('自动补齐等待期间人工回答变化，迟到结果不覆盖真人回答或附为当前建议', async () => {
  let release: (() => void) | undefined
  const f = await setup(async (input) => {
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return unknown(input)
  })
  const started = f.learner.autoFillReview(request(f))
  for (let index = 0; index < 500 && !release; index++)
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  expect(release).toBeDefined()
  const saved = f.learner.humanReview.save({
    action: 'product-review-save',
    storeId: 's',
    jobId: f.parentId,
    expectedReviewRevision: f.review.reviewRevision,
    sourceFingerprint: f.review.sourceFingerprint,
    answers: [
      { questionId: f.review.questions[0]!.id, decision: 'answer', text: '人工确认使用限制。' },
    ],
  })
  release!()
  const child = await settled(f, started.jobId)
  expect(child).toMatchObject({
    status: 'failed',
    checkpoint: { submittedCalls: 1, state: 'received' },
  })
  expect(child.error).toContain('人工回答、任务阶段或来源已变化')
  expect(f.learner.humanReview.read('s', f.parentId).questions).toEqual(saved.questions)
}, 30000)

it('自动补齐六题按完整五加一分批，旧cp-only收集任务的公开DTO不泄露建议或原文', async () => {
  const f = await setup(unknown, 6)
  const parent = f.repo.getJob(f.parentId)!
  // 旧任务payload不可修改；隔离构造cp-only升级记录，复用真实学习产物而不篡改历史任务。
  const legacy = f.repo.createJob({
    kind: 'learn',
    storeId: 's',
    payload: { ...parent.payload, collectQuestions: false },
  })
  const checkpoint: Record<string, unknown> = { ...parent.checkpoint, collectQuestions: true }
  const reviewState = checkpoint.humanReview as Record<string, unknown>
  checkpoint.humanReview = {
    ...reviewState,
    sourceFingerprint: humanReviewSourceFingerprint({ ...legacy, checkpoint }),
  }
  f.repo.updateJob(legacy.id, { expectedRevision: legacy.revision, checkpoint, status: 'paused' })
  f.parentId = legacy.id
  f.review = f.learner.humanReview.read('s', legacy.id)
  const child = await settled(f, f.learner.autoFillReview(request(f)).jobId)
  expect(child).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 2, autoFillIndex: 2, autoFillTotalBatches: 2 },
  })
  const projected = productLearningJobView(f.repo, {
    ...child,
    payload: { ...child.payload, collectQuestions: undefined },
    checkpoint: {
      ...child.checkpoint,
      response: '私有建议正文',
      autoFillSuggestions: [{ text: '私有建议' }],
    },
  })
  expect(projected.productLearningProgress).toBeUndefined()
  expect(projected.payload.inputs).toBeUndefined()
  expect(projected.checkpoint.response).toBeUndefined()
  expect(projected.checkpoint.autoFillSuggestions).toBeUndefined()
  expect(projected.payload.automaticFill).toEqual({ parentJobId: f.parentId })
}, 30000)

it('新自动补齐接续后旧失败子任务不能恢复付费或覆盖新建议', async () => {
  let malformed = true
  const f = await setup((input) => (malformed ? Promise.resolve('not-json') : unknown(input)))
  const old = await settled(f, f.learner.autoFillReview(request(f)).jobId)
  expect(old.status).toBe('failed')
  malformed = false
  const next = await settled(f, f.learner.autoFillReview(request(f, 'new-attempt')).jobId)
  expect(next.status).toBe('succeeded')
  const view = f.learner.humanReview.read('s', f.parentId)
  const count = f.model.complete.mock.calls.length
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  expect(() => f.learner.resume('s', old.id)).toThrow('旧任务不能重新提交')
  expect(f.model.complete).toHaveBeenCalledTimes(count)
  expect(f.learner.humanReview.read('s', f.parentId)).toEqual(view)
}, 30000)

it('实际变更真人回答即清除当前AI建议，子任务原建议及调用历史仍保留', async () => {
  const f = await setup(unknown)
  const child = await settled(f, f.learner.autoFillReview(request(f)).jobId)
  const before = f.learner.humanReview.read('s', f.parentId)
  expect(before.questions.every((question) => !!question.suggestion)).toBe(true)
  const saved = f.learner.humanReview.save({
    action: 'product-review-save',
    storeId: 's',
    jobId: f.parentId,
    expectedReviewRevision: before.reviewRevision,
    sourceFingerprint: before.sourceFingerprint,
    answers: [
      { questionId: before.questions[0]!.id, decision: 'answer', text: '人工重新核对说明。' },
    ],
  })
  expect(saved.questions.every((question) => !question.suggestion)).toBe(true)
  expect(f.repo.getJob(child.id)!.checkpoint.autoFillSuggestions).toEqual(
    child.checkpoint.autoFillSuggestions,
  )
  expect(f.repo.getJob(child.id)!.checkpoint.submittedCalls).toBe(1)
}, 30000)

it('自动补齐失败重试只重做未完成批次，已完成建议复用且累计请求不清零', async () => {
  let firstBatch = true
  let allowLast = false
  const f = await setup(async (input) => {
    if (firstBatch || allowLast) {
      firstBatch = false
      return unknown(input)
    }
    input.onCompletionMetadata?.({ finishReason: 'stop' })
    return 'bad-json'
  }, 6)
  const previous = await settled(f, f.learner.autoFillReview(request(f)).jobId)
  expect(previous).toMatchObject({
    status: 'failed',
    checkpoint: { submittedCalls: 3, autoFillIndex: 1 },
  })
  const count = f.model.complete.mock.calls.length
  allowLast = true
  const next = await settled(f, f.learner.autoFillReview(request(f, 'continue-last')).jobId)
  expect(next).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 1, autoFillIndex: 2 },
  })
  expect(f.model.complete).toHaveBeenCalledTimes(count + 1)
  const view = f.learner.humanReview.read('s', f.parentId)
  expect(view.autoFill?.submittedCalls).toBe(4)
  expect(view.questions.filter((question) => !!question.suggestion)).toHaveLength(6)
}, 30000)

it.each(['wrong-store', 'stale-review', 'forged-source'] as const)(
  '自动补齐的 %s 在新付费请求之前拒绝且保留原任务',
  async (reason) => {
    const f = await setup(unknown)
    const before = f.repo.getJob(f.parentId)
    const jobs = f.repo.listJobs().total
    const calls = f.model.complete.mock.calls.length
    const input = request(f)
    if (reason === 'wrong-store') input.storeId = 'other'
    if (reason === 'stale-review') input.expectedReviewRevision += 1
    if (reason === 'forged-source') input.sourceFingerprint = 'forged'
    expect(() => f.learner.autoFillReview(input)).toThrow()
    expect(f.repo.getJob(f.parentId)).toEqual(before)
    expect(f.repo.listJobs().total).toBe(jobs)
    expect(f.model.complete).toHaveBeenCalledTimes(calls)
  },
  30000,
)
