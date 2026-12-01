// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { KnowledgeJob } from '../src/shared/contracts/knowledge'
import { imageLearningResultSchema } from '../src/shared/contracts/product-knowledge'
import { projectProductLearningProgress } from '../src/shared/knowledge/product-learning-progress'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { createKnowledgeRuntime } from '../electron/knowledge-runtime'
import { productLearningJobView } from '../electron/knowledge/product-learning-view'
import { createKnowledgePipelineCoordinator } from '../electron/knowledge/pipeline'
import {
  createProductHumanReviewService,
  humanReviewSourceFingerprint,
} from '../electron/knowledge/product-human-review'
import { productHumanReviewStateSchema } from '../src/shared/contracts/product-human-review'

/** 合成27个独立像素结果与33个来源位置，防止请求数被冒充图片/整体完成数。 */
export function progressFixture() {
  const images = Array.from({ length: 27 }, (_, index) => ({
    sourceId: `source-${index}`,
    imagePath: `images/carousel_${String(index + 1).padStart(2, '0')}.jpg`,
    skuIds: [] as string[],
    cacheKey: (index + 1).toString(16).padStart(64, '0'),
    contentHash: (index + 1).toString(16).padStart(64, '0'),
    tileAssetIds: index ? ['tile'] : ['tile-1', 'tile-2'],
  }))
  const results = images.map((image, index) =>
    imageLearningResultSchema.parse({
      schemaVersion: 1,
      id: `result-${index}`,
      cacheKey: image.cacheKey,
      contentHash: image.cacheKey,
      assetId: `asset-${index}`,
      promptVersion: 'prompt',
      preprocessingVersion: 'tiles',
      modelFingerprint: 'model',
      status: 'complete',
      finishReason: 'stop',
      rawResponse: '不应出现在安全进度DTO中',
      result: { facts: [{ text: `图片事实${index}`, kind: 'visible' }], unknowns: [] },
      createdAt: 10,
    }),
  )
  const job: KnowledgeJob = {
    id: 'job',
    kind: 'learn',
    storeId: 'shop',
    revision: 1,
    status: 'failed',
    createdAt: 1,
    updatedAt: 2,
    payload: {
      productLearning: true,
      bindingId: 'root',
      mode: 'standard',
      images,
      imageBindings: [
        ...images,
        ...images.slice(0, 6).map((image, index) => ({
          ...image,
          sourceId: `extra-${index}`,
          imagePath: `images/sku_${index}.jpg`,
          skuIds: [`sku-${index}`],
        })),
      ],
      batchInputIds: [['input-1'], ['input-2']],
      unlimitedCalls: true,
      privateInstruction: '不能泄露的内部字段',
    },
    checkpoint: {
      stage: 'fusion',
      state: 'received',
      image: { imageIndex: 27, tileIndex: 0 },
      imageResultIds: results.map((result) => result.id),
      batchIndex: 0,
      batches: [],
      submittedCalls: 40,
      totalRetries: 7,
      independentChecks: 0,
      modelElapsedMs: 1355000,
      responseOutputTokens: 4096,
    },
    progress: { completed: 33, total: null },
    error: 'length',
  }
  const currentSources = (job.payload.imageBindings as typeof images).map(
    ({ sourceId, imagePath, skuIds, contentHash }) => ({
      sourceId,
      imagePath,
      skuIds,
      contentHash,
    }),
  )
  return { job, results, currentSources }
}
it('separates 27 complete images/33 positions from failed fusion and review not reached', () => {
  const { job, results, currentSources } = progressFixture()
  const progress = projectProductLearningProgress(job, results, currentSources)!
  expect(progress.images).toMatchObject({
    total: 27,
    completed: 27,
    sourcePositionsTotal: 33,
    sourcePositionsCovered: 33,
    duplicateSourcePositions: 6,
    regionsTotal: 28,
    regionsCompleted: 28,
    current: null,
  })
  expect(progress.fusion).toEqual({ completed: 0, total: 2, current: 1, status: 'blocked' })
  expect(progress.validation).toEqual({ completed: 0, status: 'pending', passedBatches: 0 })
  expect(progress.review.status).toBe('not-ready')
  expect(progress).toMatchObject({
    submittedCalls: 40,
    totalRetries: 7,
    modelElapsedMs: 1355000,
    currentOutputTokens: 4096,
  })
  for (const forbidden of ['cacheKey', 'tileAssetIds', 'rawResponse', 'privateInstruction'])
    expect(JSON.stringify(progress)).not.toContain(forbidden)
})
it('never counts traversed partial/missing images as complete and preserves current region', () => {
  const { job, results, currentSources } = progressFixture()
  results[0]!.status = 'partial'
  results[0]!.finishReason = 'unknown'
  job.status = 'needs-confirmation'
  job.checkpoint.stage = 'image'
  job.checkpoint.image = { imageIndex: 0, tileIndex: 1 }
  const progress = projectProductLearningProgress(job, results, currentSources)!
  expect(progress.images.completed).toBe(26)
  expect(progress.images.current).toMatchObject({ imageIndex: 1, regionIndex: 2, regionCount: 2 })
  expect(progress.images.items[0]!.status).toBe('unknown')
  expect(projectProductLearningProgress(job, [], currentSources)!.images.completed).toBe(0)
})
it('does not count old complete results as a forced new run before its result is saved', () => {
  const { job, results, currentSources } = progressFixture()
  job.payload.force = true
  job.checkpoint.imageResultIds = []
  expect(projectProductLearningProgress(job, results, currentSources)!.images.completed).toBe(0)
})
it('counts a fused current batch while independent validation is still running', () => {
  const { job, results, currentSources } = progressFixture()
  job.status = 'running'
  job.checkpoint.stage = 'validation'
  job.checkpoint.content = { title: '尚待校验的真实阶段结果' }
  const progress = projectProductLearningProgress(job, results, currentSources)!
  expect(progress.fusion).toMatchObject({ completed: 1, total: 2, current: 1, status: 'running' })
  expect(progress.validation.status).toBe('running')
  expect(progress.validation.passedBatches).toBe(0)
  job.status = 'succeeded'
  job.checkpoint.draftId = 'draft'
  job.checkpoint.batches = [{}, {}]
  job.checkpoint.stage = 'done'
  expect(projectProductLearningProgress(job, results, currentSources)!.review.status).toBe(
    'pending-review',
  )
})
it.each([5, 13])(
  'keeps a rejected fifth candidate distinct from four passed batches out of %i',
  (total) => {
    const { job, results, currentSources } = progressFixture()
    job.payload.batchInputIds = Array.from({ length: total }, (_, index) => [`input-${index}`])
    job.checkpoint.stage = 'validation'
    job.checkpoint.batchIndex = 4
    job.checkpoint.batches = [{}, {}, {}, {}]
    job.checkpoint.content = { title: '第5批候选，独立校验未通过' }
    job.checkpoint.independentChecks = 7
    const progress = projectProductLearningProgress(job, results, currentSources)!
    expect(progress.fusion).toEqual({ completed: 5, current: 5, total, status: 'blocked' })
    expect(progress.validation).toEqual({ completed: 7, passedBatches: 4, status: 'blocked' })
    expect(progress.review.status).toBe('not-ready')
  },
)
it('does not infer passed batches for quick/old jobs and keeps failed global validation separate', () => {
  const { job, results, currentSources } = progressFixture()
  job.checkpoint.batches = [{}, {}]
  job.checkpoint.batchIndex = 2
  job.checkpoint.stage = 'validation'
  let progress = projectProductLearningProgress(job, results, currentSources)!
  expect(progress.fusion.current).toBeNull()
  expect(progress.validation).toMatchObject({ passedBatches: 2, status: 'blocked' })
  expect(progress.review.status).toBe('not-ready')
  job.payload.mode = 'quick'
  expect(
    projectProductLearningProgress(job, results, currentSources)?.validation.passedBatches,
  ).toBeUndefined()
  job.payload.mode = 'standard'
  delete job.checkpoint.batches
  progress = projectProductLearningProgress(job, results, currentSources)!
  expect(progress.validation.passedBatches).toBeUndefined()
})
it('does not count historical complete pixels after same-source bytes or SKU scope change', () => {
  const { job, results, currentSources } = progressFixture()
  currentSources[0]!.contentHash = 'f'.repeat(64)
  expect(projectProductLearningProgress(job, results, currentSources)!.images.completed).toBe(26)
  expect(
    projectProductLearningProgress(job, results, currentSources)!.images.items[0]!.status,
  ).toBe('stale')
  currentSources[1]!.skuIds = ['changed']
  expect(projectProductLearningProgress(job, results, currentSources)!.images.completed).toBe(25)
})
it('keeps legacy/malformed progress unknown rather than inventing a successful zero', () => {
  const { job } = progressFixture()
  job.payload = { productLearning: true }
  expect(projectProductLearningProgress(job, [])).toBeNull()
})
it.each(['fusion', 'repair', 'validation'])(
  'projects a manual batch correction at %s separately from automatic retries',
  (stage) => {
    const { job, results, currentSources } = progressFixture()
    job.checkpoint.stage = stage
    job.checkpoint.manualRegenerations = 2
    job.checkpoint.manualRegeneration = { feedback: '仅主进程保留的纠错上下文' }
    const before = structuredClone(job.checkpoint)
    const progress = projectProductLearningProgress(job, results, currentSources)!
    expect(progress).toMatchObject({
      retryTarget: 'batch',
      manualRegenerations: 2,
      totalRetries: 7,
      submittedCalls: 40,
    })
    expect(JSON.stringify(progress)).not.toContain('feedback')
    expect(job.checkpoint).toEqual(before)
  },
)
it('distinguishes image and global-check recovery without inventing a batch or resetting old counters', () => {
  const { job, results, currentSources } = progressFixture()
  job.payload.imagesOnly = true
  job.checkpoint.stage = 'image'
  expect(projectProductLearningProgress(job, results, currentSources)).toMatchObject({
    retryTarget: 'image-region',
    manualRegenerations: 0,
  })
  job.payload.imagesOnly = false
  job.checkpoint.stage = 'validation'
  job.checkpoint.batchIndex = 2
  job.checkpoint.batches = [{}, {}]
  expect(projectProductLearningProgress(job, results, currentSources)?.retryTarget).toBe('check')
  job.checkpoint.state = 'submitted'
  job.status = 'needs-confirmation'
  expect(projectProductLearningProgress(job, results, currentSources)?.retryTarget).toBeUndefined()
  job.checkpoint.manualRegenerations = -1
  expect(projectProductLearningProgress(job, results, currentSources)).toBeNull()
})
it.each(['fusion', 'repair'])(
  'offers received-result continuation only for the exact old unclear failure at %s',
  (stage) => {
    const { job, results, currentSources } = progressFixture()
    job.checkpoint.stage = stage
    job.error = '图片待核实限制未按unclear保留：旧图像待核实事实，来源和SKU范围必须保留'
    job.checkpoint.response = '既有模型正文，只可由主进程本机核验，不进入安全进度'
    const before = structuredClone(job)
    const progress = projectProductLearningProgress(job, results, currentSources)!
    expect(progress.retryTarget).toBe('received')
    expect(progress.review.status).toBe('not-ready')
    expect(JSON.stringify(progress)).not.toContain('既有模型正文')
    expect(job).toEqual(before)
  },
)
it('does not offer received reuse for unknown submissions, image-only, missing batches or other failure kinds', () => {
  const { job, results, currentSources } = progressFixture()
  job.error = '图片待核实限制未按unclear保留：旧限制'
  job.checkpoint.state = 'submitted'
  job.status = 'needs-confirmation'
  expect(projectProductLearningProgress(job, results, currentSources)?.retryTarget).toBeUndefined()
  job.status = 'failed'
  job.checkpoint.state = 'received'
  job.payload.imagesOnly = true
  expect(projectProductLearningProgress(job, results, currentSources)?.retryTarget).not.toBe(
    'received',
  )
  job.payload.imagesOnly = false
  job.checkpoint.batchIndex = 99
  expect(projectProductLearningProgress(job, results, currentSources)?.retryTarget).not.toBe(
    'received',
  )
  job.checkpoint.batchIndex = 0
  job.checkpoint.stage = 'validation'
  expect(projectProductLearningProgress(job, results, currentSources)?.retryTarget).toBe('batch')
  job.checkpoint.stage = 'fusion'
  job.error = '其他校验失败'
  expect(projectProductLearningProgress(job, results, currentSources)?.retryTarget).toBe('batch')
})
it('counts all processed batches separately from passed ones and exposes only safe human-review/ancestor counters', () => {
  const { job, results, currentSources } = progressFixture()
  job.payload.collectQuestions = true
  job.payload.previousSubmittedCalls = 19
  job.payload.humanRound = 1
  job.payload.batchInputIds = [['a'], ['b'], ['c']]
  job.checkpoint.batchIndex = 2
  job.checkpoint.batches = [{}]
  job.checkpoint.batchResults = [
    { batchIndex: 0, candidate: '私有候选' },
    { batchIndex: 1 },
    { batchIndex: 1 },
  ]
  job.checkpoint.humanReview = productHumanReviewStateSchema.parse({
    schemaVersion: 1,
    revision: 2,
    sourceFingerprint: 'snapshot',
    phase: 'collecting',
    questions: [
      {
        id: 'q',
        kind: 'unknown',
        text: '大正文不得进常驻进度',
        batchIndexes: [0],
        inputFactIds: [],
        skuIds: [],
        sourceRefs: [],
      },
    ],
    answers: [
      {
        questionId: 'q',
        decision: 'keep-unknown',
        text: '私有回答正文',
        sourceId: 'a',
        savedAt: 1,
      },
    ],
  })
  const progress = projectProductLearningProgress(job, results, currentSources)!
  expect(progress.fusion).toMatchObject({ processed: 2, completed: 2, total: 3 })
  expect(progress.validation.passedBatches).toBe(1)
  expect(progress.humanReview).toEqual({ phase: 'collecting', questionCount: 1, answeredCount: 1 })
  expect(progress).toMatchObject({ previousSubmittedCalls: 19, round: 1, submittedCalls: 40 })
  expect(JSON.stringify(progress)).not.toMatch(/大正文|私有候选|私有回答正文/)
})
it('recognizes a checkpoint-only old-job upgrade without rewriting its frozen payload or counting failed batches as passed', () => {
  const { job, results, currentSources } = progressFixture()
  delete job.payload.collectQuestions
  job.checkpoint.collectQuestions = true
  job.checkpoint.batchInputIds = Array.from({ length: 13 }, (_, index) => [`input-${index}`])
  job.checkpoint.batchIndex = 13
  job.checkpoint.batches = [{}, {}, {}, {}]
  job.checkpoint.batchResults = Array.from({ length: 13 }, (_, batchIndex) => ({
    batchIndex,
    passed: batchIndex < 4,
  }))
  job.checkpoint.stage = 'human'
  const originalPayload = structuredClone(job.payload)
  const progress = projectProductLearningProgress(job, results, currentSources)!
  expect(progress.fusion.processed).toBe(13)
  expect(progress.validation.passedBatches).toBe(4)
  expect(job.payload).toEqual(originalPayload)
  expect(job.payload).not.toHaveProperty('collectQuestions')
})

