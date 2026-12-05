// @vitest-environment node
import { coreTempRoot } from './helpers/core-temp'
import { randomFillSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { createKnowledgeLearner } from '../electron/knowledge/learning'
import { productLearningJobView } from '../electron/knowledge/product-learning-view'
import { createKnowledgeImageOcr } from '../electron/knowledge/image-ocr'
import { createKnowledgeSourcePipeline } from '../electron/knowledge/source-pipeline'
import type { KnowledgeLearningSource, KnowledgeModelPort } from '../electron/knowledge-runtime'
import {
  createManagedLearningPort,
  type ManagedLearningPolicyApproval,
} from '../electron/managed-learning'
import type { KnowledgeSourceInput } from '../src/shared/contracts/knowledge'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

type Complete = KnowledgeModelPort['complete']
type Policy = (input: {
  learningSource: KnowledgeLearningSource
  withImages: boolean
  signal?: AbortSignal
}) => Promise<ManagedLearningPolicyApproval>

function fixture(
  options: {
    source?: Partial<KnowledgeSourceInput>
    platform?: string
    complete?: Complete
    policy?: Policy
    minimumIntervalMs?: number
    imageFile?: string
    image?: { width: number; height: number; noise?: boolean }
  } = {},
) {
  const directory = mkdtempSync(join(coreTempRoot(), 'managed-knowledge-learning-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'managed-test' })
  cleanup.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '测试商品' })
  const binding = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 's',
    productId: 'p1',
  })
  const canvas = options.image && createCanvas(options.image.width, options.image.height)
  if (canvas) {
    const ctx = canvas.getContext('2d')
    if (options.image?.noise) {
      const pixels = ctx.createImageData(canvas.width, canvas.height)
      randomFillSync(pixels.data)
      ctx.putImageData(pixels, 0, 0)
    }
    for (let y = 0; y < canvas.height; y += 1400) {
      ctx.fillStyle = `rgb(${y / 1400}, 0, 0)`
      ctx.fillRect(0, y, canvas.width, 1)
    }
  }
  const bytes = options.imageFile ? readFileSync(options.imageFile) : canvas?.toBuffer('image/png')
  const asset =
    bytes &&
    repo.addAsset(bytes, {
      name: options.imageFile ? 'detail.jpg' : 'detail.png',
      mimeType: options.imageFile ? 'image/jpeg' : 'image/png',
    })
  const source = repo.saveSource({
    storeId: 's',
    bindingId: binding.id,
    kind: 'platform',
    label: asset ? '平台图片资料' : '平台静态资料',
    text: asset ? JSON.stringify({ images: [{ assetId: asset.id }] }) : '纯棉',
    locator: { url: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=1' },
    ...(asset ? { assetIds: [asset.id] } : {}),
    ...options.source,
  })
  const baseComplete = vi.fn<Complete>(
    options.complete ??
      (async (input) => {
        if (input.purpose === 'learning') expect(input.isCurrent?.()).toBe(true)
        return '{"candidates":[]}'
      }),
  )
  const base: KnowledgeModelPort = {
    complete: baseComplete,
    vision: () => ({ supported: true, maxImages: 4, reason: '' }),
    identity: () => 'managed-test',
    minimumIntervalMs: () => options.minimumIntervalMs ?? 0,
  }
  const policy = vi.fn<Policy>(
    options.policy ??
      (async () => ({
        policyVersion: 7,
        maxTokens: 2048,
        maxCallsPerProduct: 20,
      })),
  )
  const assertReady = vi.fn()
  const port = createManagedLearningPort({
    base,
    repository: repo,
    platformForStore: () => options.platform ?? 'pdd-web',
    policy,
    assertReady,
  })
  const learner = createKnowledgeLearner({
    repository: repo,
    getStore: () => ({ platform: options.platform ?? 'pdd-web' }),
    assertActive() {},
    changed() {},
    model: port,
  })
  cleanup.push(() => learner.dispose())
  return {
    repo,
    canonical,
    binding,
    source,
    baseComplete,
    policy,
    assertReady,
    port,
    learner,
  }
}

