// @vitest-environment node
import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
  waitForKnowledgeJob,
} from './helpers/knowledge-harness'
import { rmSync } from 'node:fs'

import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { createKnowledgeLearner } from '../electron/knowledge/learning'
import { createCollectorMaterials } from '../electron/knowledge/collector-materials'
import { estimateContextTokens } from '../electron/context-compression'
import type { KnowledgeModelPort } from '../electron/knowledge-runtime'
const cleanup: (() => void)[] = []
afterEach(() => disposeKnowledgeResources(cleanup))
function setup(
  complete: KnowledgeModelPort['complete'],
  ocrText?: Parameters<typeof createKnowledgeLearner>[0]['ocrText'],
  minimumIntervalMs = 0,
  modelOverrides: Partial<KnowledgeModelPort> = {},
) {
  const directory = createKnowledgeTestDirectory('knowledge-learn-')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'w' })
  cleanup.push(() => repo.dispose())
  const c = repo.saveCanonical({ title: 'A' })
  const b = repo.bindProduct({ canonicalId: c.id, storeId: 's', productId: '1' })
  const learner = createKnowledgeLearner({
    repository: repo,
    getStore: (id) => (id === b.storeId ? { platform: 'pdd-web' } : undefined),
    assertActive() {},
    changed() {},
    model: {
      complete,
      vision: () => ({ supported: true, maxImages: 4, reason: '' }),
      minimumIntervalMs: () => minimumIntervalMs,
      ...modelOverrides,
    },
    ocrText,
  })
  cleanup.push(() => learner.dispose())
  return { repo, b, learner }
}
it('combines the complete local PDD image description from each ordered request range', async () => {
  const ranges: number[][] = []
  const imagePath = 'images/long.png'
  const { repo, b, learner } = setup(async ({ messages }) => {
    const content = messages[1]!.content
    if (!Array.isArray(content) || content[0]?.type !== 'text')
      throw Error('missing image metadata')
    const group = JSON.parse(content[0].text)
    ranges.push([
      group.tile,
      group.endTile,
      content.filter((part) => part.type === 'image_url').length,
    ])
    return JSON.stringify({
      image_path: imagePath,
      description: group.tile === 1 ? '上部' : '下部',
    })
  })
  const png = createCanvas(30, 5800).toBuffer('image/png')
  const asset = repo.addAsset(png, { name: 'long.png', mimeType: 'image/png' }, 's')
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'platform',
    label: '平台商品图片学习资料：detail:1:',
    text: JSON.stringify({
      productId: '1',
      image: { image_path: imagePath, assetId: asset.id, download_status: 'saved' },
    }),
    assetIds: [asset.id],
    locator: { image: 1, imageAssetId: asset.id },
  })
  const estimate = await learner.estimate('s', [b.id], [source.id])
  expect(estimate.message).toContain('预计2次')
  const { jobId } = await learner.start('s', [b.id], [source.id], estimate.estimateId)
  await vi.waitFor(() => expect(repo.getJob(jobId)?.status).toBe('succeeded'), { timeout: 10000 })
  expect(repo.getJob(jobId)?.progress).toEqual({ completed: 2, total: 2 })
  expect(ranges).toEqual([
    [1, 4, 4],
    [5, 5, 1],
  ])
  expect(repo.listEntries({ storeId: 's' }).items.map((e) => e.draft.answer)).toEqual([
    '上部\n下部',
  ])
})
it('pins managed learning metadata and budgets, and rejects changed policy before a paid submission', async () => {
  let calls = 0
  let version = 2
  const { repo, b, learner } = setup(
    async (input) => {
      calls++
      expect(input).toMatchObject({
        purpose: 'learning',
        policyVersion: 2,
        learningSource: 'pdd_detail_text',
        maxTokens: 2048,
      })
      return '{"candidates":[]}'
    },
    undefined,
    0,
    {
      learningPolicy: async () => ({
        version,
        maxCallsPerProduct: 20,
        maxOutputTokens: 2048,
        visionEnabled: true,
        allowedSources: ['pdd_detail_text', 'pdd_detail_image'],
      }),
    },
  )
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '资料',
    text: '型号50mm',
  })
  const estimate = await learner.estimate('s', [b.id], [source.id])
  expect(estimate.message).toContain('输出≤2048')
  expect(calls).toBe(0)
  const started = await learner.start('s', [b.id], [source.id], estimate.estimateId)
  expect((await settled(repo, started.jobId)).status).toBe('succeeded')
  const next = await learner.estimate('s', [b.id], [source.id])
  version = 3
  await expect(learner.start('s', [b.id], [source.id], next.estimateId)).rejects.toThrow(
    '策略已变化',
  )
  expect(calls).toBe(1)
})
it('uses the managed per-product budget and blocks overflow before creating a paid learning job', async () => {
  const complete = vi.fn(async () => '{"candidates":[]}')
  let maxCallsPerProduct = 40
  const { repo, b, learner } = setup(complete, undefined, 0, {
    learningPolicy: async () => ({
      version: 2,
      maxCallsPerProduct,
      maxOutputTokens: 4096,
      visionEnabled: true,
      allowedSources: ['pdd_detail_text'],
    }),
  })
  const ids = Array.from({ length: 41 }, (_, index) => {
    const text = `商品资料 ${index + 1}`
    const source = repo.saveSource({
      storeId: 's',
      bindingId: b.id,
      kind: 'document',
      label: text,
      text,
    })
    return source.id
  })
  expect((await learner.estimate('s', [b.id], ids.slice(0, 33))).message).toContain('预计33次')
  expect((await learner.estimate('s', [b.id], ids.slice(0, 40))).message).toContain('预计40次')
  await expect(learner.estimate('s', [b.id], ids)).rejects.toThrow('40次调用上限')
  maxCallsPerProduct = 20
  await expect(learner.estimate('s', [b.id], ids.slice(0, 33))).rejects.toThrow('20次调用上限')
  expect(complete).not.toHaveBeenCalled()
  expect(repo.listJobs({ storeId: 's' }).total).toBe(0)
})
it('keeps completed steps after an explicit managed rate rejection and resumes under a wider budget', async () => {
  let maxCallsPerProduct = 20
  const rateLimit = (status: number | null) =>
    Object.assign(Error('learning_rate_limited_unbilled'), {
      code: 'learning_rate_limited_unbilled',
      knowledgeLearningNotCharged: true,
      status,
    })
  const complete = vi.fn<KnowledgeModelPort['complete']>(async () => '{"candidates":[]}')
  complete
    .mockResolvedValueOnce('{"candidates":[]}')
    .mockRejectedValueOnce(rateLimit(429))
    .mockRejectedValueOnce(rateLimit(null))
  const { repo, b, learner } = setup(complete, undefined, 0, {
    learningPolicy: async () => ({
      version: 2,
      maxCallsPerProduct,
      maxOutputTokens: 4096,
      visionEnabled: true,
      allowedSources: ['pdd_detail_text'],
    }),
  })
  const sourceIds = ['第一段', '第二段'].map(
    (text) =>
      repo.saveSource({ storeId: 's', bindingId: b.id, kind: 'document', label: text, text }).id,
  )
  const estimate = await learner.estimate('s', [b.id], sourceIds)
  const { jobId } = await learner.start('s', [b.id], sourceIds, estimate.estimateId)
  expect(await settled(repo, jobId)).toMatchObject({
    status: 'paused',
    progress: { completed: 1, total: 2 },
    checkpoint: { state: 'ready', index: 1 },
  })
  expect(complete).toHaveBeenCalledTimes(2)

  maxCallsPerProduct = 1
  await learner.resume('s', jobId)
  expect(await settled(repo, jobId)).toMatchObject({
    status: 'failed',
    progress: { completed: 1, total: 2 },
  })
  expect(complete).toHaveBeenCalledTimes(2)

  maxCallsPerProduct = 40
  await learner.resume('s', jobId)
  expect(await settled(repo, jobId)).toMatchObject({
    status: 'paused',
    progress: { completed: 1, total: 2 },
    checkpoint: { state: 'ready', index: 1 },
  })
  expect(complete).toHaveBeenCalledTimes(3)

  await learner.resume('s', jobId)
  expect(await settled(repo, jobId)).toMatchObject({
    status: 'succeeded',
    progress: { completed: 2, total: 2 },
  })
  expect(complete).toHaveBeenCalledTimes(4)
  expect(complete.mock.calls[3]?.[0].messages).toEqual(complete.mock.calls[1]?.[0].messages)
})
it('learns stored list thumbnails as product-local image evidence without importing raw list fields', async () => {
  let calls = 0
  const { repo, b, learner } = setup(async (input) => {
    calls++
    const content = input.messages[1]!.content
    if (typeof content === 'string') throw Error('Expected image content')
    expect(content.some((part) => part.type === 'image_url')).toBe(true)
    expect(JSON.stringify(input.messages)).not.toContain('RAW_LIST_PRICE_AND_STOCK')
    expect(JSON.stringify(input.messages)).not.toContain('RAW_CAPTURE_NOT_MODEL')
    const metadataPart = content.find((part) => part.type === 'text')
    if (metadataPart?.type !== 'text') throw Error('Expected image metadata')
    const metadata = JSON.parse(metadataPart.text) as {
      sourceId: string
      images: { imageAssetId: string; locator: { image: number; tile: number } }[]
    }
    const image = metadata.images[0]!
    return JSON.stringify({
      candidates: [
        {
          question: '长度',
          answer: '50 mm',
          sourceId: metadata.sourceId,
          field: 'fact',
          evidence: { kind: 'image-text', ...image, quote: '50 mm' },
        },
      ],
    })
  })
  const canvas = createCanvas(100, 40)
  canvas.getContext('2d').fillText('50 mm', 2, 20)
  const asset = repo.addAsset(canvas.toBuffer('image/png'), {
    name: '缩略图',
    mimeType: 'image/png',
  })
  const thumbnailUrl = 'https://img.pddpic.com/product.png'
  createCollectorMaterials(repo).writeList(
    's',
    {
      id: b.productId,
      title: '商品',
      description: 'RAW_LIST_PRICE_AND_STOCK',
      specifications: '',
      thumbnailUrl,
      sourceUrl: 'https://mms.pinduoduo.com/goods/goods_list',
    },
    1000,
    { scope: 'RAW_CAPTURE_NOT_MODEL', pageCursor: null },
    [{ url: thumbnailUrl, assetId: asset.id }],
  )
  const source = repo.listSources({ bindingId: b.id })[0]!
  expect(source.label).toBe('平台目录快照')
  const estimate = await learner.estimate('s', [b.id], [source.id])
  expect(estimate.images).toBe(1)
  expect(estimate.characters).toBe(0)
  expect(estimate.message).toContain('仅学习已保存的商品列表缩略图')
  expect(calls).toBe(0)
  expect(repo.listJobs({ storeId: 's' }).total).toBe(0)
  const { jobId } = await learner.start('s', [b.id], [source.id], estimate.estimateId)
  const job = await settled(repo, jobId)
  expect(job.status).toBe('succeeded')
  expect(job.error).toContain('缩略图')
  expect(calls).toBe(1)
  expect(repo.listEntries({ storeId: 's' }).items[0]).toMatchObject({
    approved: null,
    draft: {
      scope: { kind: 'binding', bindingId: b.id },
      answer: '50 mm',
      sourceRefs: [{ sourceId: source.id, revision: source.revision }],
    },
  })
})
it('explains how to supply material when a catalog has only a URL and no image bytes', async () => {
  let calls = 0
  const { repo, b, learner } = setup(async () => {
    calls++
    return '{"candidates":[]}'
  })
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'platform',
    label: '平台目录快照',
    text: '{"thumbnailUrl":"https://img.pddpic.com/missing.png","price":"777"}',
    assetIds: [],
  })
  await expect(learner.estimate('s', [b.id], [source.id])).rejects.toThrow('请补充商品资料文件')
  expect(calls).toBe(0)
  const raw = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'platform',
    label: '平台完整原始快照',
    text: 'RAW_LIST_PRICE_AND_STOCK',
  })
  await expect(learner.estimate('s', [b.id], [raw.id])).rejects.toThrow('没有可学习资料')
})
it('adds cached OCR as untrusted context alongside actual image pixels without changing the system rules', async () => {
  let calls = 0
  const { repo, b, learner } = setup(
    async (input) => {
      calls++
      const content = input.messages[1]!.content
      expect(Array.isArray(content)).toBe(true)
      if (typeof content === 'string') throw Error('pixels missing')
      expect(
        content.some(
          (p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/png;base64,'),
        ),
      ).toBe(true)
      const metadata = content.find((p) => p.type === 'text')
      expect(metadata?.type === 'text' ? metadata.text : '').toContain('50 mm')
      expect(String(input.messages[0]!.content)).not.toContain('OCR测试文字')
      expect(String(input.messages[0]!.content)).toContain('最多1条')
      expect(String(input.messages[0]!.content)).toContain('"evidence":{"kind":"image-text"')
      expect(estimateContextTokens(input.messages)).toBeLessThanOrEqual(8192)
      return '{"candidates":[]}'
    },
    () => ({ text: '50 mm；OCR测试文字' }),
  )
  const canvas = createCanvas(100, 40),
    a = repo.addAsset(canvas.toBuffer('image/png'), { name: 'image', mimeType: 'image/png' })
  const s = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'image',
    label: '参数图',
    text: '',
    assetIds: [a.id],
  })
  const e = await learner.estimate('s', [b.id], [s.id])
  const j = await learner.start('s', [b.id], [s.id], e.estimateId)
  expect((await settled(repo, j.jobId)).status).toBe('succeeded')
  expect(calls).toBe(1)
  expect(repo.listEntries({ storeId: 's' }).total).toBe(0)
})
async function settled(repo: ReturnType<typeof createKnowledgeRepository>, id: string) {
  return waitForKnowledgeJob((jobId) => repo.getJob(jobId), id, { attempts: 100, intervalMs: 10 })
}
function legacyPlan(repo: ReturnType<typeof createKnowledgeRepository>, estimateId: string) {
  const key = `learning-estimate:${estimateId}`
  const plan = JSON.parse(repo.getMetadata(key)!) as Record<string, unknown>
  delete plan.version
  repo.setMetadata(key, JSON.stringify(plan))
  return plan
}
it('preflights a managed learning call and marks submitted only inside the typed send', async () => {
  let sourceId = ''
  let jobId = ''
  let checkpointAtSubmit = ''
  const prepareLearning = vi.fn(async () => ({
    maxTokens: 2048,
    maxCallsPerProduct: 20,
  }))
  const { repo, b, learner } = setup(
    async (input) => {
      const learning = (
        input as {
          learning?: {
            sourceId: string
            withImages: boolean
            beforeSubmit(approval: { maxTokens: number; maxCallsPerProduct: number }): void
          }
        }
      ).learning
      expect(learning).toMatchObject({ sourceId, withImages: false })
      learning!.beforeSubmit({ maxTokens: 2048, maxCallsPerProduct: 20 })
      checkpointAtSubmit = String(repo.getJob(jobId)?.checkpoint.state ?? '')
      return '{"candidates":[]}'
    },
    undefined,
    0,
    { prepareLearning },
  )
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'platform',
    label: '平台静态资料',
    text: '纯棉',
    locator: { url: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=1' },
  })
  sourceId = source.id
  const estimate = await learner.estimate('s', [b.id], [source.id])
  jobId = (await learner.start('s', [b.id], [source.id], estimate.estimateId)).jobId
  const result = await settled(repo, jobId)
  expect(result.status).toBe('succeeded')
  expect(prepareLearning).toHaveBeenCalledWith(
    expect.objectContaining({ sourceId, withImages: false }),
  )
  expect(checkpointAtSubmit).toBe('submitted')
})
it('keeps old local Key estimates startable without the managed plan version', async () => {
  const { repo, b, learner } = setup(async () => '{"candidates":[]}')
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '旧本机资料',
    text: '纯棉',
  })
  const estimate = await learner.estimate('s', [b.id], [source.id])
  legacyPlan(repo, estimate.estimateId)
  const { jobId } = await learner.start('s', [b.id], [source.id], estimate.estimateId)
  expect((await settled(repo, jobId)).status).toBe('succeeded')
})

