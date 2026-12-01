// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import {
  createKnowledgeProductLearning,
  PRODUCT_CHECK_PROMPT,
} from '../electron/knowledge/product-learning'
import { PRODUCT_FUSION_LITERAL_GROUPS_VERSION } from '../electron/knowledge/product-fusion-groups'
import {
  PRODUCT_AUTO_FILL_PROMPT,
  buildProductAutoFillContext,
  validateProductAutoFillSuggestions,
} from '../electron/knowledge/product-auto-fill'
import type { ProductInputFact } from '../src/shared/contracts/product-knowledge'
import type { KnowledgeModelPort } from '../electron/knowledge-runtime'

const cleanup: (() => void)[] = []
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose())
})

interface AutoFillBody {
  questions: { id: string; skuIds: string[]; allowedInputFactIds: string[] }[]
  inputFacts: ProductInputFact[]
}

/** 同批两个真实范围重现跨题借用：SKU原料存在于全局上下文，但不是通用问题的合法依据。 */
function wrongScope(body: AutoFillBody) {
  const common = body.questions.find((question) => !question.skuIds.length)!
  const specific = body.questions.find((question) => question.skuIds.length)!
  const skuFact = body.inputFacts.find((fact) => fact.skuIds.length)!
  expect(specific.allowedInputFactIds).toContain(skuFact.id)
  expect(common.allowedInputFactIds).not.toContain(skuFact.id)
  return {
    suggestions: body.questions.map((question) => ({
      questionId: question.id,
      decision: 'keep-unknown' as const,
      text: '现有资料不足以确认，保留原始未知和适用范围。',
      inputFactIds: question.id === common.id ? [skuFact.id] : [],
    })),
  }
}

const keepUnknown = (body: AutoFillBody) => ({
  suggestions: body.questions.map((question) => ({
    questionId: question.id,
    decision: 'keep-unknown' as const,
    text: '现有资料不足以确认，保留原始未知和适用范围。',
    inputFactIds: [],
  })),
})