async function settled(repo: ReturnType<typeof createKnowledgeRepository>, id: string) {
  for (let i = 0; i < 100; i++) {
    const job = repo.getJob(id)!
    if (!['queued', 'running'].includes(job.status)) return job
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw Error('job did not settle')
}

it('derives typed text metadata and accepts normal plus empty candidates', async () => {
  let withCandidate = true
  const f = fixture({
    complete: async (input) => {
      expect(input.isCurrent?.()).toBe(true)
      expect(input).toMatchObject({
        purpose: 'learning',
        policyVersion: 7,
        learningSource: 'pdd_detail_text',
        maxTokens: 2048,
      })
      expect(input).not.toHaveProperty('purposeVersion')
      expect(input).not.toHaveProperty('learning')
      const content = input.messages[1]?.content
      if (typeof content === 'string' || content?.[0]?.type !== 'text')
        throw Error('missing source metadata')
      const sourceId = (JSON.parse(content[0].text) as { sourceId: string }).sourceId
      return withCandidate
        ? JSON.stringify({
            candidates: [
              {
                sourceId,
                question: '材质',
                answer: '纯棉',
                evidence: '纯棉',
                field: 'fact',
              },
            ],
          })
        : '{"candidates":[]}'
    },
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const first = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  expect((await settled(f.repo, first.jobId)).status).toBe('succeeded')
  expect(f.repo.listEntries({ storeId: 's' }).items[0]?.draft.answer).toBe('纯棉')

  withCandidate = false
  const secondEstimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const second = await f.learner.start(
    's',
    [f.binding.id],
    [f.source.id],
    secondEstimate.estimateId,
  )
  expect((await settled(f.repo, second.jobId)).status).toBe('succeeded')
  expect(f.baseComplete).toHaveBeenCalledTimes(2)
  expect(f.policy).toHaveBeenCalledWith(
    expect.objectContaining({ learningSource: 'pdd_detail_text', withImages: false }),
  )
})

it('uses pdd_detail_image only for collector-owned image material and submits before the paid call', async () => {
  const sequence: string[] = []
  const f = fixture({
    policy: async () => ({
      policyVersion: 7,
      maxTokens: 2048,
      maxCallsPerProduct: 20,
      maxConcurrency: 2,
    }),
    source: {
      kind: 'platform',
      label: '平台图片资料',
      text: '',
      assetIds: [],
    },
    complete: async (input) => {
      // The real vendor managed transport checks isCurrent after its account
      // queue and immediately before the paid request.
      expect(input.isCurrent?.()).toBe(true)
      sequence.push('base')
      expect(input).toMatchObject({
        managedLearningConcurrency: 2,
        purpose: 'learning',
        policyVersion: 7,
        learningSource: 'pdd_detail_image',
        maxTokens: 2048,
      })
      return '{"candidates":[]}'
    },
  })
  const approved = await f.port.prepareLearning!({
    sourceId: f.source.id,
    withImages: true,
  })
  expect(approved).toMatchObject({ maxTokens: 2048, maxConcurrency: 2 })
  await f.port.complete({
    messages: [{ role: 'user', content: '识别图片' }],
    learning: {
      sourceId: f.source.id,
      withImages: true,
      beforeSubmit: (approval) => {
        expect(approval.maxConcurrency).toBe(approved.maxConcurrency)
        sequence.push('submitted')
      },
    },
  })
  expect(sequence).toEqual(['submitted', 'base'])
  expect(f.assertReady).toHaveBeenCalled()
})

it.each([
  { managed: true, platform: 'pdd-web', expectedOcr: 1 },
  { managed: true, platform: 'xianyu', expectedOcr: 0 },
  { managed: false, platform: 'pdd-web', expectedOcr: 2 },
])(
  'limits estimate OCR to the admitted sources for $platform (managed=$managed)',
  async ({ managed, platform, expectedOcr }) => {
    const f = fixture({ image: { width: 20, height: 20 }, platform })
    const thumbnail = f.repo.addAsset(createCanvas(45, 15).toBuffer('image/png'), {
      name: 'catalog.png',
      mimeType: 'image/png',
    })
    const catalog = f.repo.saveSource({
      storeId: 's',
      bindingId: f.binding.id,
      kind: 'platform',
      label: '平台目录快照',
      text: '{}',
      locator: f.source.locator,
      assetIds: [thumbnail.id],
    })
    const recognize = vi.fn(async () => ({
      text: '文字',
      lines: ['文字'],
      language: 'zh-Hans-CN' as const,
    }))
    const pipeline = createKnowledgeSourcePipeline({
      repository: f.repo,
      model: managed ? f.port : { complete: f.port.complete, vision: f.port.vision },
      getStore: (id) => ({ id, platform }),
      assertActive() {},
      changed() {},
      chats: () => [],
      chooseFiles: async () => [],
      imageOcr: createKnowledgeImageOcr({ repository: f.repo, assertActive() {}, recognize }),
    })
    cleanup.push(() => pipeline.dispose?.())
    const estimate = (ids: string[]) =>
      pipeline.request({
        action: 'estimate',
        storeId: 's',
        bindingIds: [f.binding.id],
        sourceIds: ids,
      })
    const other = f.repo.bindProduct({
      canonicalId: f.canonical.id,
      storeId: 's',
      productId: 'other',
    })
    const unselected = f.repo.saveSource({
      storeId: 's',
      bindingId: other.id,
      kind: 'platform',
      label: '平台目录快照',
      text: '{}',
      locator: f.source.locator,
      assetIds: [thumbnail.id],
    })
    await expect(estimate([f.source.id, unselected.id])).rejects.toThrow(/所选商品范围/)
    expect(recognize).not.toHaveBeenCalled()
    if (managed && platform === 'pdd-web') {
      const mismatched = f.repo.saveSource({
        storeId: 's',
        bindingId: f.binding.id,
        kind: 'platform',
        label: '平台图片资料',
        text: '{}',
        locator: { ...f.source.locator, imageAssetId: thumbnail.id },
        assetIds: f.source.assetIds,
      })
      await expect(estimate([f.source.id, mismatched.id])).rejects.toThrow(/图片不属于当前资料/)
      expect(recognize).not.toHaveBeenCalled()
    }
    if (platform === 'xianyu')
      await expect(estimate([catalog.id, f.source.id])).rejects.toThrow(/不是拼多多店铺/)
    else {
      const result = await estimate([catalog.id, f.source.id])
      expect(result).toMatchObject({
        message: expect.stringContaining(`已在本机识别${expectedOcr}张图`),
      })
    }
    expect(recognize).toHaveBeenCalledTimes(expectedOcr)
    expect(f.policy).not.toHaveBeenCalled()
    expect(f.baseComplete).not.toHaveBeenCalled()
  },
)

it('estimates and submits only genuine detail text and images when catalog and detail records coexist', async () => {
  const f = fixture({ image: { width: 20, height: 20 } })
  const save = (label: string, text: string, assetIds: string[] = []) =>
    f.repo.saveSource({
      storeId: 's',
      bindingId: f.binding.id,
      kind: 'platform',
      label,
      text,
      locator: f.source.locator,
      assetIds,
    })
  const detail = save('平台静态资料', '纯棉')
  const catalog = save('平台目录快照', '{"id":"p1"}', f.source.assetIds)
  const position = save(
    '平台商品图片学习资料：carousel:1:',
    JSON.stringify({
      productId: 'p1',
      image: {
        image_path: 'images/carousel_01.png',
        download_status: 'saved',
        assetId: f.source.assetIds[0],
      },
    }),
    f.source.assetIds,
  )
  const services = save(
    '平台服务与配送资料',
    '{"collectionCoverage":{"services":{"status":"captured"}}}',
  )
  const ids = [catalog.id, detail.id, position.id, services.id, f.source.id]
  const estimate = await f.learner.estimate('s', [f.binding.id], ids)
  expect(estimate).toMatchObject({ sources: 2, images: 1, characters: 2 })
  expect(estimate.message).toContain('预计2次模型调用')
  expect(estimate.message).not.toContain('仅学习已保存的商品列表缩略图')
  expect(f.policy).not.toHaveBeenCalled()
  expect(f.baseComplete).not.toHaveBeenCalled()
  const started = await f.learner.start('s', [f.binding.id], ids, estimate.estimateId)
  expect((await settled(f.repo, started.jobId)).status).toBe('succeeded')
  expect(f.baseComplete.mock.calls.map(([call]) => call.learningSource)).toEqual([
    'pdd_detail_text',
    'pdd_detail_image',
  ])
  await expect(f.learner.estimate('s', [f.binding.id], [catalog.id])).rejects.toThrow(/托管.*详情/)
})

it('spaces concurrent managed jobs from the actual submit checkpoint after a queue delay', async () => {
  vi.useFakeTimers()
  try {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const starts: number[] = []
    const f = fixture({
      minimumIntervalMs: 1000,
      complete: async ({ isCurrent }) => {
        await gate
        expect(isCurrent?.()).toBe(true)
        starts.push(Date.now())
        return '{"candidates":[]}'
      },
    })
    const settings = f.repo.getSettings()
    vi.spyOn(f.repo, 'getSettings').mockReturnValue({
      ...settings,
      learningDefaults: { ...settings.learningDefaults!, maxConcurrency: 2 },
    })
    for (let i = 0; i < 2; i++) {
      const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
      await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
    }
    await vi.advanceTimersByTimeAsync(2000)
    expect(f.baseComplete).toHaveBeenCalledTimes(1)
    release()
    await vi.advanceTimersByTimeAsync(999)
    expect(starts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(101)
    expect(starts).toHaveLength(2)
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(1000)
  } finally {
    vi.useRealTimers()
  }
})

it.runIf(process.env.LINGTU_LEARNING_ACCEPTANCE_IMAGE)(
  'estimates and submits the supplied detail image in one ordered request',
  async () => {
    const file = process.env.LINGTU_LEARNING_ACCEPTANCE_IMAGE!
    const f = fixture({ imageFile: file })
    const ids = [f.source.id]
    const estimate = await f.learner.estimate('s', [f.binding.id], ids)
    expect(estimate.images).toBe(1)
    expect(estimate.message).toContain('预计1次模型调用')
    const { jobId } = await f.learner.start('s', [f.binding.id], ids, estimate.estimateId)
    expect(await settled(f.repo, jobId)).toMatchObject({
      status: 'succeeded',
      progress: { completed: 1, total: 1 },
    })
    expect(f.baseComplete).toHaveBeenCalledTimes(1)
    const messages = f.baseComplete.mock.calls[0]![0].messages
    const content = messages[1]!.content
    if (!Array.isArray(content)) throw Error('missing pixels')
    const sizes = content.flatMap((part) => {
      if (part.type !== 'image_url') return []
      const png = Buffer.from(part.image_url.url.split(',')[1]!, 'base64')
      return [[png.readUInt32BE(16), png.readUInt32BE(20)]]
    })
    expect(sizes).toHaveLength(2)
    expect(sizes[0]![1]).toBeGreaterThanOrEqual(595)
    expect(sizes[0]![1]).toBeLessThanOrEqual(650)
    expect(sizes[0]![0]).toBe(750)
    expect(sizes[1]).toEqual([750, 1500 - sizes[0]![1]!])
    expect(Buffer.from(f.repo.readAsset(f.source.assetIds[0]!))).toEqual(readFileSync(file))
    console.info('样例请求体（消息字节）', Buffer.byteLength(JSON.stringify(messages)))
  },
)

it('splits a dense long image before the grouped request would exceed the gateway limit', async () => {
  const f = fixture({ image: { width: 220, height: 2800, noise: true } })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  expect(estimate.message).toContain('预计2次模型调用')
  const { jobId } = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  expect((await settled(f.repo, jobId)).status).toBe('succeeded')
  const sizes = f.baseComplete.mock.calls.map(([input]) =>
    Buffer.byteLength(JSON.stringify(input.messages)),
  )
  expect(sizes).toHaveLength(2)
  expect(sizes.every((size) => size < 2 * 1024 * 1024)).toBe(true)
  expect(sizes[0]! + sizes[1]!).toBeGreaterThan(2 * 1024 * 1024)
})

it('groups consecutive tiles of a managed detail image and validates each evidence position', async () => {
  const f = fixture({
    image: { width: 20, height: 5700 },
    complete: async ({ messages, isCurrent }) => {
      expect(isCurrent?.()).toBe(true)
      const content = messages[1]!.content
      if (typeof content === 'string' || content[0]?.type !== 'text') throw Error('missing images')
      const { images, sourceId } = JSON.parse(content[0].text)
      const candidates = images.map(
        (image: { imageAssetId: string; locator: { tile: number } }) => ({
          sourceId,
          field: 'fact',
          question: `第${image.locator.tile}片`,
          answer: '清晰',
          evidence: {
            kind: 'image-text',
            imageAssetId: image.imageAssetId,
            locator: image.locator,
            quote: '清晰',
          },
        }),
      )
      candidates.push({
        ...candidates[0],
        question: '错误位置',
        evidence: {
          ...candidates[0].evidence,
          locator: images[1]?.locator ?? { image: 1, tile: 99 },
        },
      })
      return JSON.stringify({ candidates })
    },
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  expect(estimate.message).toContain('预计2次模型调用')
  const { jobId } = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  const job = await settled(f.repo, jobId)
  expect(job).toMatchObject({ status: 'succeeded', progress: { completed: 2, total: 2 } })
  expect(
    f.baseComplete.mock.calls.map(([call]) => {
      const content = call.messages[1]!.content
      return Array.isArray(content) && content.filter((part) => part.type === 'image_url').length
    }),
  ).toEqual([4, 1])
  expect(job.checkpoint.entryIds).toHaveLength(5)
  expect(job.checkpoint.rejected).toBe(2)
})

it.each([
  ['xianyu', 'https://www.goofish.com/item', /不是拼多多店铺/],
  ['pdd-web', 'https://example.org/details', /不是可信的拼多多采集地址/],
])(
  'refuses an ineligible detail source during estimation for %s',
  async (platform, url, message) => {
    const f = fixture({ platform, source: { locator: { url } } })
    await expect(f.learner.estimate('s', [f.binding.id], [f.source.id])).rejects.toThrow(message)
    expect(f.policy).not.toHaveBeenCalled()
    expect(f.repo.listJobs().total).toBe(0)
  },
)

it.each([
  [
    'non-platform document',
    { kind: 'document' as const, label: '普通资料' },
    'pdd-web',
    /不是拼多多商品详情采集来源/,
  ],
  ['other platform', {}, 'other-web', /不是拼多多店铺/],
  ['unknown collector label', { label: '平台采集范围' }, 'pdd-web', /语义不一致/],
  [
    'untrusted URL',
    { locator: { url: 'https://mms.pinduoduo.com.evil.test/details' } },
    'pdd-web',
    /不是可信的拼多多采集地址/,
  ],
])('rejects %s before policy or a paid request', async (_name, source, platform, message) => {
  const f = fixture({ source, platform })
  await expect(
    f.port.prepareLearning!({ sourceId: f.source.id, withImages: false }),
  ).rejects.toThrow(message)
  expect(f.policy).not.toHaveBeenCalled()
  expect(f.baseComplete).not.toHaveBeenCalled()
})

it('honours cancellation and account readiness before submitting or calling the model', async () => {
  let entered!: () => void
  const policyEntered = new Promise<void>((resolve) => {
    entered = resolve
  })
  const f = fixture({
    policy: ({ signal }) =>
      new Promise((_resolve, reject) => {
        entered()
        signal?.addEventListener('abort', () => reject(Error('托管策略请求已取消')), { once: true })
      }),
  })
  const beforeSubmit = vi.fn()
  const controller = new AbortController()
  const pending = f.port.complete({
    messages: [{ role: 'user', content: '学习' }],
    signal: controller.signal,
    learning: {
      sourceId: f.source.id,
      withImages: false,
      beforeSubmit,
    },
  })
  await policyEntered
  controller.abort()
  await expect(pending).rejects.toThrow(/取消/)
  expect(beforeSubmit).not.toHaveBeenCalled()
  expect(f.baseComplete).not.toHaveBeenCalled()

  f.policy.mockResolvedValueOnce({
    policyVersion: 7,
    maxTokens: 2048,
    maxCallsPerProduct: 20,
  })
  f.assertReady.mockImplementationOnce(() => {
    throw Error('托管账号已切换')
  })
  await expect(
    f.port.complete({
      messages: [{ role: 'user', content: '学习' }],
      learning: {
        sourceId: f.source.id,
        withImages: false,
        beforeSubmit,
      },
    }),
  ).rejects.toThrow(/账号已切换/)
  expect(beforeSubmit).not.toHaveBeenCalled()
  expect(f.baseComplete).not.toHaveBeenCalled()
})

it('does not submit or chat when a persistent managed pause is already present', async () => {
  let paid = 0
  const f = fixture({
    complete: async (input) => {
      if (input.isCurrent?.()) paid++
      return '{"candidates":[]}'
    },
  })
  f.assertReady.mockImplementation(() => {
    throw Error('当前托管 AI 存在持久暂停提示；学习请求未发送')
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const job = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  const result = await settled(f.repo, job.jobId)
  expect(result.status).toBe('failed')
  expect(result.checkpoint.state).toBe('ready')
  expect(result.error).toMatch(/持久暂停/)
  expect(paid).toBe(0)
})

it('does not submit when a learning job is paused while queued for the shared managed slot', async () => {
  let entered!: () => void
  const queueEntered = new Promise<void>((resolve) => {
    entered = resolve
  })
  let release!: () => void
  const queueGate = new Promise<void>((resolve) => {
    release = resolve
  })
  let paid = 0
  const f = fixture({
    complete: async (input) => {
      entered()
      await queueGate
      if (input.isCurrent?.()) paid++
      throw Object.assign(Error('排队任务已取消'), { code: 'queued_canceled' })
    },
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const job = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  await queueEntered
  f.learner.pause('s', job.jobId)
  release()
  const result = await settled(f.repo, job.jobId)
  expect(result.status).toBe('paused')
  expect(result.checkpoint.state).toBe('ready')
  expect(paid).toBe(0)
})

it('does not submit while the managed queue is cancelled before the paid call', async () => {
  let entered!: () => void
  const queueEntered = new Promise<void>((resolve) => {
    entered = resolve
  })
  let release!: () => void
  const queueGate = new Promise<void>((resolve) => {
    release = resolve
  })
  const f = fixture({
    complete: async (input) => {
      entered()
      await queueGate
      expect(input.isCurrent?.()).toBe(false)
      throw Object.assign(Error('排队任务已取消'), { code: 'queued_canceled' })
    },
  })
  const beforeSubmit = vi.fn()
  const controller = new AbortController()
  const pending = f.port.complete({
    messages: [{ role: 'user', content: '学习' }],
    signal: controller.signal,
    learning: {
      sourceId: f.source.id,
      withImages: false,
      beforeSubmit,
    },
  })
  await queueEntered
  controller.abort()
  release()
  await expect(pending).rejects.toThrow(/取消/)
  expect(beforeSubmit).not.toHaveBeenCalled()
})

it('rejects an image declaration for text material before the request', async () => {
  const f = fixture()
  await expect(
    f.port.complete({
      messages: [{ role: 'user', content: '识别图片' }],
      learning: {
        sourceId: f.source.id,
        withImages: true,
        beforeSubmit: vi.fn(),
      },
    }),
  ).rejects.toThrow(/语义不一致/)
  expect(f.policy).not.toHaveBeenCalled()
  expect(f.baseComplete).not.toHaveBeenCalled()
})

it('leaves the estimate reusable when managed preflight fails before consuming it', async () => {
  let fail = true
  const f = fixture({
    policy: async () => {
      if (fail) throw Error('当前托管服务未提供可校验的商品详情学习策略；未发送学习请求')
      return { policyVersion: 7, maxTokens: 2048, maxCallsPerProduct: 20 }
    },
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  await expect(
    f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId),
  ).rejects.toThrow(/未提供/)
  expect(f.repo.listJobs().total).toBe(0)
  fail = false
  const job = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  expect((await settled(f.repo, job.jobId)).status).toBe('succeeded')
  expect(f.repo.listJobs().total).toBe(1)
})

it('fails before creating a job when the managed learning policy is unavailable', async () => {
  const f = fixture({
    policy: async () => {
      throw Error('当前托管服务未提供可校验的商品详情学习策略；未发送学习请求')
    },
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  await expect(
    f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId),
  ).rejects.toThrow(/未提供.*学习策略/)
  expect(f.repo.listJobs().total).toBe(0)
  expect(f.baseComplete).not.toHaveBeenCalled()
})

it('leaves a pre-submit policy failure failed with a ready checkpoint, not uncertain', async () => {
  const policy = vi
    .fn<Policy>()
    .mockResolvedValueOnce({
      policyVersion: 7,
      maxTokens: 2048,
      maxCallsPerProduct: 20,
    })
    .mockRejectedValueOnce(Error('当前学习策略未允许该商品详情来源；学习请求未发送'))
  const f = fixture({ policy })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const job = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  const result = await settled(f.repo, job.jobId)
  expect(result.status).toBe('failed')
  expect(result.checkpoint.state).toBe('ready')
  expect(result.error).toContain('未发送')
  expect(f.baseComplete).not.toHaveBeenCalled()
})

it('treats a managed port that returns without the submit hook as uncertain', async () => {
  const f = fixture({
    complete: async () => '{"candidates":[]}',
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const job = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  const result = await settled(f.repo, job.jobId)
  expect(result.status).toBe('needs-confirmation')
  expect(result.error).toMatch(/未在付费调用前确认提交/)
  expect(result.checkpoint.state).toBe('submitted')
})

it('records a known pre-admission rejection as failed rather than possibly charged', async () => {
  const f = fixture({
    complete: async () => {
      throw Object.assign(Error('当前学习策略未启用'), {
        code: 'learning_disabled',
      })
    },
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const job = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  const result = await settled(f.repo, job.jobId)
  expect(result.status).toBe('failed')
  expect(result.checkpoint.state).toBe('ready')
  expect(result.error).toContain('计费前')
  expect(result.error).not.toContain('可能已计费')
})

it('rejects a product that exceeds the current call cap across text segments', async () => {
  const f = fixture({
    policy: async () => ({
      policyVersion: 7,
      maxTokens: 2048,
      maxCallsPerProduct: 1,
    }),
  })
  const source = f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'platform',
    label: '平台静态资料',
    text: 'a'.repeat(4200),
    locator: { url: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=1' },
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [source.id])
  await expect(
    f.learner.start('s', [f.binding.id], [source.id], estimate.estimateId),
  ).rejects.toThrow(/p1.*超过当前策略上限 1/)
  expect(f.repo.listJobs().total).toBe(0)
  expect(f.baseComplete).not.toHaveBeenCalled()
})

it('rechecks the product cap at the submit boundary when policy changes', async () => {
  let policyCalls = 0
  let chat = 0
  const f = fixture({
    policy: async () => ({
      policyVersion: 7,
      maxTokens: 2048,
      maxCallsPerProduct: ++policyCalls === 1 ? 20 : 1,
    }),
    complete: async (input) => {
      if (input.isCurrent?.()) chat++
      return '{"candidates":[]}'
    },
  })
  const source = f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'platform',
    label: '平台静态资料',
    text: 'a'.repeat(4200),
    locator: { url: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=1' },
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [source.id])
  const job = await f.learner.start('s', [f.binding.id], [source.id], estimate.estimateId)
  const result = await settled(f.repo, job.jobId)
  expect(result.status).toBe('failed')
  expect(result.checkpoint.state).toBe('ready')
  expect(result.error).toMatch(/p1.*超过当前策略上限 1/)
  expect(chat).toBe(0)
})

it('counts root and SKU bindings of the same product together against the cap', async () => {
  const f = fixture({
    policy: async () => ({
      policyVersion: 7,
      maxTokens: 2048,
      maxCallsPerProduct: 1,
    }),
  })
  const sku = f.repo.bindProduct({
    canonicalId: f.canonical.id,
    storeId: 's',
    productId: 'p1',
    skuId: 'sku-1',
  })
  const skuSource = f.repo.saveSource({
    storeId: 's',
    bindingId: sku.id,
    kind: 'platform',
    label: '平台静态资料',
    text: '该规格为纯棉。',
    locator: { url: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=1' },
  })
  const estimate = await f.learner.estimate(
    's',
    [f.binding.id, sku.id],
    [f.source.id, skuSource.id],
  )
  await expect(
    f.learner.start('s', [f.binding.id, sku.id], [f.source.id, skuSource.id], estimate.estimateId),
  ).rejects.toThrow(/p1.*超过当前策略上限 1/)
  expect(f.repo.listJobs().total).toBe(0)
  expect(f.baseComplete).not.toHaveBeenCalled()
})

it('counts each grouped image request against the product cap before creating a job', async () => {
  const f = fixture({
    image: { width: 20, height: 5700 },
    policy: async () => ({
      policyVersion: 7,
      maxTokens: 2048,
      maxCallsPerProduct: 1,
    }),
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  await expect(
    f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId),
  ).rejects.toThrow(/p1.*超过当前策略上限 1/)
  expect(f.repo.listJobs().total).toBe(0)
  expect(f.baseComplete).not.toHaveBeenCalled()
})

it('fails before submitted when the source changes during the policy wait', async () => {
  let entered!: () => void
  const policyEntered = new Promise<void>((resolve) => {
    entered = resolve
  })
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let policyCalls = 0
  let chat = 0
  const f = fixture({
    policy: async () => {
      policyCalls++
      if (policyCalls > 1) {
        entered()
        await gate
      }
      return { policyVersion: 7, maxTokens: 2048, maxCallsPerProduct: 20 }
    },
    complete: async (input) => {
      if (input.isCurrent?.()) chat++
      return '{"candidates":[]}'
    },
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const job = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  await policyEntered
  f.repo.saveSource({
    id: f.source.id,
    expectedRevision: f.source.revision,
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'platform',
    label: '平台静态资料',
    text: '羊毛',
    locator: { url: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=1' },
  })
  release()
  const result = await settled(f.repo, job.jobId)
  expect(result.status).toBe('failed')
  expect(result.checkpoint.state).toBe('ready')
  expect(result.error).toMatch(/来源或商品关联已变化/)
  expect(chat).toBe(0)
})

it('consumes a managed estimate atomically so concurrent starts create one job', async () => {
  const f = fixture()
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const results = await Promise.allSettled([
    f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId),
    f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId),
  ])
  const fulfilled = results.filter(
    (result): result is PromiseFulfilledResult<{ jobId: string }> => result.status === 'fulfilled',
  )
  expect(fulfilled).toHaveLength(1)
  expect(
    results.filter((result) => result.status === 'rejected').map((result) => result.reason),
  ).toEqual([expect.objectContaining({ message: expect.stringMatching(/估算已被使用/) })])
  expect(f.repo.listJobs().total).toBe(1)
  const jobId = fulfilled[0]!.value.jobId
  expect((await settled(f.repo, jobId)).status).toBe('succeeded')
  expect(f.baseComplete).toHaveBeenCalledTimes(1)
})

it('does not accept a new adapter for an old estimate or direct source metadata', async () => {
  const f = fixture()
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const key = `learning-estimate:${estimate.estimateId}`
  const oldPlan = JSON.parse(f.repo.getMetadata(key)!) as Record<string, unknown>
  oldPlan.version = 1
  f.repo.setMetadata(key, JSON.stringify(oldPlan))
  await expect(
    f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId),
  ).rejects.toThrow(/旧版学习估算/)
  expect(f.baseComplete).not.toHaveBeenCalled()

  const messages = [{ role: 'user' as const, content: '普通回复' }]
  await f.port.complete({ messages })
  expect(f.baseComplete).toHaveBeenLastCalledWith({ messages })
  await expect(
    f.port.complete({
      messages,
      purpose: 'learning',
      policyVersion: 7,
      learningSource: 'pdd_detail_text',
    }),
  ).rejects.toThrow(/预检生成/)
  expect(f.baseComplete).toHaveBeenCalledTimes(1)
})

function unbilledRateLimit(retryAfterMs?: number) {
  return Object.assign(Error('学习限流'), {
    code: 'learning_rate_limited_unbilled',
    knowledgeLearningNotCharged: true,
    retryAfterMs,
  })
}

it('keeps completed material and retries the same unbilled request only after its deadline', async () => {
  const f = fixture()
  let earliest = 0
  const sent: string[] = []
  f.baseComplete.mockImplementation(async (input) => {
    expect(input.isCurrent?.()).toBe(true)
    sent.push(JSON.stringify(input.messages))
    if (sent.length === 2) {
      earliest = Date.now() + 170
      throw unbilledRateLimit(170)
    }
    if (sent.length === 3) expect(Date.now()).toBeGreaterThanOrEqual(earliest)
    return '{"candidates":[]}'
  })
  const extra = f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'platform',
    label: '平台静态资料',
    text: '另一段资料',
    locator: f.source.locator,
  })
  const sources = [f.source.id, extra.id]
  const estimate = await f.learner.estimate('s', [f.binding.id], sources)
  const { jobId } = await f.learner.start('s', [f.binding.id], sources, estimate.estimateId)
  await vi.waitFor(
    () =>
      expect(f.repo.getJob(jobId)).toMatchObject({
        status: 'running',
        progress: { completed: 1, total: 2 },
        checkpoint: { state: 'ready', index: 1, rateLimitRetryAt: expect.any(Number) },
      }),
    { interval: 5 },
  )
  expect(f.baseComplete).toHaveBeenCalledTimes(2)
  expect(await settled(f.repo, jobId)).toMatchObject({
    status: 'succeeded',
    progress: { completed: 2, total: 2 },
  })
  expect(sent).toHaveLength(3)
  expect(sent[1]).toBe(sent[2])
  expect(sent[0]).not.toBe(sent[1])
  expect(f.repo.getJob(jobId)!.checkpoint).not.toHaveProperty('rateLimitRetryAt')
})

it.each(['pause', 'cancel'] as const)(
  'honors %s while waiting on a known unbilled rate deadline',
  async (action) => {
    const f = fixture()
    f.baseComplete.mockImplementationOnce(async (input) => {
      expect(input.isCurrent?.()).toBe(true)
      throw unbilledRateLimit(300)
    })
    const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
    const { jobId } = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
    await vi.waitFor(
      () => expect(f.repo.getJob(jobId)!.checkpoint.rateLimitRetryAt).toEqual(expect.any(Number)),
      { interval: 5 },
    )
    f.learner[action]('s', jobId)
    expect(f.repo.getJob(jobId)).toMatchObject({
      status: action === 'pause' ? 'paused' : 'cancelled',
      checkpoint: { state: 'ready', index: 0 },
    })
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(f.baseComplete).toHaveBeenCalledTimes(1)
    if (action === 'pause') {
      await f.learner.resume('s', jobId)
      expect((await settled(f.repo, jobId)).status).toBe('succeeded')
      expect(f.baseComplete).toHaveBeenCalledTimes(2)
    }
  },
)

it('preserves the absolute retry time across shutdown and early manual resume', async () => {
  const f = fixture()
  let sentAt = 0
  f.baseComplete.mockImplementationOnce(async (input) => {
    expect(input.isCurrent?.()).toBe(true)
    throw unbilledRateLimit(500)
  })
  f.baseComplete.mockImplementationOnce(async (input) => {
    expect(input.isCurrent?.()).toBe(true)
    sentAt = Date.now()
    return '{"candidates":[]}'
  })
  const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
  const { jobId } = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
  await vi.waitFor(
    () => expect(f.repo.getJob(jobId)!.checkpoint.rateLimitRetryAt).toEqual(expect.any(Number)),
    { interval: 5 },
  )
  const retryAt = Number(f.repo.getJob(jobId)!.checkpoint.rateLimitRetryAt)
  f.learner.dispose()
  expect(f.repo.getJob(jobId)).toMatchObject({
    status: 'paused',
    checkpoint: { state: 'ready', rateLimitRetryAt: retryAt },
  })
  const restored = createKnowledgeLearner({
    repository: f.repo,
    getStore: () => ({ platform: 'pdd-web' }),
    assertActive() {},
    changed() {},
    model: f.port,
  })
  cleanup.push(() => restored.dispose())
  await restored.resume('s', jobId)
  expect(await settled(f.repo, jobId)).toMatchObject({
    status: 'succeeded',
    progress: { completed: 1, total: 1 },
  })
  expect(sentAt).toBeGreaterThanOrEqual(retryAt)
  expect(f.baseComplete).toHaveBeenCalledTimes(2)
})

it.each([undefined, -7, Infinity])(
  'pauses a trusted unbilled limit with invalid or missing delay %s for manual resume',
  async (delay) => {
    const f = fixture()
    f.baseComplete.mockImplementationOnce(async (input) => {
      expect(input.isCurrent?.()).toBe(true)
      throw unbilledRateLimit(delay)
    })
    const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
    const { jobId } = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
    expect(await settled(f.repo, jobId)).toMatchObject({
      status: 'paused',
      checkpoint: { state: 'ready', index: 0 },
    })
    expect(f.repo.getJob(jobId)!.checkpoint).not.toHaveProperty('rateLimitRetryAt')
    await f.learner.resume('s', jobId)
    expect((await settled(f.repo, jobId)).status).toBe('succeeded')
    expect(f.baseComplete).toHaveBeenCalledTimes(2)
  },
)

it.each(['pause', 'cancel'] as const)(
  'keeps %s effective when a trusted 429 arrives just after stopping',
  async (action) => {
    const f = fixture()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    f.baseComplete.mockImplementationOnce(async (input) => {
      expect(input.isCurrent?.()).toBe(true)
      await gate
      throw unbilledRateLimit(20)
    })
    const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
    const { jobId } = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
    await vi.waitFor(() => expect(f.repo.getJob(jobId)!.checkpoint.state).toBe('submitted'), {
      interval: 5,
    })
    f.learner[action]('s', jobId)
    release()
    await f.learner.quiesceStore('s')
    expect(f.repo.getJob(jobId)).toMatchObject({
      status: action === 'pause' ? 'paused' : 'cancelled',
      checkpoint: { state: 'ready', index: 0 },
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(f.baseComplete).toHaveBeenCalledTimes(1)
  },
)

it.each(['rate_limited', 'learning_rate_limited_unbilled'])(
  'keeps %s without explicit non-billing evidence uncertain after submit',
  async (code) => {
    const f = fixture()
    f.baseComplete.mockImplementationOnce(async (input) => {
      expect(input.isCurrent?.()).toBe(true)
      throw Object.assign(Error('429'), {
        code,
        name: 'ManagedSessionError',
        status: 429,
        retryAfterMs: 1,
      })
    })
    const estimate = await f.learner.estimate('s', [f.binding.id], [f.source.id])
    const { jobId } = await f.learner.start('s', [f.binding.id], [f.source.id], estimate.estimateId)
    expect(await settled(f.repo, jobId)).toMatchObject({
      status: 'needs-confirmation',
      checkpoint: { state: 'submitted' },
    })
    await expect(f.learner.resume('s', jobId)).rejects.toThrow('结果不确定')
    expect(f.baseComplete).toHaveBeenCalledTimes(1)
  },
)

const concurrentWait = { timeout: 8_000, interval: 20 }

function controlledLearning(slots?: number) {
  const sent: string[] = []
  const releases = new Map<string, { answer(response?: string): void; fail(error: Error): void }>()
  let peak = 0
  const f = fixture({
    policy: async () => ({
      policyVersion: 7,
      maxCallsPerProduct: 20,
      maxTokens: 2048,
      ...(slots ? { maxConcurrency: slots } : {}),
    }),
    complete: async (input) => {
      expect(input.isCurrent?.()).toBe(true)
      const content = input.messages[1]!.content
      if (!Array.isArray(content) || content[0]?.type !== 'text') throw Error('missing source')
      const id = JSON.parse(content[0].text).sourceId as string
      sent.push(id)
      return new Promise<string>((resolve, reject) => {
        releases.set(id, {
          answer(response = '{"candidates":[]}') {
            releases.delete(id)
            resolve(response)
          },
          fail(error) {
            releases.delete(id)
            reject(error)
          },
        })
        peak = Math.max(peak, releases.size)
      })
    },
  })
  cleanup.push(async () => {
    f.learner.dispose()
    for (const held of releases.values()) held.answer()
    await f.learner.quiesceStore('s')
  })
  const sources = [f.source.id]
  for (let i = 1; i < 5; i++)
    sources.push(
      f.repo.saveSource({
        storeId: 's',
        bindingId: f.binding.id,
        kind: 'platform',
        label: '平台静态资料',
        text: '独立资料' + i,
        locator: f.source.locator,
      }).id,
    )
  const start = async (count: number) => {
    const selected = sources.slice(0, count)
    const e = await f.learner.estimate('s', [f.binding.id], selected)
    const { jobId } = await f.learner.start('s', [f.binding.id], selected, e.estimateId)
    return jobId
  }
  return { ...f, sent, releases, peak: () => peak, sources, start }
}

it.each([1, 2, 4])(
  'uses the admitted %i simultaneous requests and checkpoints out-of-order responses',
  async (slots) => {
    const f = controlledLearning(slots === 1 ? undefined : slots)
    const id = await f.start(5)
    await vi.waitFor(() => expect(f.sent).toHaveLength(slots), concurrentWait)
    expect(f.peak()).toBe(slots)
    // Let the other paid reads finish ahead of the first; all are durable and no draft cursor jumps.
    for (const source of f.sent.slice(1)) f.releases.get(source)!.answer()
    if (slots > 1)
      await vi.waitFor(() => {
        expect(f.repo.getJob(id)!.checkpoint.ahead).toMatchObject({ 1: { state: 'received' } })
        expect(f.repo.getJob(id)!.progress.completed).toBe(0)
      })
    f.releases.get(f.sent[0]!)!.answer()
    await vi.waitFor(() => {
      for (const held of f.releases.values()) held.answer()
      expect(f.repo.getJob(id)?.status).toBe('succeeded')
    }, concurrentWait)
    expect(f.sent).toEqual(f.sources)
    expect(f.peak()).toBe(slots)
    expect(f.repo.getJob(id)!.progress).toEqual({ completed: 5, total: 5 })
  },
  15000,
)

it('restores an already received second response after disconnection on the first, without replaying it', async () => {
  const f = controlledLearning(2)
  const id = await f.start(2)
  await vi.waitFor(() => expect(f.sent).toHaveLength(2), concurrentWait)
  f.releases.get(f.sent[1]!)!.answer()
  await vi.waitFor(() =>
    expect(f.repo.getJob(id)!.checkpoint.ahead).toMatchObject({ 1: { state: 'received' } }),
  )
  const stored = f.repo.getJob(id)!
  const view = productLearningJobView(f.repo, stored)
  expect(view.checkpoint).not.toHaveProperty('ahead')
  expect(stored.checkpoint).toHaveProperty('ahead')
  f.releases.get(f.sent[0]!)!.fail(Error('uncertain after send'))
  await vi.waitFor(() => expect(f.repo.getJob(id)!.status).toBe('needs-confirmation'))
  await expect(f.learner.resume('s', id)).rejects.toThrow('结果不确定')
  await f.learner.resolveUncertain('s', id, 'skip')
  await vi.waitFor(() =>
    expect(f.repo.getJob(id)).toMatchObject({
      status: 'succeeded',
      progress: { completed: 2, total: 2 },
      checkpoint: { skipped: 1 },
    }),
  )
  expect(f.sent).toHaveLength(2)
  expect(new Set(f.sent).size).toBe(2)
}, 15000)

it('requires a separate decision for each unknown call after restart, even when both were in flight', async () => {
  const f = controlledLearning(2)
  const id = await f.start(2)
  await vi.waitFor(() => expect(f.sent).toHaveLength(2), concurrentWait)
  f.learner.dispose()
  for (const call of f.releases.values()) call.answer()
  await f.learner.quiesceStore('s')
  const restored = createKnowledgeLearner({
    repository: f.repo,
    getStore: () => ({ platform: 'pdd-web' }),
    assertActive() {},
    changed() {},
    model: f.port,
  })
  cleanup.push(() => restored.dispose())
  await restored.resolveUncertain('s', id, 'skip')
  expect(f.repo.getJob(id)).toMatchObject({
    status: 'needs-confirmation',
    progress: { completed: 1, total: 2 },
    checkpoint: { index: 1, state: 'submitted' },
  })
  await expect(restored.resume('s', id)).rejects.toThrow('结果不确定')
  await restored.resolveUncertain('s', id, 'skip')
  await vi.waitFor(() =>
    expect(f.repo.getJob(id)).toMatchObject({ status: 'succeeded', checkpoint: { skipped: 2 } }),
  )
  expect(f.sent).toHaveLength(2)
}, 15000)

it('keeps a second item rate deadline independent and does not replay the successful first item', async () => {
  const f = controlledLearning(2)
  const id = await f.start(2)
  await vi.waitFor(() => expect(f.sent).toHaveLength(2), concurrentWait)
  const earliest = Date.now() + 300
  f.releases.get(f.sent[1]!)!.fail(unbilledRateLimit(300))
  await vi.waitFor(() =>
    expect(f.repo.getJob(id)!.checkpoint.ahead).toMatchObject({
      1: { state: 'ready', rateLimitRetryAt: expect.any(Number) },
    }),
  )
  f.releases.get(f.sent[0]!)!.answer()
  await vi.waitFor(() => expect(f.sent).toHaveLength(3), concurrentWait)
  expect(Date.now()).toBeGreaterThanOrEqual(earliest)
  expect(f.sent).toEqual([f.sources[0], f.sources[1], f.sources[1]])
  f.releases.get(f.sent[2]!)!.answer()
  expect((await settled(f.repo, id)).status).toBe('succeeded')
}, 15000)

it('honors a live policy decrease before the second paid call', async () => {
  const f = controlledLearning(2)
  f.policy.mockImplementation(async () => ({
    policyVersion: 7,
    maxCallsPerProduct: 20,
    maxTokens: 2048,
    maxConcurrency: f.sent.length ? 1 : 2,
  }))
  const id = await f.start(2)
  await vi.waitFor(() => expect(f.sent).toHaveLength(1), concurrentWait)
  await new Promise((resolve) => setTimeout(resolve, 160))
  expect(f.sent).toHaveLength(1)
  f.releases.get(f.sent[0]!)!.answer()
  await vi.waitFor(() => expect(f.sent).toHaveLength(2), concurrentWait)
  f.releases.get(f.sent[1]!)!.answer()
  expect((await settled(f.repo, id)).status).toBe('succeeded')
  expect(f.peak()).toBe(1)
}, 15000)

it.each(['pause', 'cancel'] as const)(
  'keeps %s effective with two in-flight responses',
  async (action) => {
    const f = controlledLearning(2)
    const id = await f.start(3)
    await vi.waitFor(() => expect(f.sent).toHaveLength(2), concurrentWait)
    f.learner[action]('s', id)
    f.releases.get(f.sent[1]!)!.answer()
    f.releases.get(f.sent[0]!)!.fail(unbilledRateLimit(10))
    await f.learner.quiesceStore('s')
    expect(f.sent).toHaveLength(2)
    const job = f.repo.getJob(id)!
    expect(job.status).toBe(action === 'pause' ? 'paused' : 'cancelled')
    if (action === 'pause') {
      expect(job.checkpoint.ahead).toMatchObject({ 1: { state: 'received' } })
      await f.learner.resume('s', id)
      await vi.waitFor(() => {
        for (const held of f.releases.values()) held.answer()
        expect(f.repo.getJob(id)?.status).toBe('succeeded')
      }, concurrentWait)
      expect(f.sent.filter((source) => source === f.sources[1])).toHaveLength(1)
    }
  },
  15000,
)