it('continues an old local paused plan and preserves submitted retry/skip gating', async () => {
  let calls = 0
  const { repo, b, learner } = setup(async () => {
    calls++
    return '{"candidates":[]}'
  })
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '旧本机暂停',
    text: '纯棉',
  })
  const estimate = await learner.estimate('s', [b.id], [source.id])
  const plan = legacyPlan(repo, estimate.estimateId)
  const paused = repo.createJob({ kind: 'learn', storeId: 's', payload: plan })
  repo.updateJob(paused.id, {
    expectedRevision: paused.revision,
    status: 'paused',
    checkpoint: { index: 0, state: 'ready', skipped: 0, entryIds: [] },
  })
  await learner.resume('s', paused.id)
  expect((await settled(repo, paused.id)).status).toBe('succeeded')
  const received = repo.createJob({ kind: 'learn', storeId: 's', payload: plan })
  repo.updateJob(received.id, {
    expectedRevision: received.revision,
    status: 'failed',
    checkpoint: {
      index: 0,
      state: 'received',
      response: 'truncated',
      skipped: 0,
      entryIds: [],
    },
    error: 'truncated',
  })
  await learner.retryReceived('s', received.id)
  expect((await settled(repo, received.id)).status).toBe('succeeded')

  const submitted = repo.createJob({ kind: 'learn', storeId: 's', payload: plan })
  repo.updateJob(submitted.id, {
    expectedRevision: submitted.revision,
    status: 'needs-confirmation',
    checkpoint: { index: 0, state: 'submitted', skipped: 0, entryIds: [] },
  })
  await expect(learner.resume('s', submitted.id)).rejects.toThrow(/不确定/)
  await learner.resolveUncertain('s', submitted.id, 'skip')
  expect((await settled(repo, submitted.id)).status).toBe('succeeded')
  expect(calls).toBe(2)
})