async function settled(repo: ReturnType<typeof createKnowledgeRepository>, jobId: string) {
  for (let index = 0; index < 1000; index++) {
    const job = repo.getJob(jobId)!
    if (!['queued', 'running'].includes(job.status)) return job
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
  throw Error('隔离引用纠正任务未在有界时间内结束')
}

/** 全部资料、任务和模型均为临时夹具；校验正确不代表真实商品语义通过。 */
async function fixture(automatic: KnowledgeModelPort['complete'], questionCount = 2) {
  const directory = mkdtempSync(join(tmpdir(), 'product-auto-fill-references-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'references-test' })
  cleanup.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '引用隔离商品' })
  const binding = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 's',
    productId: 'p',
    title: '引用隔离商品',
  })
  repo.bindProduct({ canonicalId: canonical.id, storeId: 's', productId: 'p', skuId: 'red' })
  repo.saveSource({
    storeId: 's',
    bindingId: binding.id,
    kind: 'platform',
    label: '平台静态资料',
    text: JSON.stringify({
      productId: 'p',
      title: '引用隔离商品',
      description: '安装前应核对设备型号。',
      skus: [{ skuId: 'red', specs: [{ name: '颜色', value: '红色' }] }],
    }),
  })
  const model = {
    complete: vi.fn<KnowledgeModelPort['complete']>(async (input) => {
      if (input.messages[0]?.content === PRODUCT_AUTO_FILL_PROMPT) return automatic(input)
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const body = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
      }
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
        const common = body.inputFacts.find((fact) => fact.text.includes('安装前'))!
        const sku = body.inputFacts.find((fact) => fact.skuIds.length)!
        return JSON.stringify({
          passed: false,
          issues: ['请核实安装限制与颜色范围。'],
          questions: Array.from({ length: questionCount }, (_, index) => ({
            text: `第${index + 1}项${index % 2 ? '红色SKU规格' : '商品通用安装限制'}应如何说明？`,
            inputFactIds: [index % 2 ? sku.id : common.id],
          })),
        })
      }
      return JSON.stringify({
        title: '引用隔离商品',
        sections: [
          {
            id: 'facts',
            title: '采集资料',
            facts: body.inputFacts.map((fact, index) => ({
              id: `fact${index}`,
              text: fact.text,
              skuIds: fact.skuIds,
              inputFactIds: [fact.id],
              risk: 'normal',
              protected: fact.protected,
              conditions: fact.conditions ?? [],
              exceptions: fact.exceptions ?? [],
              steps: fact.steps ?? [],
            })),
          },
        ],
        conflicts: [],
        unknowns: [],
        coverage: body.inputFacts.map((fact, index) => ({
          inputFactId: fact.id,
          disposition: 'used',
          factIds: [`fact${index}`],
          reason: '',
        })),
      })
    }),
    identity: () => 'mock-references',
    modelMode: () => 'local' as const,
    receptionBusy: () => false,
    vision: () => ({ supported: true, reason: '', maxImages: 4 }),
  }
  const learner = createKnowledgeProductLearning({
    // 父任务模型夹具沿原V3引用wire；本文件验证自动补齐引用与旧任务恢复，不转换模型返回。
    fusionWireVersion: PRODUCT_FUSION_LITERAL_GROUPS_VERSION,
    repository: repo,
    model,
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web' }),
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
  expect((await settled(repo, parentId)).status).toBe('paused')
  const review = learner.humanReview.read('s', parentId)
  expect(review.questions).toHaveLength(questionCount)
  const request = {
    action: 'product-review-auto-fill' as const,
    storeId: 's',
    jobId: parentId,
    expectedReviewRevision: review.reviewRevision,
    sourceFingerprint: review.sourceFingerprint,
    requestId: 'references-once',
  }
  return { repo, learner, model, binding, parentId, review, request }
}

const metadata = (input: Parameters<KnowledgeModelPort['complete']>[0]) =>
  input.onCompletionMetadata?.({
    finishReason: 'stop',
    usage: { inputTokens: 17, outputTokens: 11 },
  })

/** 模拟升级前已付费收到但被旧引用守卫阻断的检查点；历史数字是隔离夹具，不冒称供应商实测。 */
async function historicalReceived(
  f: Awaited<ReturnType<typeof fixture>>,
  response: (body: AutoFillBody) => unknown,
) {
  const { jobId } = f.learner.autoFillReview(f.request)
  const old = f.repo.getJob(jobId)!
  const context = buildProductAutoFillContext(f.repo, {
    storeId: 's',
    bindingId: f.binding.id,
    questions: f.review.questions,
    actualInputs: old.payload.inputs as ProductInputFact[],
  })
  const body = JSON.parse(String(context.messages[1]!.content)) as AutoFillBody
  const raw = JSON.stringify(response(body))
  f.repo.updateJob(jobId, {
    expectedRevision: old.revision,
    status: 'failed',
    error: '自动补齐引用了未知或不适用的原料ID',
    checkpoint: {
      ...old.checkpoint,
      state: 'received',
      response: raw,
      responseMetadata: {
        finishReason: 'stop',
        usage: { inputTokens: 34, outputTokens: 22 },
      },
      submittedCalls: 2,
      totalRetries: 0,
      usage: { inputTokens: 34, outputTokens: 22, actualCalls: 2, unknownCalls: 0 },
      responseOutputTokens: 4096,
    },
  })
  // 已排队worker只读取failed状态后退出，不能让夹具伪造一次真实提交。
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  return { jobId, raw, body }
}

it('全局可见的真实SKU原料不能被通用问题引用，keep-unknown也不能隐藏范围错误', async () => {
  const f = await fixture(async (input) => {
    metadata(input)
    const body = JSON.parse(String(input.messages[1]!.content)) as AutoFillBody
    const raw = wrongScope(body)
    const context = buildProductAutoFillContext(f.repo, {
      storeId: 's',
      bindingId: f.binding.id,
      questions: f.review.questions,
      actualInputs: f.repo.getJob(f.parentId)!.payload.inputs as ProductInputFact[],
    })
    expect(() => validateProductAutoFillSuggestions(raw, context)).toThrow()
    return JSON.stringify(keepUnknown(body))
  })
  const job = await settled(f.repo, f.learner.autoFillReview(f.request).jobId)
  expect(job).toMatchObject({ status: 'succeeded', checkpoint: { submittedCalls: 1 } })
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
})

it('跨题真实ID错误附当前题白名单只纠正一次，完整原始消息和来源保持', async () => {
  let attempts = 0
  const f = await fixture(async (input) => {
    metadata(input)
    const body = JSON.parse(String(input.messages[1]!.content)) as AutoFillBody
    return JSON.stringify(++attempts === 1 ? wrongScope(body) : keepUnknown(body))
  })
  const sources = f.repo.rows('sources')
  const job = await settled(f.repo, f.learner.autoFillReview(f.request).jobId)
  expect(job).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 2, totalRetries: 1, autoFillIndex: 1 },
  })
  const calls = f.model.complete.mock.calls.filter(
    ([input]) => input.messages[0]?.content === PRODUCT_AUTO_FILL_PROMPT,
  )
  expect(calls).toHaveLength(2)
  expect(calls[1]![0].messages.slice(0, 2)).toEqual(calls[0]![0].messages)
  const body = JSON.parse(String(calls[0]![0].messages[1]!.content)) as AutoFillBody
  const common = body.questions.find((question) => !question.skuIds.length)!
  const skuFact = body.inputFacts.find((fact) => fact.skuIds.length)!
  const correction = calls[1]![0].messages
    .filter((message) => message.role === 'user' && typeof message.content === 'string')
    .map((message) => JSON.parse(String(message.content)) as Record<string, unknown>)
    .find((message) => message.purpose === 'json-contract-correction')!
  expect(correction).toBeDefined()
  expect(String(correction.diagnostics)).toContain(common.id)
  expect(String(correction.diagnostics)).toContain(skuFact.id)
  expect(String(correction.diagnostics)).toContain('inputFactIds')
  for (const id of common.allowedInputFactIds) expect(String(correction.diagnostics)).toContain(id)
  expect(JSON.stringify(correction.schemaExample)).toContain(common.id)
  expect(calls[1]![0].messages.filter((message) => message.role === 'system')).not.toContainEqual({
    role: 'system',
    content: correction.diagnostics,
  })
  expect(f.repo.rows('sources')).toEqual(sources)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  expect(
    f.learner.humanReview.read('s', f.parentId).questions.every((question) => !question.answer),
  ).toBe(true)
}, 30000)

