import { platformFixtureRoot } from './helpers/platform-isolation'
import { isolatePlatformCases } from './helpers/platform-isolation'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { createKnowledgeCollector } from '../electron/knowledge/collector'
import { createKnowledgePipelineCoordinator } from '../electron/knowledge/pipeline'
import {
  createXianyuCollectionProvider,
  type XianyuCatalogSnapshot,
} from '../electron/knowledge/xianyu-catalog'

const cleanup: (() => void)[] = []
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn())
})
function fixture() {
  const directory = mkdtempSync(join(platformFixtureRoot(), 'fish-knowledge-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repository = createKnowledgeRepository({ directory, workspaceId: 'w' })
  cleanup.push(() => repository.dispose())
  const items = Array.from({ length: 31 }, (_, i) => ({ productId: String(i), title: '商品' + i }))
  const read = vi.fn(
    async (): Promise<XianyuCatalogSnapshot> => ({
      sellerId: '99',
      items,
      complete: true,
      total: 31,
    }),
  )
  const detail = vi.fn(async (_store: string, sellerId: string, id: string) => ({
    sellerId,
    productId: id,
    title: '商品' + id,
    description: '实页描述',
    attributes: [],
    images: [],
    price: '19.50',
    capturedAt: 1000,
    sourceUrl: 'https://www.goofish.com/item?id=' + id,
  }))
  const provider = createXianyuCollectionProvider({
    available: () => true,
    identity: async () => '99',
    read,
    detail,
    async readImage() {
      throw Error('unexpected image')
    },
  })
  const pipeline = createKnowledgePipelineCoordinator()
  pipeline.register(
    createKnowledgeCollector({
      repository,
      provider,
      supportsXianyu: true,
      readImage: provider.readProductImage,
      assertActive() {},
      getStore: (id) => (id === 'fish' ? { id, platform: 'xianyu' } : undefined),
    }),
  )
  cleanup.push(() => pipeline.dispose())
  return { pipeline, repository, items, read, detail }
}
const input = { action: 'catalog' as const, storeId: 'fish', cursor: '', search: '' }
it.each(['\u5546\u54c1\uff13\uff10', '\u5546\u54c130'])(
  'keeps all seller rows, filters and detects incomplete snapshots %s',
  async (search) => {
    const { pipeline, items, read } = fixture()
    expect(await pipeline.request({ action: 'capabilities', storeId: 'fish' })).toMatchObject({
      catalog: true,
      collect: true,
      dailyCheck: false,
    })
    expect(await pipeline.request(input)).toMatchObject({
      items,
      total: 31,
      complete: true,
      nextCursor: null,
    })
    expect(await pipeline.request({ ...input, search })).toMatchObject({
      items: [items[30]],
      total: 1,
    })
    await expect(pipeline.request({ ...input, storeId: 'other' })).rejects.toThrow()
    read.mockResolvedValueOnce({
      sellerId: '99',
      items: items.slice(0, 3),
      complete: false,
      total: 31,
    })
    expect(await pipeline.request(input)).toMatchObject({ complete: false, total: 31 })
  },
)
it('drops a directory arriving after the store was removed', async () => {
  const { pipeline, read } = fixture()
  let finish!: () => void
  read.mockImplementationOnce(async () => {
    await new Promise<void>((r) => {
      finish = r
    })
    return { sellerId: '99', items: [], total: 0, complete: true }
  })
  const pending = pipeline.request(input)
  await vi.waitFor(() => expect(finish).toBeDefined())
  pipeline.removeStore('fish')
  finish()
  await expect(pending).rejects.toThrow()
})
it('imports only selected details and resumes at the interrupted item', async () => {
  const { pipeline, repository, detail } = fixture()
  const catalog = await pipeline.request(input)
  const start = {
    action: 'start' as const,
    kind: 'collect' as const,
    storeId: 'fish',
    bindingIds: [],
    sourceIds: [],
    catalog: {
      identityVersion: catalog.identityVersion,
      scopeToken: catalog.scopeToken,
      allMatching: false,
      total: 31,
      productIds: ['0', '30'],
    },
  }
  await expect(
    pipeline.request({ ...start, catalog: { ...start.catalog, productIds: ['999'] } }),
  ).rejects.toThrow()
  const good = detail.getMockImplementation()!
  detail.mockImplementationOnce(good).mockRejectedValueOnce(Error('人工验证'))
  const { jobId } = await pipeline.request(start)
  await vi.waitFor(() => expect(repository.getJob(jobId)?.status).toBe('paused'), { timeout: 5000 })
  expect(repository.listBindings().map((b) => b.productId)).toEqual(['0'])
  await pipeline.request({ action: 'resume', storeId: 'fish', jobId })
  await vi.waitFor(() => expect(repository.getJob(jobId)?.status).toBe('succeeded'), {
    timeout: 5000,
  })
  expect(
    repository
      .listBindings()
      .map((b) => b.productId)
      .sort(),
  ).toEqual(['0', '30'])
  expect(detail.mock.calls.map((c) => c[2])).toEqual(['0', '30', '30'])
  const sources = repository.listSources({
    bindingId: repository.replyBinding('fish', '30', '')!.id,
  })
  expect(sources.find((s) => s.label === '平台静态资料')).toMatchObject({
    locator: { url: 'https://www.goofish.com/item?id=30' },
  })
  expect(sources.find((s) => s.label === '平台动态快照')?.text).toContain('19.50')
  expect(sources.find((s) => s.label === '平台静态资料')?.text).not.toContain('19.50')
  expect(JSON.parse(sources.find((s) => s.label === '平台静态资料')!.text)).not.toHaveProperty(
    'skus',
  )
})

it('keeps historical SKU availability unknown and persists verified detail omissions', async () => {
  const { pipeline, repository, detail } = fixture()
  const canonicalId = repository.saveCanonical({ title: '商品0' }).id
  const sku = repository.bindProduct({
    canonicalId,
    storeId: 'fish',
    productId: '0',
    skuId: 'previous',
    title: '已有规格',
  })
  const { identityVersion, scopeToken } = await pipeline.request(input)
  detail
    .mockImplementationOnce(detail.getMockImplementation()!)
    .mockImplementationOnce(async (store, sellerId, id) => ({
      ...(await detail.getMockImplementation()!(store, sellerId, id)),
      partialNote: '部分属性未取得',
    }))
  const { jobId } = await pipeline.request({
    action: 'start',
    kind: 'collect',
    storeId: 'fish',
    bindingIds: [],
    sourceIds: [],
    catalog: { identityVersion, scopeToken, allMatching: false, total: 31, productIds: ['0', '1'] },
  })
  await vi.waitFor(() => expect(repository.getJob(jobId)?.status).toBe('needs-confirmation'), {
    timeout: 5000,
  })
  expect(
    repository.listSources({ bindingId: sku.id }).some((s) => s.text.includes('not-listed')),
  ).toBe(false)
  const sources = repository.listSources({
    bindingId: repository.replyBinding('fish', '1', '')!.id,
  })
  expect(JSON.parse(sources.find((s) => s.label === '平台采集范围')!.text)).toMatchObject({
    detailStatus: 'partial',
    detailNote: '部分属性未取得',
  })
})

isolatePlatformCases()