it('paces requests before submission and cancels an unpaid wait without another model call', async () => {
  vi.useFakeTimers()
  try {
    let calls = 0
    const { repo, b, learner } = setup(
      async () => {
        calls++
        return '{"candidates":[]}'
      },
      undefined,
      5000,
    )
    const sources = ['一', '二'].map((text) =>
      repo.saveSource({ storeId: 's', bindingId: b.id, kind: 'document', label: text, text }),
    )
    const ids = sources.map((s) => s.id),
      e = await learner.estimate('s', [b.id], ids),
      j = await learner.start('s', [b.id], ids, e.estimateId)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(1)
    expect(repo.getJob(j.jobId)?.checkpoint.state).toBe('ready')
    await vi.advanceTimersByTimeAsync(4990)
    expect(calls).toBe(1)
    learner.pause('s', j.jobId)
    await vi.advanceTimersByTimeAsync(20)
    expect(calls).toBe(1)
    expect(repo.getJob(j.jobId)?.status).toBe('paused')
  } finally {
    vi.useRealTimers()
  }
})
it('retries only a received failed fragment, preserving its response and earlier successful calls', async () => {
  let calls = 0
  const { repo, b, learner } = setup(async () => {
    calls++
    return calls === 2 || calls === 3 ? 'truncated' : '{"candidates":[]}'
  })
  const ids = ['一', '二'].map(
    (text) =>
      repo.saveSource({ storeId: 's', bindingId: b.id, kind: 'document', label: text, text }).id,
  )
  const e = await learner.estimate('s', [b.id], ids),
    j = await learner.start('s', [b.id], ids, e.estimateId)
  const failed = await settled(repo, j.jobId)
  expect(failed.progress.completed).toBe(1)
  expect(failed.error).toContain('自动重试后')
  expect(calls).toBe(3)
  await learner.retryReceived('s', j.jobId)
  expect(
    JSON.parse(repo.getMetadata(`learning-rejected-response:${j.jobId}:1:${failed.revision}`)!),
  ).toEqual({ response: 'truncated', error: failed.error })
  expect((await settled(repo, j.jobId)).status).toBe('succeeded')
  expect(calls).toBe(4)
  await expect(learner.retryReceived('s', j.jobId)).rejects.toThrow()
  const foreign = repo.createJob({ kind: 'learn', storeId: 'other', payload: {} })
  await expect(learner.retryReceived('s', foreign.id)).rejects.toThrow('本店')
})
it.each(['failed', 'cancelled', 'succeeded'] as const)(
  'rejects received-fragment regeneration for %s without a received failed result',
  async (status) => {
    let calls = 0
    const { repo, learner } = setup(async () => {
      calls++
      return '{"candidates":[]}'
    })
    const j = repo.createJob({ kind: 'learn', storeId: 's', payload: {} })
    const job = repo.updateJob(j.id, {
      expectedRevision: j.revision,
      status,
      checkpoint: { state: status === 'failed' ? 'submitted' : 'received', response: '{}' },
    })
    await expect(learner.retryReceived('s', j.id)).rejects.toThrow()
    expect(calls).toBe(0)
    expect(repo.getJob(j.id)).toEqual(job)
  },
)
it('accepts a single complete JSON code fence while rejecting surrounding prose', async () => {
  for (const [response, status] of [
    ['[]', 'succeeded'],
    ['```json\n{"candidates":[]}\n```', 'succeeded'],
    ['说明\n```json\n{"candidates":[]}\n```', 'failed'],
  ]) {
    const { repo, b, learner } = setup(async () => response!)
    const s = repo.saveSource({
      storeId: 's',
      bindingId: b.id,
      kind: 'document',
      label: '资料',
      text: '纯棉',
    })
    const e = await learner.estimate('s', [b.id], [s.id])
    const j = await learner.start('s', [b.id], [s.id], e.estimateId)
    expect((await settled(repo, j.jobId)).status).toBe(status)
  }
})
it('keeps grounded candidates and reports rejected evidence without saving invented answers', async () => {
  let sourceId = ''
  const { repo, b, learner } = setup(async () =>
    JSON.stringify({
      candidates: [
        { sourceId, question: '材质', answer: '纯棉', evidence: '纯棉', field: 'fact' },
        { sourceId, question: '规格', answer: '大号、小号', evidence: '大号、小号', field: 'fact' },
      ],
    }),
  )
  sourceId = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '原料',
    text: '纯棉；大号；小号',
  }).id
  const e = await learner.estimate('s', [b.id], [sourceId])
  const j = await learner.start('s', [b.id], [sourceId], e.estimateId)
  const result = await settled(repo, j.jobId)
  expect(result.status).toBe('succeeded')
  expect(result.error).toContain('1条无有效依据')
  expect(repo.listEntries({ storeId: 's' }).items.map((x) => x.draft.answer)).toEqual(['纯棉'])
})
it('requires an unchanged estimate and chunks every source within actual token budget', async () => {
  const requests: number[] = []
  const { repo, b, learner } = setup(async (input) => {
    requests.push(estimateContextTokens(input.messages))
    return '{"candidates":[]}'
  })
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '长资料',
    text: '纯棉50毫米\n'.repeat(5000),
  })
  await expect(learner.start('s', [b.id], [source.id], 'bad')).rejects.toThrow()
  const estimate = await learner.estimate('s', [b.id], [source.id])
  expect(estimate.estimatedTokens).toBeGreaterThan(10000)
  const { jobId } = await learner.start('s', [b.id], [source.id], estimate.estimateId)
  const job = await settled(repo, jobId)
  expect(job.status).toBe('succeeded')
  expect(requests.length).toBeGreaterThan(1)
  expect(Math.max(...requests)).toBeLessThanOrEqual(8192)
  expect(job.progress.completed).toBe(job.progress.total)
})
it('persists uncertain paid calls, bare resume refuses replay and explicit skip continues', async () => {
  let calls = 0
  const { repo, b, learner } = setup(async () => {
    calls++
    throw Error('connection lost after submission')
  })
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '资料',
    text: '纯棉',
  })
  const estimate = await learner.estimate('s', [b.id], [source.id])
  const { jobId } = await learner.start('s', [b.id], [source.id], estimate.estimateId)
  expect((await settled(repo, jobId)).status).toBe('needs-confirmation')
  await expect(learner.resume('s', jobId)).rejects.toThrow(/不确定/)
  expect(calls).toBe(1)
  await learner.resolveUncertain('s', jobId, 'skip')
  expect((await settled(repo, jobId)).status).toBe('succeeded')
  expect(calls).toBe(1)
})
it('saves grounded chat candidates to store drafts and rejects invented source IDs', async () => {
  let sourceId = ''
  const { repo, learner } = setup(async () =>
    JSON.stringify({
      candidates: [
        { question: '发货?', answer: '两天发货', evidence: '两天发货', sourceId, field: 'fact' },
      ],
    }),
  )
  const source = repo.saveSource({
    storeId: 's',
    kind: 'chat',
    label: '归档',
    text: '客服：两天发货',
    locator: { messageId: 'm1' },
  })
  sourceId = source.id
  const estimate = await learner.estimate('s', [], [source.id])
  const { jobId } = await learner.start('s', [], [source.id], estimate.estimateId)
  expect((await settled(repo, jobId)).status).toBe('succeeded')
  const entry = repo.listEntries({ storeId: 's' }).items[0]!
  expect(entry.draft.scope).toEqual({ kind: 'store', storeId: 's' })
  expect(entry.approved).toBeNull()
  expect(entry.draft.sourceRefs).toEqual([{ sourceId, revision: 1 }])
  sourceId = 'foreign'
  const second = await learner.estimate('s', [], [source.id])
  const run = await learner.start('s', [], [source.id], second.estimateId)
  expect((await settled(repo, run.jobId)).status).toBe('failed')
  expect(repo.listEntries({ storeId: 's' }).total).toBe(1)
})
it('keeps a submitted call uncertain across SQLite reopen and never writes a late result after disposal', async () => {
  let release!: (value: string) => void
  const { repo, b, learner } = setup(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '资料',
    text: '纯棉',
  })
  const estimate = await learner.estimate('s', [b.id], [source.id])
  const { jobId } = await learner.start('s', [b.id], [source.id], estimate.estimateId)
  for (let i = 0; i < 50 && !release; i++) await new Promise((r) => setTimeout(r, 5))
  expect(repo.getJob(jobId)?.checkpoint.state).toBe('submitted')
  learner.dispose()
  const directory = repo.directory
  repo.dispose()
  const reopened = createKnowledgeRepository({ directory, workspaceId: 'new' })
  cleanup.push(() => reopened.dispose())
  const restarted = createKnowledgeLearner({
    repository: reopened,
    assertActive() {},
    changed() {},
    model: {
      vision: () => ({ supported: true, maxImages: 4, reason: '' }),
      complete: async () => {
        throw Error('must not replay')
      },
    },
  })
  cleanup.push(() => restarted.dispose())
  expect(reopened.getJob(jobId)?.status).toBe('needs-confirmation')
  await expect(restarted.resume('s', jobId)).rejects.toThrow(/不确定/)
  release(
    JSON.stringify({
      candidates: [
        { question: '材质', answer: '纯棉', evidence: '纯棉', sourceId: source.id, field: 'fact' },
      ],
    }),
  )
  await new Promise((r) => setTimeout(r, 10))
  expect(reopened.listEntries({ storeId: 's' }).total).toBe(0)
})
it('pins model capabilities and source revisions before paid start', async () => {
  const { repo, b, learner } = setup(async () => {
    throw Error('must not call')
  })
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '资料',
    text: '纯棉',
  })
  const estimate = await learner.estimate('s', [b.id], [source.id])
  repo.saveSource({
    id: source.id,
    expectedRevision: 1,
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '资料',
    text: '羊毛',
  })
  await expect(learner.start('s', [b.id], [source.id], estimate.estimateId)).rejects.toThrow(/变化/)
  expect(repo.listJobs().total).toBe(0)
})
it('uses capture-time expiry for dynamic SKU drafts and excludes raw platform price from shared facts', async () => {
  let sourceId = ''
  const { repo, b, learner } = setup(async () =>
    JSON.stringify({
      candidates: [
        { question: '价格', answer: '19.90', evidence: '19.90', sourceId, field: 'price' },
      ],
    }),
  )
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'platform',
    label: '平台动态快照',
    text: JSON.stringify({ price: '19.90', capturedAt: 1000 }),
  })
  sourceId = source.id
  repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'platform',
    label: '平台完整原始快照',
    text: '19.90',
  })
  const estimate = await learner.estimate(
    's',
    [b.id],
    repo.listSources().map((s) => s.id),
  )
  const { jobId } = await learner.start(
    's',
    [b.id],
    repo.listSources().map((s) => s.id),
    estimate.estimateId,
  )
  expect((await settled(repo, jobId)).status).toBe('succeeded')
  const draft = repo.listEntries({ storeId: 's' }).items[0]!.draft
  expect(draft.scope).toEqual({ kind: 'binding', bindingId: b.id })
  expect(draft.expiresAt).toBe(3601000)
  expect(() =>
    repo.publish({
      entryId: draft.id,
      expectedDraftRevision: draft.revision,
      expectedSourceRevisions: { [source.id]: 1 },
    }),
  ).toThrow(/过期/)
})
it('reuses received responses on manual continuation after a write failure, without another paid call', async () => {
  let calls = 0,
    sourceId = ''
  const { repo, b, learner } = setup(async () => {
    calls++
    return JSON.stringify({
      candidates: [{ sourceId, question: '材质', answer: '纯棉', evidence: '纯棉', field: 'fact' }],
    })
  })
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '资料',
    text: '纯棉',
  })
  sourceId = source.id
  const save = repo.saveDraft.bind(repo)
  let fail = true
  repo.saveDraft = (input) => {
    if (fail) {
      fail = false
      throw Error('isolated write failure')
    }
    return save(input)
  }
  const estimate = await learner.estimate('s', [b.id], [source.id])
  const { jobId } = await learner.start('s', [b.id], [source.id], estimate.estimateId)
  expect((await settled(repo, jobId)).status).toBe('failed')
  expect(repo.getJob(jobId)?.checkpoint.state).toBe('received')
  await learner.resume('s', jobId)
  expect((await settled(repo, jobId)).status).toBe('succeeded')
  expect(calls).toBe(1)
  expect(repo.listEntries({ storeId: 's' }).total).toBe(1)
})
it('explicit uncertain retry makes exactly one new call and does not publish', async () => {
  let calls = 0
  const { repo, b, learner } = setup(async () => {
    if (++calls === 1) throw Error('uncertain')
    return '{"candidates":[]}'
  })
  const source = repo.saveSource({
    storeId: 's',
    bindingId: b.id,
    kind: 'document',
    label: '资料',
    text: '纯棉',
  })
  const estimate = await learner.estimate('s', [b.id], [source.id])
  const { jobId } = await learner.start('s', [b.id], [source.id], estimate.estimateId)
  await settled(repo, jobId)
  await learner.resolveUncertain('s', jobId, 'retry')
  expect((await settled(repo, jobId)).status).toBe('succeeded')
  expect(calls).toBe(2)
})
it('accepts more than1000 parsed document locations without truncating the learning selection', async () => {
  const { knowledgePipelineInputSchema } = await import(
    '../src/shared/contracts/knowledge-pipeline'
  )
  const sourceIds = Array.from({ length: 1001 }, (_, i) => `source-${i}`)
  expect(
    knowledgePipelineInputSchema.parse({
      action: 'estimate',
      storeId: 's',
      bindingIds: [],
      sourceIds,
    }),
  ).toMatchObject({ sourceIds })
})
it.each(['retry', 'skip'] as const)(
  'does not revive a cancelled submitted call through %s',
  async (decision) => {
    let calls = 0
    const { repo, b, learner } = setup(async () => {
      calls++
      throw Error('uncertain')
    })
    const source = repo.saveSource({
      storeId: 's',
      bindingId: b.id,
      kind: 'document',
      label: 'long',
      text: '纯棉50毫米\n'.repeat(600),
    })
    const estimate = await learner.estimate('s', [b.id], [source.id])
    const { jobId } = await learner.start('s', [b.id], [source.id], estimate.estimateId)
    expect((await settled(repo, jobId)).status).toBe('needs-confirmation')
    learner.cancel('s', jobId)
    const cancelled = repo.getJob(jobId)
    await expect(learner.resolveUncertain('s', jobId, decision)).rejects.toThrow(/不能|终止/)
    await new Promise((r) => setTimeout(r, 20))
    expect(repo.getJob(jobId)).toEqual(cancelled)
    expect(calls).toBe(1)
  },
)
import { createCanvas } from '@napi-rs/canvas'
it.each(['valid', 'foreign', 'wrong-page', 'inference', 'invented-answer', 'bare-ocr'] as const)(
  '视觉关系证据 %s 独立验证归属、范围和审核状态',
  async (scenario) => {
    let mode = 'valid'
    const prompts: string[] = []
    const { repo, b, learner } = setup(async (input) => {
      prompts.push(String(input.messages[0]!.content))
      const content = input.messages[1]!.content
      if (typeof content === 'string' || content[0]?.type !== 'text')
        throw Error('missing image metadata')
      const metadata = JSON.parse(content[0].text) as {
        sourceId: string
        images?: {
          imageAssetId: string
          locator: { page?: number; image?: number; tile?: number }
        }[]
      }
      const image = metadata.images?.[0]
      const evidence = {
        kind: 'visual-relationship',
        imageAssetId: image?.imageAssetId ?? asset.id,
        locator: image?.locator ?? { page: 2, tile: 3 },
        relation: 'arrow-to',
        from: '左侧圆形',
        to: '右侧方框',
        observation: '左侧圆形有箭头指向右侧方框',
      }
      if (mode === 'foreign') evidence.imageAssetId = 'foreign-image'
      if (mode === 'wrong-page') evidence.locator = { ...evidence.locator, page: 99 }
      if (mode === 'inference') Object.assign(evidence, { relation: 'causes' })
      return JSON.stringify({
        candidates: [
          {
            sourceId: metadata.sourceId,
            question: '图中如何连接？',
            answer: mode === 'invented-answer' ? '用于高压供电' : evidence.observation,
            evidence: mode === 'bare-ocr' ? '箭头' : evidence,
            field: 'fact',
          },
        ],
      })
    })
    const canvas = createCanvas(100, 40),
      ctx = canvas.getContext('2d')
    ctx.strokeStyle = 'black'
    ctx.beginPath()
    ctx.arc(15, 20, 10, 0, Math.PI * 2)
    ctx.stroke()
    ctx.strokeRect(75, 10, 20, 20)
    ctx.beginPath()
    ctx.moveTo(25, 20)
    ctx.lineTo(70, 20)
    ctx.lineTo(62, 14)
    ctx.moveTo(70, 20)
    ctx.lineTo(62, 26)
    ctx.stroke()
    const asset = repo.addAsset(canvas.toBuffer('image/png'), {
      name: 'diagram.png',
      mimeType: 'image/png',
    })
    const source = repo.saveSource({
      storeId: 's',
      bindingId: b.id,
      kind: 'image',
      label: 'diagram',
      text: '',
      locator: { imageAssetId: asset.id, page: 2, tile: 3 },
      assetIds: [asset.id],
    })
    async function run() {
      const estimate = await learner.estimate('s', [b.id], [source.id])
      return settled(
        repo,
        (await learner.start('s', [b.id], [source.id], estimate.estimateId)).jobId,
      )
    }
    const accepted = await run()
    expect(accepted.status).toBe('succeeded')
    const previousEntries = repo.listEntries({ storeId: 's' }).items
    mode = scenario
    const result = scenario === 'valid' ? accepted : await run()
    expect(repo.listEntries({ storeId: 's' }).items.every((entry) => entry.approved === null)).toBe(
      true,
    )
    if (mode !== 'valid') {
      expect(result.status).toBe('failed')
      expect(repo.listEntries({ storeId: 's' }).items).toEqual(previousEntries)
      return
    }
    expect(result.status).toBe('succeeded')
    expect(prompts[0]).toContain('空间')
    expect(prompts[0]).toContain('人工复核')
    expect(repo.listEntries({ storeId: 's' }).items[0]).toMatchObject({
      approved: null,
      draft: {
        modelEvidence: {
          kind: 'visual-relationship',
          locator: { page: 2, tile: 3 },
          relation: 'arrow-to',
        },
        answer: '左侧圆形有箭头指向右侧方框',
      },
    })
    expect(repo.listEntries({ storeId: 's' }).total).toBe(1)
    const entry = repo.listEntries({ storeId: 's' }).items[0]!
    learner.dispose()
    const directory = repo.directory
    repo.dispose()
    const reopened = createKnowledgeRepository({ directory, workspaceId: 'reopened' })
    cleanup.push(() => reopened.dispose())
    expect(reopened.getEntry(entry.id)?.draft.modelEvidence).toEqual(entry.draft.modelEvidence)
    expect(reopened.entryVersions(entry.id)[0]?.version.modelEvidence).toEqual(
      entry.draft.modelEvidence,
    )
  },
)
it('keeps text grounding strict when visual relationship evidence is supplied without image bytes', async () => {
  let sourceId = ''
  const { repo, learner } = setup(async () =>
    JSON.stringify({
      candidates: [
        {
          sourceId,
          question: '连接',
          answer: '圆形连接方框',
          evidence: {
            kind: 'visual-relationship',
            imageAssetId: 'fake',
            locator: { tile: 1 },
            relation: 'connected-to',
            from: '圆形',
            to: '方框',
            observation: '圆形连接方框',
          },
        },
      ],
    }),
  )
  sourceId = repo.saveSource({ storeId: 's', kind: 'document', label: 'text', text: '纯棉' }).id
  const estimate = await learner.estimate('s', [], [sourceId])
  expect(
    (await settled(repo, (await learner.start('s', [], [sourceId], estimate.estimateId)).jobId))
      .status,
  ).toBe('failed')
  expect(repo.listEntries({ storeId: 's' }).total).toBe(0)
})
it.each(['retry', 'skip'] as const)(
  'rejects %s for a succeeded job even if an old submitted checkpoint remains',
  async (decision) => {
    let calls = 0
    const { repo, learner } = setup(async () => {
      calls++
      return '{"candidates":[]}'
    })
    const job = repo.createJob({ storeId: 's', kind: 'learn', payload: {} })
    const terminal = repo.updateJob(job.id, {
      expectedRevision: job.revision,
      status: 'succeeded',
      checkpoint: { state: 'submitted' },
    })
    await expect(learner.resolveUncertain('s', job.id, decision)).rejects.toThrow(/不能/)
    expect(repo.getJob(job.id)).toEqual(terminal)
    expect(calls).toBe(0)
  },
)
it.each(['valid', 'missing-source', 'subset', 'extra', 'dynamic'] as const)(
  '图片文字依据 %s 独立核对，不把未经证明的额外承诺写成知识',
  async (scenario) => {
    let mode: string = scenario
    const { repo, learner } = setup(async (input) => {
      const content = input.messages[1]!.content
      if (typeof content === 'string' || content[0]?.type !== 'text')
        throw Error('missing metadata')
      const data = JSON.parse(content[0].text) as {
        sourceId: string
        images: { imageAssetId: string; locator: { image: number; tile: number } }[]
      }
      return JSON.stringify({
        candidates: [
          {
            sourceId: mode === 'missing-source' ? undefined : data.sourceId,
            question: '标注长度',
            answer: mode === 'extra' ? '50 mm，防水' : '50 mm',
            field: mode === 'dynamic' ? 'stock' : 'fact',
            evidence: {
              kind: 'image-text',
              ...data.images[0],
              quote: mode === 'subset' ? '01 50 mm' : '50 mm',
            },
          },
        ],
      })
    })
    const canvas = createCanvas(100, 40),
      ctx = canvas.getContext('2d')
    ctx.fillText('50 mm', 5, 20)
    const asset = repo.addAsset(canvas.toBuffer('image/png'), {
      name: 'label.png',
      mimeType: 'image/png',
    })
    const source = repo.saveSource({
      storeId: 's',
      kind: 'image',
      label: 'label',
      text: '',
      locator: { imageAssetId: asset.id, tile: 1 },
      assetIds: [asset.id],
    })
    async function run() {
      const estimate = await learner.estimate('s', [], [source.id])
      return settled(repo, (await learner.start('s', [], [source.id], estimate.estimateId)).jobId)
    }
    let previousEntries = repo.listEntries({ storeId: 's' }).items
    if (scenario === 'extra' || scenario === 'dynamic') {
      mode = 'valid'
      expect((await run()).status).toBe('succeeded')
      previousEntries = repo.listEntries({ storeId: 's' }).items
      mode = scenario
    }
    const result = await run()
    if (mode === 'extra' || mode === 'dynamic') {
      expect(result.status).toBe('failed')
      expect(repo.listEntries({ storeId: 's' }).items).toEqual(previousEntries)
    } else {
      expect(result.status).toBe('succeeded')
      const entry = repo.listEntries({ storeId: 's' }).items[0]!
      expect(entry.draft.modelEvidence?.kind).toBe('image-text')
      expect(entry.approved).toBeNull()
      expect(entry.draft.answer).toBe(mode === 'subset' ? '01 50 mm' : '50 mm')
      expect((await run()).status).toBe('succeeded')
      expect(repo.listEntries({ storeId: 's' }).total).toBe(1)
    }
  },
)
it('continues later sources after rejecting every candidate in one response and preserves rejected evidence', async () => {
  let calls = 0
  const { repo, b, learner } = setup(async () => {
    calls++
    return JSON.stringify({
      candidates: [
        {
          question: '等级',
          answer: calls === 1 ? '不存在' : '纯棉',
          evidence: calls === 1 ? '编造原文' : '纯棉',
          field: 'fact',
        },
      ],
    })
  })
  const ids = ['第一份', '第二份纯棉'].map(
    (text) =>
      repo.saveSource({ storeId: 's', bindingId: b.id, kind: 'document', label: text, text }).id,
  )
  const e = await learner.estimate('s', [b.id], ids)
  const j = await learner.start('s', [b.id], ids, e.estimateId)
  const result = await settled(repo, j.jobId)
  expect(result.progress.completed).toBe(2)
  expect(calls).toBe(2)
  expect(result.error).toContain('1条无有效依据')
  expect(repo.listEntries({ storeId: 's' }).items.map((x) => x.draft.answer)).toEqual(['纯棉'])
  expect(repo.getMetadata(`learning-rejected-evidence:${j.jobId}:0`)).toContain('编造原文')
})