it('一次纠正后跨题引用仍错记为未解决，不按3次重试或自动清空错误引用放行', async () => {
  const f = await fixture(async (input) => {
    metadata(input)
    return JSON.stringify(
      wrongScope(JSON.parse(String(input.messages[1]!.content)) as AutoFillBody),
    )
  })
  const job = await settled(f.repo, f.learner.autoFillReview(f.request).jobId)
  expect(job).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 2, totalRetries: 1, autoFillIndex: 1, autoFillIssueCount: 1 },
  })
  const questions = f.learner.humanReview.read('s', f.parentId).questions
  expect(questions.find((question) => !question.skuIds.length)!.suggestion).toBeUndefined()
  expect(questions.find((question) => question.skuIds.length)!.suggestion).toMatchObject({
    decision: 'keep-unknown',
  })
  expect(questions.every((question) => !question.answer)).toBe(true)
  expect(job.checkpoint.autoFillIssues).toEqual([
    expect.objectContaining({
      questionId: questions.find((question) => !question.skuIds.length)!.id,
    }),
  ])
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
}, 30000)

it('schema已纠正一次后变成引用范围错误不重置额度，保留第二次原始返回', async () => {
  let attempts = 0
  const f = await fixture(async (input) => {
    metadata(input)
    const body = JSON.parse(String(input.messages[1]!.content)) as AutoFillBody
    if (++attempts === 1)
      return JSON.stringify({ suggestions: [{ ...keepUnknown(body).suggestions[0], text: {} }] })
    return JSON.stringify(wrongScope(body))
  })
  const job = await settled(f.repo, f.learner.autoFillReview(f.request).jobId)
  expect(job).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 2, totalRetries: 1, autoFillIndex: 1, autoFillIssueCount: 1 },
  })
  expect(attempts).toBe(2)
  const rejected = JSON.parse(
    f.repo.getMetadata(`product-learning-rejected:${job.id}:automatic:2`)!,
  ) as { response: string }
  expect(JSON.parse(rejected.response).suggestions).toHaveLength(2)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
}, 30000)

it('首批纠正后仍有引用疑点留待人工，随后批次继续处理而不冒充疑点已有答案', async () => {
  let attempts = 0
  const f = await fixture(async (input) => {
    metadata(input)
    const body = JSON.parse(String(input.messages[1]!.content)) as AutoFillBody
    return JSON.stringify(++attempts <= 2 ? wrongScope(body) : keepUnknown(body))
  }, 6)
  const job = await settled(f.repo, f.learner.autoFillReview(f.request).jobId)
  expect(job).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 3, totalRetries: 1, autoFillIndex: 2, autoFillIssueCount: 1 },
  })
  const questions = f.learner.humanReview.read('s', f.parentId).questions
  expect(questions.filter((question) => question.suggestion)).toHaveLength(5)
  expect(questions.every((question) => !question.answer)).toBe(true)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
}, 30000)

