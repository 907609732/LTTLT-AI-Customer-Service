import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { readPlatformProductSnapshot } from '../electron/knowledge-platform-products'
import {
  createKnowledgePipelineAssembly,
  type KnowledgeCollectionProvider,
} from '../electron/runtime/knowledge-pipeline-assembly'
import type { KnowledgeCatalogPage } from '../src/shared/contracts/knowledge-pipeline'
import type { PlatformLearningProduct } from '../src/shared/contracts/platform-learning'

vi.mock('electron', () => ({ dialog: { showOpenDialog: vi.fn() } }))
const cleanup: (() => void)[] = []
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
)
function database() {
  const directory = mkdtempSync(join(tmpdir(), 'lingtu-jd-collector-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repository = createKnowledgeRepository({ directory, workspaceId: 'fixture' })
  cleanup.push(() => repository.dispose())
  return { directory, repository }
}
const platformOf = (id: string) =>
  ['a', 'b'].includes(id)
    ? { id, platform: 'jd' }
    : id === 'p'
      ? { id, platform: 'pdd-web' }
      : undefined

it('删除本地店铺时清除旧版遗留的京麦身份绑定，不影响其他店铺', () => {
  const { repository } = database()
  repository.setMetadata('jd-seller:a', 'one')
  repository.setMetadata('jd-seller:b', 'two')
  repository.purgeStore('a')
  expect(repository.getMetadata('jd-seller:a')).toBeNull()
  expect(repository.getMetadata('jd-seller:b')).toBe('two')
})

function fixture() {
  const { repository } = database()
  const state = {
    total: 3,
    seller: 'seller-one',
    skip: '',
    fault: '',
    withImage: false,
    skuPrices: [] as string[],
    beforeImage: async () => {},
  }
  const ids = ['101', '102', '103']
  const details: string[] = []
  const product = (id: string): PlatformLearningProduct => ({
    id,
    title: '同名商品',
    description: '可核对的原料',
    specifications: '规格原文',
  })
  const jd: KnowledgeCollectionProvider = {
    identity: async (id) => ({
      storeId: id,
      platform: 'jd',
      accountId: 'local',
      platformStoreId: state.seller,
    }),
    collectProducts: async ({ identity, catalogOnly, productIds }) => {
      const base = {
        identity,
        capturedAt: 12345,
        nextCursor: null,
        exhausted: true,
        scope: '已核对京麦在售商品',
        rangeComplete: true,
      }
      if (catalogOnly)
        return {
          ...base,
          items: ids.map(product),
          total: state.total,
          rangeComplete: state.total === ids.length,
        }
      const id = productIds![0]!
      details.push(id)
      if (state.fault === id) throw Error('京麦后台会话失效')
      if (state.skip === id)
        return {
          ...base,
          items: [],
          rangeComplete: false,
          scope: '京麦商品详情不可用；已跳过并保留原资料',
        }
      const item = product(id),
        sourceUrl = 'https://wares-jdm.jd.com/list/AllWare'
      return {
        ...base,
        items: [
          {
            ...item,
            sourceUrl,
            platformDetail: {
              productId: id,
              title: item.title,
              description: item.description,
              attributes: [],
              merchantCode: '',
              skus: state.skuPrices.map((price, index) => ({
                skuId: String(900 + index),
                price,
                stock: null,
                specs: [{ name: '规格', value: String(index + 1) }],
                merchantCode: '',
                barcode: '',
              })),
              skuInventoryKnown: false,
              listingPrice: '29.80',
              images: state.withImage ? ['https://img10.360buyimg.com/mock.png'] : [],
              sourceUrl,
              capturedAt: base.capturedAt,
              detailStatus: 'complete',
              detailNote: '',
            },
          },
        ],
      }
    },
    readProductImage: async () => {
      await state.beforeImage()
      return { bytes: new Uint8Array([1]), mimeType: 'image/png' }
    },
  }
  const unsupported = vi.fn(async (): Promise<never> => {
    throw Error('其他平台提供器')
  })
  const onJdCollectionLog = vi.fn<(storeId: string, text: string) => void>()
  const assembly = createKnowledgePipelineAssembly({
    workspaceId: 'fixture',
    repository,
    jdProvider: jd,
    provider: {
      identity: unsupported,
      collectProducts: unsupported,
      readProductImage: unsupported,
    },
    knowledge: {
      setPipeline() {},
      assertStore() {},
      complete: async () => {
        throw Error('采集不应调用模型')
      },
      vision: () => ({ supported: false, reason: '', maxImages: 0 }),
      modelIdentity: () => 'offline',
      modelMinimumIntervalMs: () => 0,
    },
    assertActive() {},
    getStore: platformOf,
    conversations: () => [],
    dailyAvailable: () => false,
    dailyStores: () => [],
    changed() {},
    onJdCollectionLog,
  })
  const { pipeline } = assembly
  cleanup.push(() => {
    assembly.daily.dispose()
    pipeline.dispose()
  })
  const catalog = (storeId: string) => pipeline.request({ action: 'catalog', storeId })
  const start = (
    storeId: string,
    page: KnowledgeCatalogPage,
    productIds: string[],
    allMatching = false,
  ) =>
    pipeline.request({
      action: 'start',
      kind: 'collect',
      storeId,
      catalog: {
        identityVersion: page.identityVersion,
        scopeToken: page.scopeToken,
        total: page.total,
        productIds,
        allMatching,
      },
    })
  async function settled(id: string) {
    await vi.waitFor(() => {
      expect(['queued', 'running']).not.toContain(repository.getJob(id)?.status)
    })
    return repository.getJob(id)!
  }
  return { repository, state, ids, pipeline, details, unsupported, catalog, start, settled, onJdCollectionLog }
}

it('目录按平台路由；不完整范围拒绝全选，跨店范围不可复用，只取逐项勾选的详情', async () => {
  const f = fixture()
  f.state.total = 4
  expect(await f.pipeline.request({ action: 'capabilities', storeId: 'a' })).toMatchObject({
    catalog: true,
    collect: true,
    dailyCheck: false,
  })
  const catalog = await f.catalog('a')
  expect(catalog).toMatchObject({ total: 4, complete: false })
  expect(f.details).toEqual([])
  await expect(f.start('a', catalog, [], true)).rejects.toThrow('范围或总量尚未核对')
  await expect(f.start('b', catalog, ['102'])).rejects.toThrow('身份或范围')
  const job = await f.settled((await f.start('a', catalog, ['102', '102'])).jobId)
  expect(job.status).toBe('succeeded')
  expect(f.details).toEqual(['102'])
  expect(f.unsupported).not.toHaveBeenCalled()
  await expect(f.catalog('p')).rejects.toThrow('其他平台提供器')
  expect(f.unsupported).toHaveBeenCalledTimes(1)
})

it('京麦报告记录已核对的 SKU 数量，不把未知库存当作零库存', async () => {
  const f = fixture()
  f.state.skuPrices = ['19.90', '29.90']
  const catalog = await f.catalog('a')
  const job = await f.settled((await f.start('a', catalog, ['101'])).jobId)
  expect(job.status).toBe('succeeded')
  expect(job.checkpoint.results).toEqual([
    expect.objectContaining({ productId: '101', skuCount: 2, skuPrices: 2, skuStocks: 0 }),
  ])
})

it('五件京麦商品批量入库后能回读详情、规格、价格和图片，任务报告不把未知库存算作零库存', async () => {
  const f = fixture()
  f.ids.push('104', '105')
  f.state.total = 5
  f.state.withImage = true
  f.state.skuPrices = ['19.90', '29.90']
  const catalog = await f.catalog('a')
  expect(catalog).toMatchObject({ complete: true, total: 5, nextCursor: null })
  const passed = await f.settled((await f.start('a', catalog, f.ids)).jobId)
  expect(passed).toMatchObject({ status: 'succeeded', error: '', progress: { completed: 5, total: 5 } })
  expect(f.details).toEqual(f.ids)
  expect(passed.checkpoint.results).toEqual(f.ids.map(productId => expect.objectContaining({
    productId, detail: 'complete', skuCount: 2, skuPrices: 2, skuStocks: 0,
    acquiredImages: 1, expectedImages: 1, limitations: [],
  })))
  for (const productId of f.ids) {
    const binding = f.repository.replyBinding('a', productId, '')!
    expect(readPlatformProductSnapshot(f.repository, 'a', binding.id, productId)?.detail).toMatchObject({
      productId, skuInventoryKnown: false,
      skus: [
        { skuId: '900', price: '19.90', stock: null, specs: [{ name: '规格', value: '1' }] },
        { skuId: '901', price: '29.90', stock: null, specs: [{ name: '规格', value: '2' }] },
      ],
    })
    expect(f.repository.listProducts({ storeId: 'a', search: productId })).toMatchObject({
      total: 1, items: [{ binding: { productId }, productSummary: { skuCount: 2 }, imageAssetIds: [expect.any(String)] }],
    })
  }
  expect(f.repository.summary('a').entries).toBe(0)
})

it('单件失败保留原资料、手工同名来源与绑定，只把成功商品计入已采集；恢复只重试失败件', async () => {
  const f = fixture(),
    a = await f.catalog('a')
  await f.settled((await f.start('a', a, ['101'])).jobId)
  const binding = f.repository.replyBinding('a', '101', '')!
  const manual = f.repository.saveSource({
    kind: 'manual',
    storeId: 'a',
    bindingId: binding.id,
    label: '平台目录快照',
    text: '手工资料',
  })
  const original = f.repository.listSources({ bindingId: binding.id })
  f.state.skip = '101'
  const job = await f.settled((await f.start('a', a, ['101', '102'])).jobId)
  expect(job).toMatchObject({
    status: 'needs-confirmation',
    progress: { completed: 1, total: 2 },
    checkpoint: { completedIds: ['102'] },
  })
  expect(job.checkpoint.results).toEqual([
    expect.objectContaining({
      productId: '101',
      detail: 'unavailable',
      limitations: [expect.stringContaining('已跳过')],
    }),
    expect.objectContaining({ productId: '102', detail: 'complete' }),
  ])
  expect(job.error).toContain('101：')
  expect(f.repository.listSources({ bindingId: binding.id })).toEqual(original)
  expect(f.repository.replyBinding('a', '102', '')!.id).not.toBe(binding.id)
  expect(f.repository.summary('a').entries).toBe(0)
  f.state.skip = ''
  f.details.length = 0
  await f.pipeline.request({ action: 'resume', storeId: 'a', jobId: job.id })
  expect((await f.settled(job.id)).status).toBe('succeeded')
  expect(f.details).toEqual(['101'])
  expect(f.repository.getSource(manual.id)).toEqual(manual)
  expect(f.repository.replyBinding('a', '101', '')!.id).toBe(binding.id)
  expect(f.repository.listSources({ bindingId: binding.id }).map((s) => s.id)).toEqual(
    original.map((s) => s.id),
  )
  expect(
    f.repository.listSources({ bindingId: binding.id }).find((s) => s.label === '平台静态资料')
      ?.locator.url,
  ).toBe('https://wares-jdm.jd.com/list/AllWare')
  const b = await f.catalog('b')
  await f.settled((await f.start('b', b, ['101'])).jobId)
  expect(f.repository.replyBinding('b', '101', '')!.canonicalId).not.toBe(binding.canonicalId)
})

it.each(['切店', '取消'] as const)(
  '%s发生在最后一张图片读取期间，不保存商品、图片或来源',
  async (action) => {
    const f = fixture(),
      page = await f.catalog('a')
    let release!: () => void, entered!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const reading = new Promise<void>((resolve) => {
      entered = resolve
    })
    f.state.withImage = true
    f.state.beforeImage = async () => {
      entered()
      await blocked
    }
    const { jobId } = await f.start('a', page, ['101', '102'])
    await reading
    if (action === '切店') f.state.seller = 'changed'
    else await f.pipeline.request({ action: 'cancel', storeId: 'a', jobId })
    release()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const job = await f.settled(jobId)
    expect(job.status).toBe(action === '取消' ? 'cancelled' : 'paused')
    if (action === '切店') expect(job.error).toContain('身份已变化')
    expect(f.details).toEqual(['101'])
    expect(f.repository.listBindings()).toEqual([])
    expect(f.repository.listSources()).toEqual([])
    expect(f.repository.rows('assets')).toEqual([])
  },
)

it('详情系统错误暂停整批而不是当成单件失败继续', async () => {
  const f = fixture()
  f.state.fault = '101'
  const job = await f.settled((await f.start('a', await f.catalog('a'), ['101', '102'])).jobId)
  expect(job).toMatchObject({ status: 'paused', error: '京麦后台会话失效' })
  expect(f.onJdCollectionLog.mock.calls).toEqual([
    ['a', '京麦在售目录：开始核对店铺窗口并读取商品列表'],
    ['a', '京麦在售目录：已核对 3/3 件；目录完整'],
    ['a', expect.stringContaining('本轮选择 2 件商品')],
    ['a', '采集商品：开始读取商品 101'],
    ['a', '京麦采集暂停：已处理 0/2 件；正在处理商品 101；京麦后台会话失效'],
  ])
  expect(f.details).toEqual(['101'])
  expect(f.repository.listSources()).toEqual([])
})