const cleanups: (() => void)[] = []
afterEach(() =>
  cleanups
    .splice(0)
    .reverse()
    .forEach((cleanup) => cleanup()),
)
it('adds current-shop image labels and progress only in readonly bridge DTOs', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'learning-progress-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'w' })
  cleanups.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '独立来源样品' })
  const root = repo.bindProduct({ canonicalId: canonical.id, storeId: 'shop', productId: 'p' })
  const other = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 'other',
    productId: 'other-p',
  })
  const asset = repo.addAsset(Buffer.from('synthetic-image'), {
    name: 'carousel_01.png',
    mimeType: 'image/png',
  })
  let ownSourceId = ''
  for (const owner of [root, other]) {
    const source = repo.saveSource({
      kind: 'platform',
      storeId: owner.storeId,
      bindingId: owner.id,
      label: '平台商品图片学习资料：carousel:1:',
      assetIds: [asset.id],
      text: JSON.stringify({
        image: {
          assetId: asset.id,
          image_path: 'images/carousel_01.png',
          download_status: 'saved',
        },
      }),
    })
    if (owner === root) ownSourceId = source.id
  }
  const result = repo.productPacks.imageResults.put(
    imageLearningResultSchema.parse({
      schemaVersion: 1,
      id: 'pixels',
      cacheKey: asset.sha256,
      contentHash: asset.sha256,
      assetId: asset.id,
      promptVersion: 'prompt',
      preprocessingVersion: 'tiles',
      modelFingerprint: 'model',
      status: 'complete',
      finishReason: 'stop',
      rawResponse: '{}',
      result: { facts: [], unknowns: [] },
      createdAt: 1,
    }),
  )
  const planImage = {
    sourceId: ownSourceId,
    imagePath: 'images/carousel_01.png',
    skuIds: [],
    cacheKey: asset.sha256,
    contentHash: asset.sha256,
    tileAssetIds: ['tile'],
  }
  const job = repo.createJob({
    kind: 'learn',
    storeId: 'shop',
    payload: {
      productLearning: true,
      bindingId: root.id,
      mode: 'standard',
      images: [planImage],
      imageBindings: [planImage],
      batchInputIds: [],
      inputs: [
        {
          id: 'manual-input',
          text: '正文旁路：人工回答',
          evidence: [{ note: '正文旁路：回答证据' }],
        },
      ],
      completionContexts: {
        '0': { previousCandidate: '正文旁路：旧候选', feedback: ['正文旁路：纠错意见'] },
      },
      resolvedUnknowns: [{ text: '正文旁路：已答未知原文' }],
    },
  })
  const reviewState = productHumanReviewStateSchema.parse({
    schemaVersion: 1,
    revision: 2,
    sourceFingerprint: humanReviewSourceFingerprint(job),
    phase: 'awaiting-answers',
    questions: [
      {
        id: 'question',
        kind: 'unknown',
        text: '只在按需接口读取的问题正文',
        batchIndexes: [0],
        inputFactIds: [],
        skuIds: [],
        sourceRefs: [],
      },
    ],
    answers: [
      {
        questionId: 'question',
        decision: 'keep-unknown',
        text: '只在按需接口读取的回答正文',
        sourceId: 'answer-source',
        savedAt: 1,
      },
    ],
  })
  repo.updateJob(job.id, {
    expectedRevision: job.revision,
    status: 'paused',
    checkpoint: {
      stage: 'human',
      state: 'ready',
      batchIndex: 1,
      batchInputIds: [['input']],
      batches: [],
      batchResults: [{ batchIndex: 0, candidate: '不能进常驻DTO的候选正文' }],
      humanReview: reviewState,
      response: '正文旁路：旧模型原响应',
      content: { title: '正文旁路：当前候选' },
      manualRegeneration: {
        feedback: ['正文旁路：本轮意见'],
        previousCandidate: '正文旁路：上个候选',
      },
      image: { imageIndex: 1, tileIndex: 0, responses: ['正文旁路：图像原响应'] },
      imageResultIds: [result.id],
    },
  })
  const runtime = createKnowledgeRuntime({
    repository: repo,
    workspaceId: 'w',
    assertActive() {},
    changed() {},
    stores: () => [{ id: 'shop', storeName: '本店', platform: 'pdd-web' }],
  })
  cleanups.push(() => runtime.dispose())
  const review = createProductHumanReviewService({
    repository: repo,
    jobFor(storeId, jobId) {
      const current = repo.getJob(jobId)
      if (!current || current.storeId !== storeId) throw Error('任务不属于本店')
      return current
    },
    validate() {},
    changed() {},
  })
  const coordinator = createKnowledgePipelineCoordinator()
  coordinator.register({
    handles: (input) => input.action === 'product-review-read',
    async request(input) {
      if (input.action !== 'product-review-read') throw Error('只测试按需读取')
      return review.read(input.storeId, input.jobId)
    },
    async capabilities() {
      return {}
    },
    removeStore() {},
    dispose() {},
  })
  runtime.setPipeline(coordinator)
  const before = repo.revision
  const images = (await runtime.request({
    workspaceId: 'w',
    operation: 'product-package',
    input: { action: 'images', storeId: 'shop', bindingId: root.id },
  })) as { id: string; displaySources: { sourceId: string; imagePath: string }[] }[]
  expect(images[0]!.displaySources).toHaveLength(1)
  expect(images[0]!.displaySources[0]!.imagePath).toBe('images/carousel_01.png')
  expect(repo.productPacks.imageResults.get(result.cacheKey)).not.toHaveProperty('displaySources')
  const page = (await runtime.request({
    workspaceId: 'w',
    operation: 'query',
    query: { type: 'jobs', page: { storeId: 'shop' } },
  })) as { items: KnowledgeJob[] }
  expect(page.items[0]!.productLearningProgress?.images.completed).toBe(1)
  expect(page.items[0]!.checkpoint).not.toHaveProperty('humanReview')
  expect(page.items[0]!.checkpoint).not.toHaveProperty('batchResults')
  const publicJob = page.items.find((item) => item.id === job.id)!
  expect(
    JSON.stringify({ payload: publicJob.payload, checkpoint: publicJob.checkpoint }),
  ).not.toContain('正文旁路')
  expect(publicJob.checkpoint).not.toHaveProperty('content')
  expect(publicJob.checkpoint).not.toHaveProperty('batches')
  expect(publicJob.payload).not.toHaveProperty('inputs')
  expect(publicJob.payload).not.toHaveProperty('completionContexts')
  expect(publicJob.checkpoint.imageResultIds).toEqual([result.id])
  expect(publicJob.payload.images).toEqual([planImage])
  expect(repo.getJob(job.id)!.checkpoint.response).toBe('正文旁路：旧模型原响应')
  expect(repo.getJob(job.id)!.payload).toHaveProperty('inputs')
  // 这次仅收紧新集中/补全路径，未启用流程的旧任务正文兼容字段保持原样。
  const legacy = structuredClone(repo.getJob(job.id)!)
  delete legacy.checkpoint.humanReview
  const legacyView = productLearningJobView(repo, legacy)
  expect(legacyView.payload.inputs).toEqual(legacy.payload.inputs)
  expect(legacyView.checkpoint.content).toEqual(legacy.checkpoint.content)
  expect(legacyView.checkpoint.batches).toEqual(legacy.checkpoint.batches)
  expect(page.items[0]!.productLearningProgress?.humanReview).toMatchObject({
    questionCount: 1,
    answeredCount: 1,
  })
  const requested = await runtime.request({
    workspaceId: 'w',
    operation: 'pipeline',
    input: { action: 'product-review-read', storeId: 'shop', jobId: job.id },
  })
  expect(requested).toMatchObject({
    questions: [
      { text: '只在按需接口读取的问题正文', answer: { text: '只在按需接口读取的回答正文' } },
    ],
  })
  expect(repo.getJob(job.id)!.checkpoint).toHaveProperty('humanReview.questions')
  expect(repo.getJob(job.id)).not.toHaveProperty('productLearningProgress')
  expect(repo.revision).toBe(before)
})