it('旧received完整响应本机重解析合格直接继续，0新提交且原历史和用量不改', async () => {
  const f = await fixture(async () => {
    throw Error('合法旧返回不得再次调用模型')
  })
  const old = await historicalReceived(f, keepUnknown)
  const usage = f.repo.getJob(old.jobId)!.checkpoint.usage
  const calls = f.model.complete.mock.calls.length
  f.learner.retryReceived('s', old.jobId)
  const result = await settled(f.repo, old.jobId)
  expect(result).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 2, totalRetries: 0, autoFillIndex: 1 },
  })
  expect(result.checkpoint.usage).toEqual(usage)
  expect(f.model.complete).toHaveBeenCalledTimes(calls)
  expect(
    f.learner.humanReview.read('s', f.parentId).questions.every((question) => question.suggestion),
  ).toBe(true)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
}, 30000)

it('旧received跨题引用不合法时显式纠正仅发1次，原响应归档且再错不追加自动循环', async () => {
  const f = await fixture(async (input) => {
    metadata(input)
    return JSON.stringify(
      wrongScope(JSON.parse(String(input.messages[1]!.content)) as AutoFillBody),
    )
  })
  const old = await historicalReceived(f, wrongScope)
  const prior = f.repo.getJob(old.jobId)!
  const calls = f.model.complete.mock.calls.length
  f.learner.retryReceived('s', old.jobId)
  const result = await settled(f.repo, old.jobId)
  expect(result).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 3, totalRetries: 0, autoFillIndex: 1, autoFillIssueCount: 1 },
  })
  expect(f.model.complete).toHaveBeenCalledTimes(calls + 1)
  const archived = JSON.parse(
    f.repo.getMetadata(`product-learning-rejected:${old.jobId}:${prior.revision}`)!,
  ) as { response: string }
  expect(archived.response).toBe(old.raw)
  expect(result.checkpoint.usage).toMatchObject({
    inputTokens: 51,
    outputTokens: 33,
    actualCalls: 3,
  })
  const common = f.learner.humanReview
    .read('s', f.parentId)
    .questions.find((question) => !question.skuIds.length)!
  expect(common.suggestion).toBeUndefined()
  expect(common.answer).toBeUndefined()
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
}, 30000)

it('显式新一轮只补齐未解决问题，继承旧合格建议且不重复请求已完成题目', async () => {
  let attempts = 0
  const f = await fixture(async (input) => {
    metadata(input)
    const body = JSON.parse(String(input.messages[1]!.content)) as AutoFillBody
    if (++attempts <= 2) return JSON.stringify(wrongScope(body))
    expect(body.questions).toHaveLength(1)
    expect(body.questions[0]!.skuIds).toEqual([])
    return JSON.stringify(keepUnknown(body))
  })
  const sources = f.repo.rows('sources')
  const firstId = f.learner.autoFillReview(f.request).jobId
  const first = await settled(f.repo, firstId)
  expect(first).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 2, totalRetries: 1, autoFillIssueCount: 1 },
  })
  const review = f.learner.humanReview.read('s', f.parentId)
  const retained = structuredClone(
    review.questions.find((question) => question.skuIds.length)!.suggestion,
  )
  expect(retained).toBeDefined()
  expect(review.questions.find((question) => !question.skuIds.length)!.suggestion).toBeUndefined()
  const next = f.learner.autoFillReview({ ...f.request, requestId: 'explicit-next-attempt' })
  expect(next.jobId).not.toBe(firstId)
  expect(await settled(f.repo, next.jobId)).toMatchObject({
    status: 'succeeded',
    checkpoint: { submittedCalls: 1, totalRetries: 0, autoFillIssueCount: 0 },
  })
  const complete = f.learner.humanReview.read('s', f.parentId)
  expect(complete.questions.find((question) => question.skuIds.length)!.suggestion).toEqual(
    retained,
  )
  expect(complete.questions.every((question) => question.suggestion && !question.answer)).toBe(true)
  expect(attempts).toBe(3)
  expect(
    f.model.complete.mock.calls.filter(
      ([input]) => input.messages[0]?.content === PRODUCT_AUTO_FILL_PROMPT,
    ),
  ).toHaveLength(3)
  expect(f.repo.getJob(next.jobId)!.payload.automaticFill).toMatchObject({
    previousSubmittedCalls: 2,
  })
  expect(f.repo.rows('sources')).toEqual(sources)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
}, 30000)
