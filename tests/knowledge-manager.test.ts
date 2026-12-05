import {
  createKnowledgeTestDirectory,
  deferredKnowledgeResult as deferred,
} from './helpers/knowledge-harness'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import { afterEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { useKnowledgeManager } from '../src/modules/knowledge/manager-controller'
import type {
  KnowledgeDraftInput,
  KnowledgeEntry,
  KnowledgeProductCard,
  KnowledgeVersion,
  KnowledgeJob,
} from '../src/shared/contracts/knowledge'
import KnowledgeCatalogDialog from '../src/modules/knowledge/components/KnowledgeCatalogDialog.vue'
import KnowledgeProductCards from '../src/modules/knowledge/components/KnowledgeProductCards.vue'
import KnowledgeJobProgress from '../src/modules/knowledge/components/KnowledgeJobProgress.vue'
import KnowledgeProductPackage from '../src/modules/knowledge/components/KnowledgeProductPackage.vue'
import KnowledgeToolbar from '../src/modules/knowledge/components/KnowledgeToolbar.vue'
import KnowledgeStoreSelect from '../src/modules/knowledge/components/KnowledgeStoreSelect.vue'
import KnowledgeManagerView from '../src/modules/knowledge/components/KnowledgeManagerView.vue'
import { rmSync } from 'node:fs'

import { join } from 'node:path'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { inspectKnowledgeBackup, restoreKnowledgeBackup } from '../electron/knowledge/backup'
const fake = vi.hoisted(() => ({
  asset: vi.fn(),
  library: vi.fn(),
  importMedia: vi.fn(),
  query: vi.fn(),
  general: vi.fn(),
  command: vi.fn(),
  saveDraft: vi.fn(),
  publish: vi.fn(),
  pipeline: vi.fn(),
  context: vi.fn(),
  hide: vi.fn(),
  onContext: vi.fn(),
  onCloseRequest: vi.fn(),
  productReplyRequests: vi.fn(),
  backup: vi.fn(),
  restorePreview: vi.fn(),
  clearPreview: vi.fn(),
  clear: vi.fn(),
  restore: vi.fn(),
  productProfile: vi.fn(),
  productPackage: vi.fn(),
  productPackageImages: vi.fn(),
  saveProductProfile: vi.fn(),
}))
it('shows the saved shop product code on the knowledge card', () => {
  const directory = createKnowledgeTestDirectory('knowledge-card-code-')
  const repository = createKnowledgeRepository({ directory, workspaceId: 'w' })
  try {
    const canonical = repository.saveCanonical({ title: '商品' })
    repository.bindProduct({
      canonicalId: canonical.id,
      storeId: 's',
      productId: '123',
      title: '商品',
    })
    const card = repository.listProducts({ storeId: 's' }).items[0]!
    card.productSummary!.code = 'XM-YSP'
    const wrapper = mount(KnowledgeProductCards, {
      props: {
        products: [card],
        selection: [],
        page: 0,
        canLearn: false,
        loadAsset: async () => '',
      },
    })
    expect(wrapper.text()).toContain('XM-YSP')
    wrapper.unmount()
  } finally {
    repository.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})
it('renders a catalog table with thumbnail, explicit product ID, actual merchant code and missing-code state', async () => {
  const load = vi.fn(async () => 'data:image/png;base64,cG5n')
  const wrapper = mount(KnowledgeCatalogDialog, {
    props: {
      catalog: {
        identityVersion: 'i',
        scopeToken: 's',
        items: [
          { productId: '123', title: '商品一', merchantCode: 'XM-YSP', hasThumbnail: true },
          { productId: '456', title: '商品二', merchantCode: '' },
        ],
        nextCursor: null,
        total: 2,
        complete: true,
        range: '在售',
      },
      storeName: '米配匠',
      search: '',
      busy: false,
      selected: [],
      all: false,
      loadThumbnail: load,
    },
  })
  await flushPromises()
  expect(wrapper.get('thead').text()).toContain('商品 ID')
  expect(wrapper.get('thead').text()).toContain('商品编码')
  expect(wrapper.get('tbody').text()).toContain('XM-YSP')
  expect(wrapper.get('tbody').text()).toContain('暂无编码')
  expect(wrapper.get('tbody').text()).toContain('123')
  expect(wrapper.find('img').exists()).toBe(true)
  expect(load).toHaveBeenCalledWith('123')
  await wrapper.get('img').trigger('error')
  expect(wrapper.get('tbody').text()).toContain('不可用')
  await wrapper.get('tbody input[type="checkbox"]').setValue(true)
  expect(wrapper.emitted('update:selected')?.at(-1)).toEqual([['123']])
  wrapper.unmount()
})
vi.mock('../src/modules/knowledge/manager-service', () => ({ createKnowledgeClient: () => fake }))
enableAutoUnmount(afterEach)
afterEach(() => vi.clearAllMocks())
it('首次快照未完成就离开时，不再注册已卸载知识库的订阅', async () => {
  const late = deferred<void>()
  let refresh: ReturnType<typeof vi.spyOn> | undefined
  const { wrapper } = await setup(true, false, () => {
    refresh = vi.spyOn(useRuntimeStore(), 'refresh').mockImplementationOnce(() => late.promise)
  })
  wrapper.unmount()
  late.resolve()
  await flushPromises()
  expect(fake.onContext).not.toHaveBeenCalled()
  expect(fake.onCloseRequest).not.toHaveBeenCalled()
  refresh?.mockRestore()
})

function savedVersion(input: KnowledgeDraftInput, revision = 1): KnowledgeVersion {
  return {
    id: input.id || 'saved',
    revision,
    scope: input.scope,
    question: input.question,
    answer: input.answer,
    keywords: input.keywords || [],
    field: input.field || 'fact',
    origin: input.origin || 'manual',
    conflictKey: input.conflictKey || input.question,
    sourceRefs: input.sourceRefs || [],
    expiresAt: input.expiresAt ?? null,
    updatedAt: revision,
  }
}
async function setup(controller = false, canLearn = false, prepare?: () => void) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const runtime = useRuntimeStore()
  runtime.snapshot.workspaceId = 'w'
  runtime.snapshot.stores = ['a', 'b'].map((id) => ({
    id,
    storeName: id,
    platform: 'pdd-web',
    group: '',
    aiEnabled: false,
    runtime: { open: false, online: false },
  }))
  runtime.selectedStoreId = 'a'
  fake.saveDraft
    .mockReset()
    .mockImplementation(async (input: KnowledgeDraftInput) =>
      savedVersion(input, (input.expectedRevision || 0) + 1),
    )
  fake.hide.mockReset().mockResolvedValue(undefined)
  fake.publish.mockReset().mockResolvedValue({ affectedBindings: [] })
  fake.productReplyRequests.mockReset().mockResolvedValue([])
  fake.productPackage.mockReset().mockResolvedValue({
    state: { revision: 0, authoritative: false, withdrawn: false },
    draft: null,
    published: null,
  })
  fake.productPackageImages.mockReset().mockResolvedValue([])
  fake.backup.mockReset().mockResolvedValue({ directory: 'test-backup' })
  fake.productProfile.mockReset()
  fake.saveProductProfile.mockReset()
  fake.context.mockResolvedValue({ workspaceId: 'w', storeId: 'a', revision: 1 })
  fake.onContext.mockReturnValue(() => {})
  fake.onCloseRequest.mockReturnValue(() => {})
  fake.pipeline.mockResolvedValue({
    catalog: false,
    collect: false,
    import: false,
    learn: canLearn,
    dailyCheck: false,
    reason: '未接入',
  })
  fake.general.mockResolvedValue({ items: [], total: 0, revision: 1 })
  fake.query.mockImplementation(async (input: { type: string }) =>
    input.type === 'summary'
      ? {
          products: 0,
          entries: 0,
          pending: 0,
          jobs: 0,
          misses: 0,
          readOnly: false,
          migration: { error: '' },
        }
      : input.type === 'settings'
        ? { dynamicTtlMinutes: 60, dailyCheckTime: '09:00', dailyCheckEnabled: true }
        : { items: [], total: 0, revision: 1 },
  )
  prepare?.()
  let manager: ReturnType<typeof useKnowledgeManager> | undefined
  const root = controller
    ? defineComponent({
        setup() {
          manager = useKnowledgeManager()
          return () => h('div')
        },
      })
    : KnowledgeManagerView
  const wrapper = mount(root, { global: { plugins: [pinia] } })
  await flushPromises()
  return { wrapper, runtime, manager }
}
it('collapses the completed batch into one receipt and hides the older empty attempt', async () => {
  const { wrapper } = await setup(false, false, () => {
    const original = fake.query.getMockImplementation()!
    const results = ['甲', '乙', '丙'].map((title, index) => ({
      productId: String(index + 1),
      title,
      detail: 'partial',
      skuCount: 1,
      skuPrices: 1,
      skuStocks: 1,
      acquiredImages: 0,
      expectedImages: 0,
      limitations: index < 2 ? ['商品属性待核对'] : [],
    }))
    const base = {
      storeId: 'a',
      kind: 'collect',
      payload: {},
      updatedAt: 1,
      revision: 1,
      error: '',
    }
    const items = [
      {
        ...base,
        id: 'old',
        createdAt: 1,
        status: 'paused',
        progress: { completed: 0, total: 27 },
        checkpoint: {},
      },
      {
        ...base,
        id: 'batch',
        createdAt: 2,
        status: 'needs-confirmation',
        progress: { completed: 27, total: 27 },
        checkpoint: { results },
      },
      {
        ...base,
        id: 'single',
        createdAt: 3,
        status: 'succeeded',
        progress: { completed: 1, total: 1 },
        checkpoint: {},
      },
    ]
    fake.query.mockImplementation(async (input) =>
      input.type === 'jobs' ? { items, total: 3, revision: 1 } : original(input),
    )
  })
  const details = wrapper.get('.collection-receipt details')
  expect(details.attributes('open')).toBeUndefined()
  expect(details.get('summary').text()).toBe('已采集 27 件商品 · 2 件待确认')
  expect(details.findAll('li strong').map((row) => row.text())).toEqual(['甲', '乙'])
  expect(wrapper.find('.knowledge-inline-status').exists()).toBe(false)
  wrapper.unmount()
})
it('removes the header subtitle and the capability explanation row', async () => {
  const reason = '仅采集原料；学习与审核发布独立执行'
  const { wrapper } = await setup(false, false, () => {
    fake.pipeline.mockResolvedValue({
      catalog: true,
      collect: false,
      import: false,
      learn: false,
      dailyCheck: false,
      reason,
    })
  })
  expect(wrapper.get('.knowledge-top').text()).toContain('知识库')
  expect(wrapper.get('.knowledge-top').text()).not.toContain('审核后使用')
  expect(wrapper.text()).not.toContain(reason)
  expect(wrapper.find('p.capability').exists()).toBe(false)
  wrapper.unmount()
})
function productCard(id: string, title: string): KnowledgeProductCard {
  return {
    canonical: { id: `canonical-${id}`, title, code: '', revision: 1, updatedAt: 1 },
    binding: {
      id,
      canonicalId: `canonical-${id}`,
      storeId: 'a',
      productId: id,
      skuId: '',
      title,
      revision: 1,
      active: true,
      updatedAt: 1,
    },
    sources: 0,
    approved: 0,
    drafts: 0,
    sourceSummary: { count: 0, kinds: [], thumbnailAssetId: null },
  }
}
it('商品卡保留资料编辑与训练场，知识点窗口没有独立商品训练标签', async () => {
  const card = productCard('experiment', '隔离商品')
  const { wrapper } = await setup(false, true, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) => {
      if (input.type === 'products') return { items: [card], total: 1, revision: 1 }
      if (input.type === 'detail')
        return { canonical: card.canonical, bindings: [card.binding], entries: [], sources: [] }
      return original(input)
    })
    fake.productPackage.mockReset().mockRejectedValue(new Error('隔离测试尚未训练该商品'))
  })
  // 整理入口统一在商品编辑工作区。
  expect(wrapper.find('[data-testid="product-edit"]').exists()).toBe(true)
  expect(fake.publish).not.toHaveBeenCalled()
  expect(
    fake.pipeline.mock.calls.some(
      ([input]) => input.action === 'product-start' || input.action === 'train-product-knowledge',
    ),
  ).toBe(false)
  expect(wrapper.get('[data-testid="product-training"]').text()).toBe('AI训练场')
  await wrapper.get('[data-testid="product-edit"]').trigger('click')
  await flushPromises()
  const organize = wrapper.findAll('button').find((button) => button.text() === '整理知识库')!
  await organize.trigger('click')
  await flushPromises()
  expect(wrapper.find('[aria-label="编辑图片与AI训练内容"]').exists()).toBe(true)
  expect(wrapper.findAll('[role="dialog"]')).toHaveLength(1)
  await wrapper.get('.knowledge-workspace-save').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="product-knowledge"]').trigger('click')
  await flushPromises()
  expect(wrapper.find('[data-testid="knowledge-detail-training"]').exists()).toBe(false)
  expect(fake.productPackage).not.toHaveBeenCalled()
  const actions = fake.pipeline.mock.calls.map(([input]) => input.action)
  expect(actions).not.toContain('train-product-knowledge')
  expect(actions).not.toContain('product-start')
  wrapper.unmount()
})

it('shows batch learning only after a product is selected and keeps every card checkbox', async () => {
  const { wrapper } = await setup(false, false, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'products'
        ? {
            items: [productCard('p1', '商品一'), productCard('p2', '商品二')],
            total: 2,
            revision: 1,
          }
        : original(input),
    )
  })
  const cardCheckboxes = () => wrapper.findAll('.knowledge-card > input[type="checkbox"]')
  expect(cardCheckboxes()).toHaveLength(2)
  await wrapper.setProps({ embedded: true })
  expect(wrapper.find('[aria-label="返回工作台"]').exists()).toBe(false)
  expect(wrapper.find('.knowledge-batch-toggle').exists()).toBe(false)
  expect(wrapper.get<HTMLElement>('.knowledge-selection').element.style.display).toBe('none')
  expect(wrapper.get('.knowledge-selection').text()).not.toContain('学习选中的')
  await cardCheckboxes()[0]!.setValue(true)
  await flushPromises()
  const bar = wrapper.get('.knowledge-selection')
  expect(bar.attributes('style') || '').not.toContain('display: none')
  expect(bar.text()).toContain('已选 1 项')
  expect(bar.text()).toContain('全选本页')
  expect(bar.text()).toContain('全选当前筛选')
  expect(bar.text()).toContain('全不选')
  expect(bar.text()).toContain('学习选中的 1 件商品')
  expect(bar.text()).toContain('审核所选草稿')
  expect(bar.text()).not.toContain('店铺：')
  expect(bar.text()).not.toContain('筛选：')
  expect(cardCheckboxes()).toHaveLength(2)
  await cardCheckboxes()[0]!.setValue(false)
  await flushPromises()
  expect(wrapper.get<HTMLElement>('.knowledge-selection').element.style.display).toBe('none')
  expect(wrapper.get('.knowledge-selection').text()).not.toContain('学习选中的')
  expect(cardCheckboxes()).toHaveLength(2)
  wrapper.unmount()
})
it('previews only selected products for batch learning and keeps single-product learning independent', async () => {
  const rows = [productCard('p1', '商品一'), productCard('p2', '商品二')]
  const { wrapper, manager } = await setup(true, true, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'products'
        ? { items: rows, total: rows.length, revision: 1 }
        : input.type === 'detail'
          ? { sources: [], bindings: rows.map((row) => row.binding) }
          : original(input),
    )
  })
  fake.pipeline.mockResolvedValue({ estimateId: 'batch' })
  await manager!.selectAll()
  await manager!.learnSelected()
  expect(fake.pipeline).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'estimate', bindingIds: ['p1', 'p2'] }),
  )
  await manager!.learnProduct(rows[1]!.binding)
  await manager!.startLearn()
  expect(fake.pipeline).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'start', bindingIds: ['p2'] }),
  )
  manager!.clearSelection()
  expect(manager!.selection.value).toEqual([])
  expect(manager!.allScope.value).toBe(false)
  wrapper.unmount()
})
it('discards a batch preview when search changes during detail loading', async () => {
  const late = deferred<{ sources: []; bindings: [] }>()
  const { wrapper, manager } = await setup(true, true, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'products'
        ? { items: [productCard('p1', '商品一')], total: 1, revision: 1 }
        : input.type === 'detail'
          ? late.promise
          : original(input),
    )
  })
  manager!.select('p1', true)
  const pending = manager!.learnSelected()
  await flushPromises()
  manager!.search.value = 'changed'
  late.resolve({ sources: [], bindings: [] })
  await expect(pending).rejects.toThrow('筛选范围已变化')
  expect(manager!.estimate.value).toBeUndefined()
  expect(fake.pipeline).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'estimate' }))
  wrapper.unmount()
})
it('discards a batch preview when the selected product set changes during detail loading', async () => {
  const late = deferred<{ sources: []; bindings: [] }>()
  const rows = [productCard('p1', '商品一'), productCard('p2', '商品二')]
  const { wrapper, manager } = await setup(true, true, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'products'
        ? { items: rows, total: rows.length, revision: 1 }
        : input.type === 'detail'
          ? late.promise
          : original(input),
    )
  })
  manager!.select('p1', true)
  const pending = manager!.learnSelected()
  await flushPromises()
  manager!.select('p2', true)
  late.resolve({ sources: [], bindings: [] })
  await expect(pending).rejects.toThrow('所选商品已变化')
  expect(manager!.estimate.value).toBeUndefined()
  expect(fake.pipeline).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'estimate' }))
  wrapper.unmount()
})
it('selects and previews products across pages without adding unselected products', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => productCard(`p${i}`, `商品${i}`))
  const { wrapper, manager } = await setup(true, true, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'products'
        ? {
            items: rows.slice(input.page.offset, input.page.offset + input.page.limit),
            total: rows.length,
            revision: 1,
          }
        : input.type === 'detail'
          ? { sources: [], bindings: [] }
          : original(input),
    )
  })
  fake.pipeline.mockResolvedValue({ estimateId: 'cross-page' })
  await manager!.selectAll()
  expect(manager!.selection.value).toHaveLength(101)
  manager!.select('p50', false)
  await manager!.learnSelected()
  const estimateCall = fake.pipeline.mock.calls.find(([input]) => input.action === 'estimate')![0]
  expect(estimateCall.bindingIds).toHaveLength(100)
  expect(estimateCall.bindingIds).toContain('p100')
  expect(estimateCall.bindingIds).not.toContain('p50')
  wrapper.unmount()
})
it('has two main tabs and switching knowledge shops never changes reception selection', async () => {
  const { wrapper, runtime } = await setup()
  expect(wrapper.get('.knowledge-store-picker').attributes('title')).toContain('/ 拼多多')
  expect(wrapper.find('.knowledge-store-icon').exists()).toBe(true)
  expect(wrapper.text()).toContain('通用问答')
  expect(wrapper.text()).toContain('商品')
  wrapper.getComponent(KnowledgeStoreSelect).vm.$emit('change', 'b')
  await flushPromises()
  expect(runtime.selectedStoreId).toBe('a')
  expect(fake.query).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'products', page: expect.objectContaining({ storeId: 'b' }) }),
  )
  wrapper.unmount()
})
it('labels received-fragment regeneration as paid and keeps uncertain jobs on their separate confirmation path', async () => {
  const { wrapper } = await setup()
  const original = fake.query.getMockImplementation()!
  const jobs: KnowledgeJob[] = ['received', 'submitted'].map((state, index) => ({
    id: `job-${index}`,
    storeId: 'a',
    kind: 'learn',
    revision: 1,
    status: index === 0 ? 'failed' : 'needs-confirmation',
    payload: {},
    checkpoint: { state },
    progress: { completed: 1, total: 3 },
    error: '格式或状态待处理',
    createdAt: 1,
    updatedAt: 1,
  }))
  fake.query.mockImplementation(async (input) =>
    input.type === 'jobs' ? { items: jobs, total: 2, revision: 1 } : original(input),
  )
  await wrapper.get('nav button').trigger('click')
  await flushPromises()
  const buttons = wrapper.findAll('button').filter((b) => b.text() === '重新生成本片段（会计费）')
  expect(buttons).toHaveLength(1)
  await buttons[0]!.trigger('click')
  await flushPromises()
  expect(fake.pipeline).toHaveBeenCalledWith({
    action: 'retry-received',
    storeId: 'a',
    jobId: 'job-0',
  })
  expect(
    fake.pipeline.mock.calls.some(
      ([input]) => input.action === 'retry-received' && input.jobId === 'job-1',
    ),
  ).toBe(false)
  wrapper.unmount()
})
it('offers the first-import actions for an empty shop and reads a fresh full backend catalog without collecting automatically', async () => {
  const { wrapper } = await setup()
  const start = wrapper.get('[data-testid="knowledge-first-import"]')
  expect(start.text()).toContain('还没有商品')
  expect(start.text()).toContain('从店铺后台读取')
  expect(start.text()).toContain('自己写一件')
  expect(start.text()).toContain('未接入')
  fake.pipeline.mockImplementation(async (input: { action: string }) =>
    input.action === 'catalog'
      ? {
          identityVersion: 'i',
          scopeToken: 'scope',
          items: [{ productId: 'p', title: '后台商品' }],
          nextCursor: null,
          total: 1,
          complete: true,
          range: '全部在售商品',
        }
      : {
          catalog: false,
          collect: false,
          import: false,
          learn: false,
          dailyCheck: false,
          reason: '未接入',
        },
  )
  await wrapper.get('[aria-label="搜索商品或问答"]').setValue('旧筛选')
  await start.get('[data-testid="read-store-products"]').trigger('click')
  await flushPromises()
  expect(fake.pipeline).toHaveBeenCalledWith({
    action: 'catalog',
    storeId: 'a',
    cursor: '',
    search: '',
  })
  expect(wrapper.text()).toContain('选择在售商品后采集')
  expect(wrapper.text()).toContain('后台商品')
  expect(fake.pipeline.mock.calls.some(([input]) => input.action === 'start')).toBe(false)
  wrapper.unmount()
})
it('automatically appends all catalog pages and retains earlier products', async () => {
  const { wrapper } = await setup()
  const page = { identityVersion: 'i', scopeToken: 's', total: 2, range: '在售商品' }
  fake.pipeline
    .mockResolvedValueOnce({
      ...page,
      items: [{ productId: 'a', title: '第一页商品' }],
      complete: false,
      nextCursor: 'next',
    })
    .mockResolvedValueOnce({
      ...page,
      items: [{ productId: 'b', title: '第二页商品' }],
      complete: true,
      nextCursor: null,
    })
  vi.useFakeTimers()
  try {
    await wrapper.get('[data-testid="read-store-products"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('第一页商品')
    await vi.advanceTimersByTimeAsync(999)
    expect(wrapper.text()).not.toContain('第二页商品')
    await vi.advanceTimersByTimeAsync(2002)
    await flushPromises()
    expect(wrapper.text()).toContain('第一页商品')
    expect(wrapper.text()).toContain('第二页商品')
    expect(wrapper.text()).toContain('已读取 2 件')
  } finally {
    vi.useRealTimers()
    wrapper.unmount()
  }
})
it('retries the failed platform catalog read after manual verification', async () => {
  const { wrapper } = await setup()
  fake.pipeline.mockRejectedValueOnce(
    Error("Error invoking remote method 'knowledge:request': Error: 平台需要人工验证"),
  )
  await wrapper.get('[data-testid="read-store-products"]').trigger('click')
  await flushPromises()
  const alert = wrapper.get('[role="alert"]')
  expect(alert.text()).toContain('平台需要人工验证')
  expect(alert.text()).not.toContain('knowledge:request')
  fake.pipeline.mockResolvedValueOnce({
    identityVersion: 'i',
    scopeToken: 'scope',
    items: [{ productId: 'p', title: '验证后的商品' }],
    nextCursor: null,
    total: 1,
    complete: true,
    range: '全部在售商品',
  })
  await alert.get('button').trigger('click')
  await flushPromises()
  expect(fake.pipeline.mock.calls.filter(([input]) => input.action === 'catalog')).toHaveLength(2)
  expect(wrapper.text()).toContain('验证后的商品')
  wrapper.unmount()
})
it('does not confuse a filtered empty result with a shop that needs first import', async () => {
  const { wrapper } = await setup()
  fake.query.mockImplementation(async (input: { type: string }) =>
    input.type === 'summary'
      ? {
          products: 4,
          entries: 0,
          pending: 0,
          jobs: 0,
          misses: 0,
          readOnly: false,
          migration: { error: '' },
        }
      : { items: [], total: 0, revision: 1 },
  )
  await wrapper.get('[aria-label="搜索商品或问答"]').setValue('无匹配')
  await wrapper
    .findAll('button')
    .find((b) => b.text() === '刷新')!
    .trigger('click')
  await flushPromises()
  expect(wrapper.find('[data-testid="knowledge-first-import"]').exists()).toBe(false)
  expect(wrapper.text()).toContain('没有匹配的商品')
  wrapper.unmount()
})
it('clears the transient workspace-change warning after the owner supplies a verified new shop context', async () => {
  const { wrapper, runtime, manager } = await setup(true)
  runtime.snapshot.workspaceId = 'replacement'
  await flushPromises()
  expect(manager!.error.value).toContain('账号工作区已改变')
  const receive = fake.onContext.mock.calls.at(-1)![0] as (context: {
    workspaceId: string
    storeId: string
    revision: number
  }) => void
  receive({ workspaceId: 'replacement', storeId: 'a', revision: 3 })
  await flushPromises()
  expect(manager!.storeId.value).toBe('a')
  expect(manager!.error.value).toBe('')
  wrapper.unmount()
})

it.each(['clear', 'restore'] as const)(
  'waits for the actual replacement snapshot during two consecutive %s operations',
  async (operation) => {
    const { wrapper, runtime, manager: state } = await setup(true)
    const manager = state!
    const refresh = vi.spyOn(runtime, 'refresh').mockResolvedValue(undefined)
    try {
      for (let index = 0; index < 2; index++) {
        const workspaceId = `replacement-${index}`
        const message = operation === 'clear' ? '知识库已清除' : '知识库已恢复'
        fake[operation].mockResolvedValueOnce({
          workspaceId,
          recovered: false,
          message,
          context: { workspaceId, storeId: 'a', revision: index + 2 },
        })
        if (operation === 'clear') {
          manager.clearPreview.value = {
            token: 'clear',
            scope: { kind: 'store', storeId: 'a' },
            label: 'a',
            confirmation: '清除当前店铺',
            products: 0,
            entries: 0,
            jobs: 0,
            misses: 0,
            message: '',
          }
          manager.clearConfirmation.value = '清除当前店铺'
        } else {
          fake.restorePreview.mockResolvedValueOnce({
            token: 'restore',
            targetStoreId: 'a',
            scope: '本店备份：a',
            stores: ['a'],
            bindings: [],
            originalFiles: [],
            message: '',
          })
          await manager.chooseStoreRestore()
        }
        let finished = false
        const replacing = (
          operation === 'clear' ? manager.clearKnowledge() : manager.restoreBackup()
        ).then(() => {
          finished = true
        })
        await flushPromises()
        expect(finished).toBe(false)
        expect(manager.notice.value).not.toBe(message)
        // A newer refresh wins only after the operation's own refresh has resolved.
        runtime.snapshot.workspaceId = workspaceId
        await flushPromises()
        await replacing
        expect(manager.storeId.value).toBe('a')
        expect(manager.notice.value).toBe(message)
        await flushPromises()
        expect(manager.notice.value).toBe(message)
        expect(manager.error.value).not.toContain('账号工作区已改变')
      }
    } finally {
      wrapper.unmount()
      refresh.mockRestore()
    }
  },
)

it('cancels a replacement context wait when the manager closes without restoring an old shop', async () => {
  const { wrapper, runtime, manager: state } = await setup(true)
  const manager = state!
  const refresh = vi.spyOn(runtime, 'refresh').mockResolvedValue(undefined)
  fake.restorePreview.mockResolvedValueOnce({
    token: 'restore',
    targetStoreId: 'a',
    scope: '本店备份：a',
    stores: ['a'],
    bindings: [],
    originalFiles: [],
    message: '',
  })
  await manager.chooseStoreRestore()
  fake.restore.mockResolvedValueOnce({
    context: { workspaceId: 'replacement', storeId: 'a', revision: 2 },
    message: '知识库已恢复',
  })
  const replacing = manager.restoreBackup()
  const rejected = expect(replacing).rejects.toThrow(/关闭|取消/)
  await flushPromises()
  runtime.snapshot.workspaceId = 'another-account'
  await flushPromises()
  wrapper.unmount()
  await rejected
  expect(manager.storeId.value).toBe('')
  expect(manager.notice.value).not.toContain('已恢复')
  refresh.mockRestore()
})

it('bounds a missing replacement snapshot without reporting success or applying it later', async () => {
  const { wrapper, runtime, manager: state } = await setup(true)
  const manager = state!
  const refresh = vi.spyOn(runtime, 'refresh').mockResolvedValue(undefined)
  vi.useFakeTimers()
  try {
    fake.restorePreview.mockResolvedValueOnce({
      token: 'restore',
      targetStoreId: 'a',
      scope: '本店备份：a',
      stores: ['a'],
      bindings: [],
      originalFiles: [],
      message: '',
    })
    await manager.chooseStoreRestore()
    fake.restore.mockResolvedValueOnce({
      context: { workspaceId: 'missing', storeId: 'a', revision: 2 },
      message: '知识库已恢复',
    })
    const replacing = manager.restoreBackup()
    const rejected = expect(replacing).rejects.toThrow('工作区交接尚未完成')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(10000)
    await rejected
    runtime.snapshot.workspaceId = 'missing'
    await flushPromises()
    expect(manager.storeId.value).toBe('')
    expect(manager.notice.value).not.toContain('已恢复')
  } finally {
    wrapper.unmount()
    refresh.mockRestore()
    vi.useRealTimers()
  }
})

it('does not report replacement success after closing during the final context refresh', async () => {
  const { wrapper, runtime, manager: state } = await setup(true)
  const manager = state!
  const refresh = vi.spyOn(runtime, 'refresh').mockResolvedValue(undefined)
  const pending = deferred<unknown>()
  const originalQuery = fake.query.getMockImplementation()!
  fake.query.mockImplementation((input: { type: string }) =>
    input.type === 'summary' ? pending.promise : originalQuery(input),
  )
  fake.restorePreview.mockResolvedValueOnce({
    token: 'restore',
    targetStoreId: 'a',
    scope: '本店备份：a',
    stores: ['a'],
    bindings: [],
    originalFiles: [],
    message: '',
  })
  await manager.chooseStoreRestore()
  fake.restore.mockResolvedValueOnce({
    context: { workspaceId: 'replacement', storeId: 'a', revision: 2 },
    message: '知识库已恢复',
  })
  const replacing = manager.restoreBackup()
  const rejected = expect(replacing).rejects.toThrow(/关闭/)
  await flushPromises()
  runtime.snapshot.workspaceId = 'replacement'
  await flushPromises()
  expect(manager.storeId.value).toBe('a')
  wrapper.unmount()
  pending.resolve({ products: 0, entries: 0, pending: 0, jobs: 0, misses: 0, readOnly: false })
  await rejected
  expect(manager.notice.value).not.toContain('已恢复')
  refresh.mockRestore()
})
it('drops an A store restore preview when the same account context switches to B before confirmation', async () => {
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  const preview = {
    token: 'store-a',
    targetStoreId: 'a',
    scope: '本店备份：a',
    stores: ['a'],
    bindings: [],
    originalFiles: [],
    message: '',
  }
  fake.restorePreview.mockResolvedValueOnce(preview)
  await manager.chooseStoreRestore()
  expect(manager.restorePreview.value?.targetStoreId).toBe('a')
  const receive = fake.onContext.mock.calls.at(-1)![0] as (context: {
    workspaceId: string
    storeId: string
    revision: number
  }) => void
  receive({ workspaceId: 'w', storeId: 'b', revision: 2 })
  await flushPromises()
  expect(manager.storeId.value).toBe('b')
  expect(manager.restorePreview.value).toBeUndefined()
  // Even if an old rendered confirmation still holds the preview object, the confirm path rejects.
  manager.restorePreview.value = preview
  await expect(manager.restoreBackup()).rejects.toThrow(/上下文|店铺/)
  expect(fake.restore).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('drops an old preview when the same shop receives a newer external context lease', async () => {
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  const preview = {
    token: 'store-a',
    targetStoreId: 'a',
    scope: '本店备份：a',
    stores: ['a'],
    bindings: [],
    originalFiles: [],
    message: '',
  }
  fake.restorePreview.mockResolvedValueOnce(preview)
  await manager.chooseStoreRestore()
  const receive = fake.onContext.mock.calls.at(-1)![0] as (context: {
    workspaceId: string
    storeId: string
    revision: number
  }) => void
  receive({ workspaceId: 'w', storeId: 'a', revision: 2 })
  await flushPromises()
  expect(manager.storeId.value).toBe('a')
  expect(manager.restorePreview.value).toBeUndefined()
  manager.restorePreview.value = preview
  await expect(manager.restoreBackup()).rejects.toThrow(/上下文|店铺/)
  expect(fake.restore).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('closes an advanced full-backup preview on an external context change instead of treating it as a store restore', async () => {
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  const preview = {
    token: 'full-restore',
    scope: '完整知识库（覆盖当前库）',
    stores: [],
    bindings: [],
    originalFiles: [],
    message: '',
  }
  fake.restorePreview.mockResolvedValueOnce(preview)
  await manager.chooseRestore()
  expect(manager.restorePreview.value?.scope).toContain('完整知识库')
  const receive = fake.onContext.mock.calls.at(-1)![0] as (context: {
    workspaceId: string
    storeId: string
    revision: number
  }) => void
  receive({ workspaceId: 'w', storeId: 'b', revision: 2 })
  await flushPromises()
  expect(manager.restorePreview.value).toBeUndefined()
  manager.restorePreview.value = preview
  await expect(manager.restoreBackup()).rejects.toThrow(/上下文|店铺/)
  expect(fake.restore).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('rejects confirmation when a store preview target no longer matches the current shop', async () => {
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  fake.restorePreview.mockResolvedValueOnce({
    token: 'store-a',
    targetStoreId: 'a',
    scope: '本店备份：a',
    stores: ['a'],
    bindings: [],
    originalFiles: [],
    message: '',
  })
  await manager.chooseStoreRestore()
  manager.restorePreview.value!.targetStoreId = 'b'
  await expect(manager.restoreBackup()).rejects.toThrow(/店铺/)
  expect(fake.restore).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('defaults clearing to the current shop, previews account scope separately, and never clears on cancel or an incomplete phrase', async () => {
  const { wrapper } = await setup()
  const settingsButton = wrapper.findAll('button').find((b) => b.text() === '设置')!
  await settingsButton.trigger('click')
  await flushPromises()
  const scope = wrapper.get('.knowledge-clear-settings select')
  expect((scope.element as HTMLSelectElement).value).toBe('store')
  fake.clearPreview.mockResolvedValue({
    token: 't',
    scope: { kind: 'store', storeId: 'a' },
    label: '当前店铺：a',
    confirmation: '清除当前店铺',
    products: 1,
    entries: 2,
    jobs: 0,
    misses: 0,
    message: '自动备份',
  })
  const previewButton = wrapper.findAll('button').find((b) => b.text() === '预览清除范围')!
  await previewButton.trigger('click')
  await flushPromises()
  expect(fake.clearPreview).toHaveBeenLastCalledWith({ kind: 'store', storeId: 'a' })
  const dialog = wrapper.get('[aria-label="确认清除知识库"]')
  const confirm = dialog.findAll('button').find((b) => b.text() === '备份并清除')!
  expect(confirm.attributes('disabled')).toBeDefined()
  await dialog.get('input').setValue('清除')
  expect(confirm.attributes('disabled')).toBeDefined()
  await dialog.get('input').setValue('清除当前店铺')
  expect(confirm.attributes('disabled')).toBeUndefined()
  await dialog
    .findAll('button')
    .find((b) => b.text() === '取消')!
    .trigger('click')
  expect(fake.clear).not.toHaveBeenCalled()
  await scope.setValue('account')
  await previewButton.trigger('click')
  await flushPromises()
  expect(fake.clearPreview).toHaveBeenLastCalledWith({ kind: 'account' })
  wrapper.getComponent(KnowledgeStoreSelect).vm.$emit('change', 'b')
  await flushPromises()
  expect(wrapper.find('[aria-label="确认清除知识库"]').exists()).toBe(false)
  expect(fake.clear).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('opens the matching basic setting for the knowledge store', async () => {
  const { wrapper, runtime } = await setup()
  runtime.selectedStoreId = 'b'
  const makeEntry = (id: string, origin: 'setup' | 'manual', question: string) => {
    const version: KnowledgeVersion = {
      id,
      origin,
      question,
      answer: '来自当前店铺',
      revision: 1,
      updatedAt: 0,
      keywords: [question, '仓库在哪', '哪里发的货'],
      scope: { kind: 'store', storeId: 'a' },
      sourceRefs: [],
      expiresAt: null,
      field: 'fact',
      conflictKey: question,
    }
    return {
      id,
      status: 'approved',
      revision: 1,
      draft: version,
      approved: version,
    } satisfies KnowledgeEntry
  }
  fake.general.mockImplementation(async (_page, kind) => ({
    total: 1,
    revision: 1,
    items:
      kind === 'setup'
        ? [makeEntry('system', 'setup', '从哪里发货？')]
        : [makeEntry('custom', 'manual', '手写答案')],
  }))
  await wrapper.get('[data-testid="general-tab"]').trigger('click')
  await flushPromises()
  const row = wrapper.get('[data-testid="setup-answer"]')
  expect(row.text()).toContain('基础设置')
  expect(row.get('b').text()).toBe('从哪里发货？ || 仓库在哪 || 哪里发的货')
  expect(row.find('input').exists()).toBe(false)
  expect(row.text()).not.toContain('撤回')
  const delayedPage = deferred<{ items: KnowledgeEntry[]; total: number; revision: number }>()
  fake.general.mockReturnValueOnce(delayedPage.promise)
  runtime.snapshot = { ...runtime.snapshot }
  await flushPromises()
  expect(wrapper.get('[data-testid="setup-answer"]').element).toBe(row.element)
  delayedPage.resolve({
    items: [makeEntry('system', 'setup', '从哪里发货？')],
    total: 1,
    revision: 1,
  })
  await flushPromises()
  await row.get('[data-testid="setup-answer-edit"]').trigger('click')
  expect(useShopSetupStore()).toMatchObject({
    visible: true,
    storeId: 'a',
    focusTopic: 'origin',
    step: 2,
    keepKnowledgeOpen: true,
  })
  expect(fake.command).not.toHaveBeenCalled()
  expect(fake.saveDraft).not.toHaveBeenCalled()
  expect(wrapper.find('[data-testid="write-one"]').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('手写答案')
  expect(wrapper.find('[data-testid="custom-tab"]').exists()).toBe(false)
  wrapper.unmount()
})

it.each(['jobs', 'misses'] as const)(
  'clears private %s and every secondary dialog on account change, including late responses',
  async (view) => {
    const { wrapper, runtime, manager: state } = await setup(true),
      manager = state!
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === view
        ? {
            items: [
              {
                id: 'private-old',
                question: '旧账号问题',
                kind: 'learn',
                status: 'paused',
                progress: { completed: 0, total: 1 },
                conversationIds: [],
              },
            ],
            total: 1,
            revision: 1,
          }
        : original(input),
    )
    if (view === 'jobs') await manager.refresh()
    else await manager.showView(view)
    expect(view === 'jobs' ? manager.jobs.value : manager.misses.value).toHaveLength(1)
    const late = deferred<{
      identityVersion: string
      scopeToken: string
      items: { productId: string; title: string }[]
      nextCursor: null
      total: number
      complete: boolean
      range: string
    }>()
    fake.pipeline.mockImplementation((input) =>
      input.action === 'catalog'
        ? late.promise
        : Promise.resolve({
            catalog: true,
            collect: true,
            import: true,
            learn: true,
            dailyCheck: true,
            reason: '',
          }),
    )
    manager.catalog.value = {
      identityVersion: 'old',
      scopeToken: 'old',
      items: [{ productId: 'private', title: '旧账号目录' }],
      nextCursor: null,
      total: 1,
      complete: true,
      range: '旧账号范围',
    }
    manager.catalogOpen.value = true
    manager.catalogIds.value = ['private']
    manager.catalogAll.value = true
    manager.estimate.value = {
      estimateId: 'private-estimate',
      sources: 1,
      images: 1,
      characters: 2,
      estimatedTokens: 3,
      message: '旧账号用量',
    }
    manager.addingProduct.value = true
    manager.newTitle.value = '旧账号商品'
    manager.newProductId.value = 'old-id'
    manager.canonicals.value = [
      { id: 'private', title: '旧共享商品', code: 'secret', revision: 1, updatedAt: 1 },
    ]
    manager.settings.value = {
      dynamicTtlMinutes: 60,
      dailyCheckTime: '09:00',
      timezone: 'Asia/Shanghai',
      dailyCheckEnabled: true,
      lastDailyCheckAt: 1,
    }
    const reading = manager.run(() => manager.loadCatalog())
    await flushPromises()
    runtime.snapshot = { ...runtime.snapshot, workspaceId: 'new-account', stores: [] }
    await flushPromises()
    expect(manager.jobs.value).toEqual([])
    expect(manager.misses.value).toEqual([])
    expect(manager.summary.value).toBeUndefined()
    expect(manager.settings.value).toBeUndefined()
    expect(manager.catalog.value).toBeUndefined()
    expect(manager.catalogIds.value).toEqual([])
    expect(manager.catalogOpen.value).toBe(false)
    expect(manager.catalogAll.value).toBe(false)
    expect(manager.estimate.value).toBeUndefined()
    expect(manager.addingProduct.value).toBe(false)
    expect(manager.newTitle.value).toBe('')
    expect(manager.newProductId.value).toBe('')
    expect(manager.canonicals.value).toEqual([])
    expect(manager.view.value).toBe('library')
    expect(manager.storeId.value).toBe('')
    late.resolve({
      identityVersion: 'late-old',
      scopeToken: 'late-old',
      items: [{ productId: 'private', title: '迟到旧账号目录' }],
      nextCursor: null,
      total: 1,
      complete: true,
      range: '旧资料',
    })
    await reading
    await flushPromises()
    expect(manager.catalog.value).toBeUndefined()
    expect(manager.catalogOpen.value).toBe(false)
    expect(manager.error.value).not.toContain('已丢弃旧结果')
    wrapper.unmount()
  },
)

it.each(['close', 'hide', 'leave'] as const)(
  'persists edits typed while a save is pending before %s',
  async (action) => {
    const { wrapper, manager: state } = await setup(true),
      manager = state!
    manager.tab.value = 'general'
    await manager.writeOne()
    manager.draft.value!.question = '发货问题'
    manager.draft.value!.answer = '第一版'
    manager.changed()
    const first = deferred<KnowledgeVersion>()
    fake.saveDraft.mockImplementationOnce(() => first.promise)
    const closing =
      action === 'close'
        ? manager.closeEditor()
        : action === 'hide'
          ? manager.hide()
          : manager.prepareLeave()
    await flushPromises()
    const input = fake.saveDraft.mock.calls[0]![0] as KnowledgeDraftInput
    manager.draft.value!.answer = '保存期间继续输入的最新答案'
    manager.changed()
    first.resolve(savedVersion(input, 1))
    await closing
    await flushPromises()
    expect(fake.saveDraft).toHaveBeenCalledTimes(2)
    expect(fake.saveDraft.mock.calls[1]![0]).toMatchObject({
      answer: '保存期间继续输入的最新答案',
      expectedRevision: 1,
    })
    if (action === 'close') expect(manager.draft.value).toBeUndefined()
    else if (action === 'hide') expect(fake.hide).toHaveBeenCalledOnce()
    else {
      expect(await closing).toBe(true)
      expect(fake.hide).not.toHaveBeenCalled()
    }
    wrapper.unmount()
  },
)
it('内嵌离开时保存失败保留草稿并阻止导航，处理中的操作同样阻止离开', async () => {
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  manager.tab.value = 'general'
  await manager.writeOne()
  manager.draft.value!.question = '发货问题'
  manager.draft.value!.answer = '保留编辑'
  manager.changed()
  fake.saveDraft.mockRejectedValueOnce(Error('disk unavailable'))
  expect(await manager.prepareLeave()).toBe(false)
  expect(manager.draft.value!.answer).toBe('保留编辑')
  expect(manager.error.value).toContain('草稿未保存')
  expect(await manager.prepareLeave()).toBe(true)
  manager.busy.value = true
  expect(await manager.prepareLeave()).toBe(false)
  wrapper.unmount()
})

it.each(['estimate', 'backup'] as const)(
  'drops late private %s responses after an account change',
  async (kind) => {
    const { wrapper, runtime, manager: state } = await setup(true),
      manager = state!
    const late = deferred<unknown>()
    let reading: Promise<void>
    if (kind === 'estimate') {
      const original = fake.query.getMockImplementation()!
      fake.query.mockImplementation(async (input) =>
        input.type === 'detail'
          ? { canonical: null, bindings: [], entries: [], sources: [] }
          : original(input),
      )
      fake.pipeline.mockImplementation((input) =>
        input.action === 'estimate'
          ? late.promise
          : Promise.resolve({
              catalog: false,
              collect: false,
              import: false,
              learn: false,
              dailyCheck: false,
              reason: '',
            }),
      )
      reading = manager.run(() =>
        manager.learnProduct({
          id: 'binding-a',
          canonicalId: 'shared',
          storeId: 'a',
          productId: 'product',
          skuId: '',
          title: 'private-old',
          revision: 1,
          active: true,
          updatedAt: 1,
        }),
      )
    } else {
      fake.backup.mockReturnValue(late.promise)
      reading = manager.run(manager.backup)
    }
    await flushPromises()
    runtime.snapshot = { ...runtime.snapshot, workspaceId: 'new-account', stores: [] }
    await flushPromises()
    late.resolve(
      kind === 'estimate'
        ? {
            estimateId: 'private',
            sources: 1,
            images: 1,
            characters: 1,
            estimatedTokens: 1,
            message: '旧账号模型费用',
          }
        : { directory: 'C:/private-old-account/backup' },
    )
    await reading
    await flushPromises()
    expect(manager.estimate.value).toBeUndefined()
    expect(manager.sources.value).toEqual([])
    expect(manager.detailBinding.value).toBeUndefined()
    expect(manager.notice.value).toBe('')
    expect(manager.busy.value).toBe(false)
    wrapper.unmount()
  },
)

function pendingEntry(index: number): KnowledgeEntry {
  const draft = savedVersion({
    id: `entry-${index}`,
    scope:
      index % 2 ? { kind: 'binding', bindingId: 'binding-a' } : { kind: 'store', storeId: 'a' },
    question: `待审核问题${index}`,
    answer: `答案${index}`,
  })
  return { id: draft.id, revision: 1, status: 'draft', draft, approved: null }
}
it('确认后只删除指定的待审核草稿，并刷新列表', async () => {
  const { wrapper } = await setup()
  fake.command.mockClear()
  const target = pendingEntry(1)
  const other = pendingEntry(2)
  const reloaded = deferred<{ items: KnowledgeEntry[]; total: number; revision: number }>()
  const original = fake.query.getMockImplementation()!
  fake.query.mockImplementation(async (input) => {
    if (input.type !== 'entries') return original(input)
    if (fake.command.mock.calls.length) return reloaded.promise
    const items = [target, other]
    return { items, total: items.length, revision: 7 }
  })
  await wrapper
    .findAll('button')
    .find((button) => button.text().startsWith('待审核'))!
    .trigger('click')
  await flushPromises()
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '删除草稿')!
    .trigger('click')
  expect(fake.command).not.toHaveBeenCalled()
  const dialog = wrapper.get('[aria-label="删除待审核草稿"]')
  expect(dialog.text()).toContain(target.draft.question)
  await dialog.get('.danger').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain(other.draft.question)
  expect(wrapper.text()).not.toContain('正在读取当前店铺')
  reloaded.resolve({ items: [other], total: 1, revision: 7 })
  await flushPromises()
  expect(fake.command).toHaveBeenCalledTimes(1)
  expect(fake.command).toHaveBeenCalledWith({
    type: 'delete-entry',
    entryId: target.id,
    expectedRevision: target.revision,
  })
  expect(wrapper.text()).not.toContain(target.draft.question)
  expect(wrapper.text()).toContain(other.draft.question)
  wrapper.unmount()
})

it('删除末页最后一条时保留列表直至上一页返回', async () => {
  const { wrapper } = await setup()
  fake.command.mockClear()
  const all = Array.from({ length: 21 }, (_, index) => pendingEntry(index))
  const reloaded = deferred<{ items: KnowledgeEntry[]; total: number; revision: number }>()
  const original = fake.query.getMockImplementation()!
  fake.query.mockImplementation(async (input) => {
    if (input.type !== 'entries') return original(input)
    if (fake.command.mock.calls.length) return reloaded.promise
    return { items: all.slice(input.page.offset, input.page.offset + 20), total: 21, revision: 7 }
  })
  await wrapper
    .findAll('button')
    .find((button) => button.text().startsWith('待审核'))!
    .trigger('click')
  await flushPromises()
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '下一页')!
    .trigger('click')
  await flushPromises()
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '删除草稿')!
    .trigger('click')
  await wrapper.get('[aria-label="删除待审核草稿"] .danger').trigger('click')
  await flushPromises()
  expect(wrapper.text()).not.toContain('正在读取当前店铺')
  expect(wrapper.text()).toContain(all[20]!.draft.question)
  reloaded.resolve({ items: all.slice(0, 20), total: 20, revision: 8 })
  await flushPromises()
  expect(wrapper.text()).not.toContain(all[20]!.draft.question)
  expect(wrapper.text()).toContain(all[0]!.draft.question)
  expect(wrapper.text()).toContain('共 20 项')
  expect(wrapper.text()).toContain('1 / 1')
  wrapper.unmount()
})

it('uses the same mixed pending query for display, cross-page select all and bulk review', async () => {
  const { wrapper, manager: state } = await setup(true),
    manager = state!,
    all = Array.from({ length: 25 }, (_, index) => pendingEntry(index))
  const original = fake.query.getMockImplementation()!
  fake.query.mockImplementation(async (input) =>
    input.type === 'entries'
      ? {
          items: all.slice(
            input.page.offset || 0,
            (input.page.offset || 0) + (input.page.limit || 50),
          ),
          total: all.length,
          revision: 7,
        }
      : original(input),
  )
  fake.general.mockResolvedValue({
    items: [{ ...pendingEntry(99), status: 'approved' }],
    total: 1,
    revision: 7,
  })
  manager.search.value = '待审核'
  await manager.showView('review')
  expect(manager.entries.value).toHaveLength(20)
  await manager.selectAll()
  expect(manager.selection.value).toEqual(all.map((entry) => entry.id))
  await manager.bulkReview()
  expect(manager.reviewEntries.value.map((entry) => entry.id)).toEqual(all.map((entry) => entry.id))
  expect(fake.general).not.toHaveBeenCalled()
  for (const [input] of fake.query.mock.calls.filter(([input]) => input.type === 'entries'))
    expect(input).toMatchObject({ status: 'draft', page: { storeId: 'a', search: '待审核' } })
  wrapper.unmount()
})

it('reopens product entry A after saving A then B with its newest persisted text and revision', async () => {
  const { wrapper, manager: state } = await setup(true),
    manager = state!
  const a = pendingEntry(1),
    b = pendingEntry(3)
  a.draft.scope = { kind: 'canonical', canonicalId: 'canonical' }
  b.draft.scope = { kind: 'canonical', canonicalId: 'canonical' }
  const revisions = new Map([
    [a.id, 1],
    [b.id, 1],
  ])
  fake.saveDraft.mockImplementation(async (input: KnowledgeDraftInput) => {
    const current = revisions.get(input.id!)!
    if (input.expectedRevision !== current) throw Error('revision conflict')
    const version = savedVersion(input, current + 1)
    revisions.set(version.id, version.revision)
    return version
  })
  manager.detail.value = {
    canonical: { id: 'canonical', title: '商品', code: '', revision: 1, updatedAt: 1 },
    bindings: [],
    sources: [],
    entries: [a, b],
  }
  manager.editEntry(a)
  manager.draft.value!.answer = 'A编辑保存'
  manager.changed()
  await manager.saveDraft()
  manager.editEntry(b)
  manager.draft.value!.answer = 'B编辑保存'
  manager.changed()
  await manager.saveDraft()
  // A click queued before the list re-render may still hold the old DTO.
  manager.editEntry(a)
  expect(manager.draft.value).toMatchObject({ answer: 'A编辑保存', expectedRevision: 2 })
  manager.draft.value!.answer = 'A再次修改'
  manager.changed()
  await manager.saveDraft()
  expect(fake.saveDraft.mock.calls.at(-1)![0]).toMatchObject({
    id: a.id,
    answer: 'A再次修改',
    expectedRevision: 2,
  })
  expect(manager.detail.value.entries.find((entry) => entry.id === a.id)?.draft).toMatchObject({
    answer: 'A再次修改',
    revision: 3,
  })
  wrapper.unmount()
})

it('refuses unknown catalog all-selection and preserves its original filter across pages', async () => {
  const { wrapper, manager: state } = await setup(true),
    manager = state!
  manager.search.value = '棉衣'
  fake.pipeline.mockResolvedValue({
    identityVersion: 'identity',
    scopeToken: 'scope',
    items: [{ productId: 'p', title: '棉衣' }],
    nextCursor: 'next',
    total: null,
    complete: false,
    range: '在售；范围未知',
  })
  await manager.loadCatalog()
  manager.catalogAll.value = true
  await expect(manager.collectCatalog()).rejects.toThrow('完整')
  manager.catalogAll.value = false
  manager.search.value = '另一商品'
  await manager.loadCatalog('next')
  expect(
    fake.pipeline.mock.calls.filter(([input]) => input.action === 'catalog').at(-1)?.[0],
  ).toMatchObject({ search: '棉衣', cursor: 'next' })
  wrapper.unmount()
})

it('shows catalog-only platform results without a collection action', async () => {
  const wrapper = mount(KnowledgeCatalogDialog, {
    props: {
      viewOnly: true,
      catalog: {
        identityVersion: 'i',
        scopeToken: 's',
        total: 2,
        complete: true,
        nextCursor: null,
        range: '闲鱼在售商品',
        items: [
          { productId: 'a', title: '在售椅子' },
          { productId: 'b', title: '在售桌子' },
        ],
      },
      storeName: '闲鱼店铺',
      search: '',
      busy: false,
      selected: [],
      all: false,
    },
  })
  expect(wrapper.text()).toContain('已读取 2 件')
  expect(wrapper.text()).toContain('在售椅子')
  expect(wrapper.text()).toContain('在售桌子')
  expect(wrapper.text()).not.toContain('导入所选')
  expect(wrapper.find('[type="checkbox"]').exists()).toBe(false)
  wrapper.unmount()
})
it('renders a disabled unknown-scope shortcut while keeping explicit cross-page selection visible', async () => {
  const wrapper = mount(KnowledgeCatalogDialog, {
    props: {
      catalog: {
        identityVersion: 'i',
        scopeToken: 's',
        items: [{ productId: 'p2', title: '当前页商品' }],
        nextCursor: 'next',
        total: null,
        complete: false,
        range: '第2页；已核对2项',
      },
      storeName: '测试店',
      search: '棉',
      busy: false,
      selected: ['p1'],
      all: false,
    },
  })
  expect(wrapper.get('input[type="checkbox"]').attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('已明确选择 1 项')
  expect(wrapper.text()).toContain('全部筛选采集须先核对全部页及总量')
  await wrapper.setProps({
    catalog: {
      identityVersion: 'i',
      scopeToken: 's',
      items: [{ productId: 'p2', title: '当前页商品' }],
      nextCursor: null,
      total: 2,
      complete: true,
      range: '完整两页',
    },
  })
  expect(wrapper.get('input[type="checkbox"]').attributes('disabled')).toBeUndefined()
  wrapper.unmount()
})

it('clears the previous shop catalog and selected scope when the manager context changes', async () => {
  const { wrapper, manager: state } = await setup(true),
    manager = state!
  fake.pipeline.mockResolvedValue({
    identityVersion: 'a-identity',
    scopeToken: 'a-scope',
    items: [{ productId: 'a-product', title: 'A商品' }],
    nextCursor: null,
    total: 1,
    complete: true,
    range: 'A店范围',
  })
  await manager.loadCatalog()
  manager.catalogIds.value = ['a-product']
  manager.catalogAll.value = true
  await manager.changeStore('b')
  expect(manager.catalogOpen.value).toBe(false)
  expect(manager.catalog.value).toBeUndefined()
  expect(manager.catalogIds.value).toEqual([])
  expect(manager.catalogAll.value).toBe(false)
  wrapper.unmount()
})

it.each([
  ['collect', 1],
  ['collect', 2],
  ['daily-check', 1],
  ['daily-check', 2],
] as const)(
  'continues incomplete %s with 1/%s processed without enabling uncertain paid or cancelled resume',
  async (kind, total) => {
    const { wrapper } = await setup()
    const original = fake.query.getMockImplementation()!
    const base: KnowledgeJob = {
      id: 'partial',
      kind,
      storeId: 'a',
      revision: 1,
      status: 'needs-confirmation',
      checkpoint: {},
      payload: {},
      progress: { completed: 1, total },
      error: '图片读取不完整',
      createdAt: 1,
      updatedAt: 1,
    }
    fake.query.mockImplementation(async (input) =>
      input.type === 'jobs'
        ? {
            items: [
              base,
              { ...base, id: 'paid', kind: 'learn', checkpoint: { state: 'submitted' } },
              { ...base, id: 'cancelled', status: 'cancelled' },
            ],
            total: 3,
            revision: 1,
          }
        : original(input),
    )
    await wrapper.get('nav button').trigger('click')
    await flushPromises()
    const cards = wrapper.findAll('.knowledge-inline-status > .knowledge-job-progress')
    expect(cards).toHaveLength(2)
    const resume = cards[0]!.findAll('button').find((button) => button.text() === '继续')
    expect(resume).toBeDefined()
    expect(cards[1]!.findAll('button').some((button) => button.text() === '继续')).toBe(false)
    await resume!.trigger('click')
    await flushPromises()
    expect(fake.pipeline).toHaveBeenCalledWith({ action: 'resume', storeId: 'a', jobId: 'partial' })
    expect(fake.pipeline.mock.calls.filter(([input]) => input.action === 'resume')).toHaveLength(1)
    wrapper.unmount()
  },
)

function sharedFamilyFixture() {
  const canonical = { id: 'family', title: 'shared family', code: '', revision: 1, updatedAt: 1 }
  const bindings = [
    { id: 'a-root', storeId: 'a', productId: 'pa', skuId: '' },
    { id: 'a-sku', storeId: 'a', productId: 'pa', skuId: 'red' },
    { id: 'b-root', storeId: 'b', productId: 'pb', skuId: '' },
    { id: 'b-sku', storeId: 'b', productId: 'pb', skuId: 'red' },
    { id: 'a-other', storeId: 'a', productId: 'another-product', skuId: '' },
  ].map((b) => ({
    ...b,
    canonicalId: canonical.id,
    title: b.id,
    revision: 1,
    active: true,
    updatedAt: 1,
  }))
  const entries: KnowledgeEntry[] = ['shared', ...bindings.map((b) => b.id)].map((id) => {
    const draft = savedVersion({
      id,
      scope:
        id === 'shared'
          ? { kind: 'canonical', canonicalId: canonical.id }
          : { kind: 'binding', bindingId: id },
      question: `question-${id}`,
      answer: `answer-${id}`,
      sourceRefs: id === 'shared' ? [{ sourceId: 'b-origin', revision: 1 }] : [],
    })
    return { id, revision: 1, status: 'draft', draft, approved: null }
  })
  const sources = [
    { id: 'a-origin', storeId: 'a', bindingId: 'a-root' },
    { id: 'b-origin', storeId: 'b', bindingId: 'b-root' },
    { id: 'b-private', storeId: 'b', bindingId: 'b-sku' },
  ].map((s) => ({
    ...s,
    label: s.id,
    kind: 'manual' as const,
    revision: 1,
    text: `text-${s.id}`,
    hash: 'hash',
    locator: {},
    assetIds: [],
    removed: false,
    updatedAt: 1,
  }))
  const row = {
    canonical,
    binding: bindings[0]!,
    sources: 1,
    approved: 0,
    drafts: entries.length,
    sourceSummary: { count: 1, kinds: [], thumbnailAssetId: null },
  }
  return { detail: { canonical, bindings, entries, sources }, row }
}

it('shows only current product overrides, saves to A and keeps B-origin shared evidence inspectable', async () => {
  const { wrapper } = await setup()
  const original = fake.query.getMockImplementation()!
  const fixture = sharedFamilyFixture()
  fixture.detail.sources.push({
    ...fixture.detail.sources[0]!,
    id: 'removed-source',
    label: '已删除的商品资料',
    removed: true,
  })
  fake.query.mockImplementation(async (input) =>
    input.type === 'products'
      ? {
          items: [
            {
              ...fixture.row,
              binding:
                input.page.storeId === 'b' ? fixture.detail.bindings[2]! : fixture.row.binding,
            },
          ],
          total: 1,
          revision: 1,
        }
      : input.type === 'detail'
        ? structuredClone(fixture.detail)
        : original(input),
  )
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '刷新')!
    .trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="product-knowledge"]').trigger('click')
  await flushPromises()
  expect(wrapper.findAll('.knowledge-entry').map((row) => row.text())).toEqual([
    expect.stringContaining('question-shared'),
    expect.stringContaining('question-a-root'),
    expect.stringContaining('question-a-sku'),
  ])
  const evidence = wrapper.get('.knowledge-entry-list').text()
  expect(evidence).toContain('text-b-origin')
  expect(evidence).toContain('来源店铺：b')
  expect(evidence).not.toContain('text-b-private')
  await wrapper
    .findAll('.knowledge-entry')
    .find((row) => row.text().includes('question-a-root'))!
    .trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="draft-answer"]').setValue('edited in A')
  await wrapper.get('form.knowledge-editor').trigger('submit')
  await flushPromises()
  expect(fake.saveDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      id: 'a-root',
      scope: { kind: 'binding', bindingId: 'a-root' },
      answer: 'edited in A',
    }),
  )
  expect(wrapper.get('form.knowledge-editor').text()).not.toContain('another-product')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '原始资料')!
    .trigger('click')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '刷新')!
    .trigger('click')
  await flushPromises()
  const rawSources = wrapper.get('.knowledge-sources')
  expect(rawSources.findAll('button').some((button) => button.text().includes('导出'))).toBe(false)
  const origin = rawSources.findAll('article').find((row) => row.text().includes('b-origin'))
  expect(origin?.text()).toContain('来源店铺：b')
  expect(rawSources.text()).toContain('text-a-origin')
  expect(rawSources.text()).not.toContain('已删除的商品资料')
  expect(rawSources.text()).not.toContain('版本历史')
  expect(rawSources.find('[data-source-group="history"]').exists()).toBe(false)
  wrapper.getComponent(KnowledgeStoreSelect).vm.$emit('change', 'b')
  await flushPromises()
  await wrapper.get('[data-testid="product-knowledge"]').trigger('click')
  await flushPromises()
  expect(wrapper.findAll('.knowledge-entry').map((row) => row.text())).toEqual([
    expect.stringContaining('question-shared'),
    expect.stringContaining('question-b-root'),
    expect.stringContaining('question-b-sku'),
  ])
  await wrapper
    .findAll('.knowledge-entry')
    .find((row) => row.text().includes('question-b-sku'))!
    .trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="draft-answer"]').setValue('edited in B')
  await wrapper.get('form.knowledge-editor').trigger('submit')
  await flushPromises()
  expect(fake.saveDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      id: 'b-sku',
      scope: { kind: 'binding', bindingId: 'b-sku' },
      answer: 'edited in B',
    }),
  )
  wrapper.unmount()
})

it('persists only the current-shop override through the manager and round trips its long shared question through publication and backups', async () => {
  const directory = createKnowledgeTestDirectory('knowledge-manager-sqlite-')
  let repo = createKnowledgeRepository({ directory: join(directory, 'live'), workspaceId: 'w' })
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  try {
    const canonical = repo.saveCanonical({ title: 'shared' })
    const a = repo.bindProduct({ canonicalId: canonical.id, storeId: 'a', productId: 'pa' })
    const b = repo.bindProduct({
      canonicalId: canonical.id,
      storeId: 'b',
      productId: 'pb',
      skuId: 'blue',
    })
    const origin = repo.saveSource({
      storeId: 'b',
      bindingId: b.id,
      kind: 'manual',
      label: 'B evidence',
      text: 'B source',
    })
    const privateB = repo.saveDraft({
      scope: { kind: 'binding', bindingId: b.id },
      question: 'B private',
      answer: 'unchanged B',
    })
    const localA = repo.saveDraft({
      scope: { kind: 'binding', bindingId: a.id },
      question: 'A local',
      answer: 'old A',
    })
    fake.query.mockImplementation(async (query) => repo.query(query))
    fake.saveDraft.mockImplementation(async (input: KnowledgeDraftInput) => repo.saveDraft(input))
    fake.publish.mockImplementation(async (v: KnowledgeVersion) =>
      repo.publish({
        entryId: v.id,
        expectedDraftRevision: v.revision,
        expectedSourceRevisions: Object.fromEntries(
          v.sourceRefs.map((r) => [r.sourceId, r.revision]),
        ),
      }),
    )
    await manager.openProduct(repo.listProducts({ storeId: 'a' }).items[0]!)
    expect(manager.detail.value?.bindings).toHaveLength(2)
    expect(manager.editableEntries.value.map((e) => e.id)).toEqual([localA.id])
    expect(() => manager.editEntry(repo.getEntry(privateB.id)!)).toThrow('所属店铺')
    manager.editEntry(repo.getEntry(localA.id)!)
    manager.draft.value!.answer = 'saved A'
    manager.changed()
    await manager.saveDraft()
    expect(repo.getEntry(localA.id)?.draft.answer).toBe('saved A')
    expect(repo.getEntry(privateB.id)?.draft).toEqual(privateB)
    // A stale or injected editor scope cannot autosave into B, even though the full family is retained.
    manager.draft.value!.scope = { kind: 'binding', bindingId: b.id }
    manager.changed()
    await expect(manager.saveDraft()).rejects.toThrow('所属店铺')
    manager.discardDraft()
    await manager.writeOne()
    manager.setScope('canonical')
    manager.draft.value!.question = '完整问题'.repeat(1000)
    manager.draft.value!.answer = 'shared answer'
    manager.draft.value!.sourceRefs = [{ sourceId: origin.id, revision: 1 }]
    manager.changed()
    await manager.saveDraft()
    const id = manager.draft.value!.id!
    await manager.prepareReview()
    expect(manager.affected.value.sort()).toEqual(['a', 'b'])
    await manager.confirmPublish()
    expect(repo.getEntry(id)?.status).toBe('approved')
    await manager.closeEditor()
    repo.dispose()
    repo = createKnowledgeRepository({ directory: join(directory, 'live'), workspaceId: 'reopen' })
    await manager.openProduct(repo.listProducts({ storeId: 'a' }).items[0]!)
    expect(manager.sources.value.map((s) => s.id)).toContain(origin.id)
    manager.editEntry(repo.getEntry(id)!)
    manager.draft.value!.answer = 'reopened edit'
    manager.changed()
    await manager.saveDraft()
    expect(repo.getEntry(id)?.draft.question).toHaveLength(4000)
    for (const scope of [undefined, { canonicalId: canonical.id }]) {
      const backup = repo.createBackup(join(directory, 'backups'), scope)
      inspectKnowledgeBackup(backup.directory)
      repo.dispose()
      restoreKnowledgeBackup({
        directory: join(directory, 'live'),
        backupDirectory: backup.directory,
      })
      repo = createKnowledgeRepository({
        directory: join(directory, 'live'),
        workspaceId: 'restored',
      })
      expect(repo.getEntry(id)?.draft.answer).toBe('reopened edit')
      expect(repo.getEntry(id)?.approved?.answer).toBe('shared answer')
      expect(repo.getEntry(privateB.id)?.draft).toEqual(privateB)
    }
  } finally {
    wrapper.unmount()
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})
it('keeps learning on the product list and removes task navigation', async () => {
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  fake.pipeline.mockResolvedValue({ jobId: 'learning-one' })
  manager.estimate.value = {
    estimateId: 'estimate',
    sources: 1,
    images: 0,
    characters: 1,
    estimatedTokens: 1,
    message: '',
  }
  // Prepare the same single-product selection used by the actual card action.
  const original = fake.query.getMockImplementation()!
  fake.query.mockImplementation(async (input) =>
    input.type === 'detail' ? { sources: [], bindings: [] } : original(input),
  )
  await manager.learnProduct({
    id: 'one',
    canonicalId: 'c',
    storeId: 'a',
    productId: 'p',
    skuId: '',
    title: 'one',
    revision: 1,
    active: true,
    updatedAt: 1,
  })
  manager.estimate.value = {
    estimateId: 'estimate',
    sources: 1,
    images: 0,
    characters: 1,
    estimatedTokens: 1,
    message: '',
  }
  await manager.startLearn()
  expect(manager.view.value).toBe('library')
  expect(fake.pipeline).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'start', bindingIds: ['one'] }),
  )
  wrapper.unmount()
  const screen = await setup()
  expect(screen.wrapper.findAll('nav button').some((b) => b.text().startsWith('任务'))).toBe(false)
  screen.wrapper.unmount()
})
it('shows loading and progress only on the owning product and preserves recovery actions inline', async () => {
  const directory = createKnowledgeTestDirectory('knowledge-inline-')
  const repo = createKnowledgeRepository({ directory, workspaceId: 'w' })
  try {
    for (const productId of ['one', 'two']) {
      const c = repo.saveCanonical({ title: productId })
      repo.bindProduct({ canonicalId: c.id, storeId: 'a', productId, title: productId })
    }
    const products = repo.listProducts({ storeId: 'a' }).items
    const binding = products[0]!.binding
    const job: KnowledgeJob = {
      id: 'job',
      storeId: 'a',
      kind: 'learn',
      revision: 1,
      status: 'running',
      payload: { bindingIds: [binding.id] },
      checkpoint: {},
      progress: { completed: 2, total: 8 },
      error: '',
      createdAt: 1,
      updatedAt: 1,
    }
    const wrapper = mount(KnowledgeProductCards, {
      props: {
        products,
        selection: [],
        page: 0,
        canLearn: true,
        loadAsset: async () => '',
        jobs: [job],
        pending: false,
      },
    })
    const cards = wrapper.findAll('article')
    expect(cards[0]!.find('.knowledge-card-media .knowledge-job-progress').exists()).toBe(true)
    expect(cards[0]!.find('.knowledge-job-progress--compact').exists()).toBe(true)
    expect(cards[0]!.find('progress').attributes('value')).toBe('2')
    expect(cards[0]!.find('.progress-spinner').exists()).toBe(true)
    expect(cards[0]!.text()).toContain('资料步数')
    expect(cards[1]!.find('progress').exists()).toBe(false)
    expect(cards[0]!.findAll('button').some((b) => b.text() === '开始学习')).toBe(false)
    await cards[0]!
      .findAll('button')
      .find((b) => b.text() === '暂停')!
      .trigger('click')
    expect(wrapper.emitted('job-action')?.[0]).toEqual([
      { action: 'pause', storeId: 'a', jobId: 'job' },
    ])
    await wrapper.setProps({
      jobs: [{ ...job, status: 'succeeded', progress: { completed: 8, total: 8 } }],
    })
    expect(wrapper.find('.progress-spinner').exists()).toBe(false)
    expect(wrapper.text()).toContain('待审核')
    await wrapper.setProps({
      jobs: [
        { ...job, id: 'newer-completed', status: 'succeeded', createdAt: 2 },
        { ...job, status: 'failed', checkpoint: { state: 'received' } },
      ],
    })
    expect(wrapper.findAll('button').some((button) => button.text().includes('计费'))).toBe(true)
    await wrapper.setProps({ jobs: [{ ...job, storeId: 'other' }] })
    expect(wrapper.find('progress').exists()).toBe(false)
    wrapper.unmount()
  } finally {
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})
it('refreshes inline running progress and stops polling after unmount', async () => {
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  const original = fake.query.getMockImplementation()!
  fake.query.mockImplementation(async (input) =>
    input.type === 'jobs'
      ? {
          items: [
            {
              id: 'running',
              kind: 'learn',
              storeId: 'a',
              payload: { bindingIds: ['one'] },
              checkpoint: {},
              status: 'running',
              progress: { completed: 1, total: 8 },
            },
          ],
          total: 1,
          revision: 1,
        }
      : original(input),
  )
  vi.useFakeTimers()
  try {
    await manager.refresh()
    const count = () => fake.query.mock.calls.filter(([input]) => input.type === 'jobs').length
    const before = count()
    await vi.advanceTimersByTimeAsync(1500)
    expect(count()).toBe(before + 1)
    wrapper.unmount()
    const stopped = count()
    await vi.advanceTimersByTimeAsync(3000)
    expect(count()).toBe(stopped)
  } finally {
    vi.useRealTimers()
  }
})
it('loads every page of unfinished progress rather than losing older recovery controls', async () => {
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  const original = fake.query.getMockImplementation()!
  const jobs = Array.from({ length: 101 }, (_, i) => ({
    id: `paused-${i}`,
    storeId: 'a',
    kind: 'learn',
    status: 'paused',
    payload: { bindingIds: ['one'] },
    checkpoint: {},
    progress: { completed: 0, total: 2 },
  }))
  fake.query.mockImplementation(async (input) =>
    input.type === 'jobs'
      ? {
          items: jobs.slice(input.page.offset || 0, (input.page.offset || 0) + 100),
          total: 101,
          revision: 1,
        }
      : original(input),
  )
  await manager.refresh()
  expect(manager.jobs.value).toHaveLength(101)
  wrapper.unmount()
})

it('shows backup instead of export and keeps import and restore scoped to the current shop', async () => {
  const { wrapper } = await setup(false, false, () => {
    fake.pipeline.mockResolvedValue({ catalog: true })
  })
  const toolbar = wrapper.findComponent(KnowledgeToolbar)
  expect(toolbar.findAll('button').map((button) => button.text())).toContain('备份')
  expect(toolbar.text()).not.toContain('导出')
  // These fixtures verify routing only and stop before real collection.
  fake.pipeline.mockRejectedValue(new Error('fixture stops before external operation'))
  await toolbar.get('button.primary').trigger('click')
  await flushPromises()
  expect(fake.pipeline).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'catalog', storeId: 'a' }),
  )
  toolbar.vm.$emit('backup')
  await flushPromises()
  expect(fake.backup).toHaveBeenLastCalledWith(undefined, 'a', undefined)
  fake.restorePreview.mockResolvedValue(undefined)
  toolbar.vm.$emit('restore')
  await flushPromises()
  expect(fake.restorePreview).toHaveBeenCalledWith('a')
  expect(fake.restore).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('keeps learning outside import and avoids paid estimates when this shop has no materials', async () => {
  const { wrapper } = await setup(false, true)
  await wrapper
    .findAll('button')
    .find((b) => b.text() === '设置')!
    .trigger('click')
  await flushPromises()
  fake.pipeline.mockClear().mockResolvedValue({ sourceIds: [] })
  await wrapper.get('[data-testid="learn-store-materials"]').trigger('click')
  await flushPromises()
  expect(fake.pipeline).toHaveBeenCalledWith({ action: 'store-materials', storeId: 'a' })
  expect(fake.pipeline).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'estimate' }))
  expect(wrapper.text()).toContain('请先通过“导入”添加资料文件')
  wrapper.unmount()
})
it('backs up the entire current shop even with a product detail open', async () => {
  const { wrapper, manager } = await setup(true)
  manager!.detail.value = {
    canonical: { id: 'family' },
    bindings: [],
    entries: [],
  } as unknown as NonNullable<ReturnType<typeof useKnowledgeManager>['detail']['value']>
  await manager!.backupStore()
  expect(fake.backup).toHaveBeenLastCalledWith(undefined, 'a', undefined)
  wrapper.unmount()
})
it('renders the compact product row with title, id and source on one line, summary and bounded images', async () => {
  const card: KnowledgeProductCard = {
    canonical: { id: 'c', title: '共享标题', code: 'CODE', revision: 1, updatedAt: 1 },
    binding: {
      id: 'b',
      canonicalId: 'c',
      storeId: 'a',
      productId: 'product-1',
      skuId: '',
      title: '本店标题',
      revision: 2,
      active: true,
      updatedAt: 1,
    },
    sources: 2,
    approved: 3,
    drafts: 1,
    displayTitle: '本店展示标题',
    summary: '这是列表按需投影的简短文案摘要',
    copyLength: 275,
    imageAssetIds: ['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7'],
    productSummary: {
      skuCount: 2,
      specifications: ['颜色：红'],
      capturedAt: 10,
      expiresAt: 20,
      expired: false,
      price: '16.60',
      priceMax: '64.40',
      priceExpired: true,
      code: 'PLATFORM-CODE',
    },
    sourceSummary: {
      count: 2,
      kinds: ['platform', 'manual'],
      thumbnailAssetId: 'i1',
    },
  }
  const wrapper = mount(KnowledgeProductCards, {
    props: {
      products: [card],
      selection: [],
      page: 1,
      canLearn: false,
      loadAsset: vi.fn(async (id: string) => `data:image/png;base64,${id}`),
    },
    global: { stubs: { ElImageViewer: true } },
  })
  const article = wrapper.get('article')
  const heading = article.get('.knowledge-card-heading')
  expect(heading.text()).toContain('21 本店展示标题')
  expect(heading.get('.card-price').text()).toBe('历史价 ¥16.60–¥64.40')
  expect(heading.text()).toContain('product-1')
  expect(heading.text()).toContain('平台采集 / 手工资料')
  expect(article.get('.knowledge-card-summary').text()).toContain('简短文案摘要')
  expect(article.get('.knowledge-card-meta').text()).toContain('共享商品：共享标题')
  await flushPromises()
  const thumbnails = article.findAll('.knowledge-card-media .knowledge-thumbnail')
  expect(thumbnails).toHaveLength(6)
  await thumbnails[3]!.trigger('click')
  const viewer = wrapper.getComponent({ name: 'ElImageViewer' })
  expect(viewer.props('initialIndex')).toBe(3)
  expect(viewer.props('urlList')).toEqual(
    card.imageAssetIds!.slice(0, 6).map((id) => `data:image/png;base64,${id}`),
  )
  expect(article.text()).toContain('AI上下文 · 说明 275 字')
  await article
    .findAll('button')
    .find((button) => button.text().includes('关联其他店铺'))!
    .trigger('click')
  expect(wrapper.emitted('bindings')?.[0]).toEqual([card])
  expect(article.text()).toContain('3 条已审核')
  expect(article.text()).toContain('1 条草稿')
  expect(article.get('[data-testid="product-edit"]').text()).toBe('编辑')
  wrapper.unmount()
})
it('在手写商品窗口使用可搜索的共享商品缩略图选择器', async () => {
  const card = productCard('p1', '同款锁芯')
  const { wrapper } = await setup(false, true, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'canonicals'
        ? {
            items: [
              {
                ...card.canonical,
                title: '同款锁芯',
                code: 'LOCK-01',
                thumbnailAssetId: 'lock-photo',
              },
            ],
            total: 1,
            revision: 1,
          }
        : original(input),
    )
    fake.asset.mockResolvedValue('data:image/png;base64,cGhvdG8=')
  })
  await wrapper
    .findAll('button')
    .find((button) => button.text().includes('自己写一件'))!
    .trigger('click')
  await flushPromises()
  const picker = wrapper.get('.knowledge-modal .shared-product-select')
  await picker.get('.el-select__wrapper').trigger('click')
  await flushPromises()
  const option = Array.from(
    document.querySelectorAll<HTMLElement>('.shared-product-select-popper [role="option"]'),
  ).find((element) => element.textContent?.includes('同款锁芯'))!
  expect(option.textContent).toContain('LOCK-01')
  expect(option.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,cGhvdG8=')
  option.click()
  await flushPromises()
  expect(picker.get('.shared-product-select-current').text()).toContain('同款锁芯')
  wrapper.unmount()
  fake.asset.mockReset()
})

it('guards unsaved product edits on route leave and closes cleanly on cancel', async () => {
  const { wrapper, manager: state } = await setup(true)
  const manager = state!
  const card: KnowledgeProductCard = {
    canonical: { id: 'c', title: '共享标题', code: 'CODE', revision: 1, updatedAt: 1 },
    binding: {
      id: 'b',
      canonicalId: 'c',
      storeId: 'a',
      productId: 'product-1',
      skuId: '',
      title: '本店标题',
      revision: 2,
      active: true,
      updatedAt: 1,
    },
    sources: 0,
    approved: 0,
    drafts: 0,
    sourceSummary: { count: 0, kinds: [], thumbnailAssetId: null },
  }
  const original = fake.query.getMockImplementation()!
  fake.query.mockImplementation(async (input) =>
    input.type === 'products'
      ? { items: [card], total: 1, revision: 1 }
      : input.type === 'detail'
        ? { canonical: card.canonical, bindings: [card.binding], entries: [], sources: [] }
        : original(input),
  )
  await manager.refresh()
  fake.productProfile.mockResolvedValue({
    canonical: card.canonical,
    binding: card.binding,
    title: card.binding.title,
    productId: card.binding.productId,
    storeId: 'a',
    copy: '',
    copySource: 'empty',
    manualPrice: '',
    notes: '',
    manualSourceId: null,
    manualSourceRevision: null,
    images: [],
    knowledgePoints: [],
    knowledge: { approved: 0, drafts: 0 },
    platformPrice: { prices: [], capturedAt: null, expiresAt: null, expired: false },
    sources: { count: 0, kinds: [] },
  })
  await manager.openProductProfile(manager.products.value[0]!)
  manager.updateProductProfileForm({
    title: '忽略的标题',
    manualPrice: '',
    notes: '尚未保存的备注',
    copy: '',
  })
  expect(await manager.prepareLeave()).toBe(false)
  expect(manager.productProfileError.value).toContain('未保存')
  fake.saveProductProfile.mockRejectedValueOnce(Error('商品资料已变化，请刷新后重试'))
  expect(await manager.saveProductProfile()).toBe(false)
  expect(manager.productProfileError.value).toContain('已变化')
  expect(manager.productProfileForm.value?.notes).toBe('尚未保存的备注')
  expect(manager.productProfile.value?.binding.id).toBe('b')
  await manager.closeProductProfile()
  expect(manager.productProfile.value).toBeUndefined()
  expect(fake.saveProductProfile).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})
it('opens the product profile modal from the row, saves once and returns to the refreshed list', async () => {
  const card: KnowledgeProductCard = {
    canonical: { id: 'c', title: '共享标题', code: 'CODE', revision: 1, updatedAt: 1 },
    binding: {
      id: 'b',
      canonicalId: 'c',
      storeId: 'a',
      productId: 'product-1',
      skuId: '',
      title: '本店标题',
      revision: 2,
      active: true,
      updatedAt: 1,
    },
    sources: 1,
    approved: 2,
    drafts: 1,
    summary: '列表文案摘要',
    imageAssetIds: [],
    sourceSummary: { count: 1, kinds: ['platform'], thumbnailAssetId: null },
  }
  const version = savedVersion({
    id: 'profile-point',
    scope: { kind: 'canonical', canonicalId: card.canonical.id },
    question: '这款商品的材质？',
    answer: '黄铜',
  })
  const point: KnowledgeEntry = {
    id: version.id,
    revision: version.revision,
    status: 'approved',
    draft: version,
    approved: version,
  }
  const opened = {
    canonical: card.canonical,
    binding: card.binding,
    title: '本店标题',
    productId: 'product-1',
    storeId: 'a',
    copy: '列表文案摘要',
    copySource: 'platform' as const,
    manualPrice: '18.00',
    notes: '已有备注',
    manualSourceId: null,
    manualSourceRevision: null,
    images: [],
    knowledgePoints: [{ ...point, question: version.question, answer: version.answer }],
    knowledge: { approved: 2, drafts: 1 },
    platformPrice: { prices: [], capturedAt: null, expiresAt: null, expired: false },
    sources: { count: 1, kinds: ['platform' as const] },
  }
  let queryCalls = 0
  const { wrapper } = await setup(false, false, () => {
    fake.productProfile.mockResolvedValue(opened)
    fake.saveProductProfile.mockResolvedValue({
      ...opened,
      title: '本店标题',
      manualPrice: '18.00',
      copy: '保存说明',
    })
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) => {
      queryCalls++
      return input.type === 'products'
        ? { items: [card], total: 1, revision: 1 }
        : input.type === 'detail'
          ? { canonical: card.canonical, bindings: [card.binding], entries: [point], sources: [] }
          : original(input)
    })
  })
  const row = wrapper.get('[data-testid="product-edit"]')
  await row.trigger('click')
  await flushPromises()
  expect(fake.productProfile).toHaveBeenCalledWith('a', 'b')
  const editor = wrapper.get('.product-editor-workspace')
  expect(editor.attributes('role')).toBe('dialog')
  expect(editor.get('.knowledge-product-profile').isVisible()).toBe(true)
  await wrapper.get('[aria-label="AI上下文"]').setValue('保存说明')
  fake.productProfile.mockResolvedValueOnce({
    ...opened,
    knowledgePoints: [],
    knowledge: { approved: 1, drafts: 1 },
  })
  await editor.get('[aria-label="删除知识点：这款商品的材质？"]').trigger('click')
  const deletion = wrapper.get('[aria-label="删除知识点"]')
  expect(deletion.text()).toContain('所有关联店铺')
  await deletion.get('.danger').trigger('click')
  await flushPromises()
  expect(fake.command).toHaveBeenCalledWith({
    type: 'delete-entry',
    entryId: point.id,
    expectedRevision: point.revision,
  })
  expect(editor.find('[aria-label="删除知识点：这款商品的材质？"]').exists()).toBe(false)
  expect(editor.get<HTMLTextAreaElement>('[aria-label="AI上下文"]').element.value).toBe('保存说明')
  expect(wrapper.find('[aria-label="手工价格"]').exists()).toBe(false)
  const tab = (label: string) => editor.findAll('nav button').find((item) => item.text() === label)!
  expect(editor.findAll('nav button').map((item) => item.text())).not.toContain('共享与SKU关联')
  await tab('知识问答').trigger('click')
  await flushPromises()
  expect(editor.get('.knowledge-review-grid').isVisible()).toBe(true)
  await tab('整理知识库').trigger('click')
  await flushPromises()
  const panel = editor.get('.knowledge-image-editor')
  expect(panel.isVisible()).toBe(true)
  expect(editor.find('[role="dialog"]').exists()).toBe(false)
  await tab('商品资料').trigger('click')
  await flushPromises()
  expect(panel.isVisible()).toBe(false)
  await tab('整理知识库').trigger('click')
  await flushPromises()
  expect(editor.get('.knowledge-image-editor').element).toBe(panel.element)
  await tab('商品资料').trigger('click')
  await flushPromises()
  expect(editor.get<HTMLInputElement>('[aria-label="商品标题"]').element.value).toBe('本店标题')
  expect(editor.findAll('nav button').map((item) => item.text())).not.toContain('共享与SKU关联')
  await tab('知识问答').trigger('click')
  await flushPromises()
  expect(editor.get('.knowledge-review-grid').isVisible()).toBe(true)
  await tab('商品资料').trigger('click')
  await flushPromises()
  expect(editor.get<HTMLInputElement>('[aria-label="商品标题"]').element.value).toBe('本店标题')
  const beforeRefresh = queryCalls
  await editor.get('.knowledge-workspace-save').trigger('click')
  await flushPromises()
  expect(fake.saveProductProfile).toHaveBeenCalledTimes(1)
  expect(fake.saveProductProfile).toHaveBeenCalledWith(
    expect.objectContaining({
      storeId: 'a',
      bindingId: 'b',
      expectedBindingRevision: 2,
      title: '本店标题',
      manualPrice: '18.00',
      notes: '已有备注',
      copy: '保存说明',
    }),
  )
  expect(wrapper.find('.product-editor-workspace').exists()).toBe(false)
  expect(queryCalls).toBeGreaterThan(beforeRefresh)
  await wrapper
    .findAll('button')
    .find((button) => button.text().includes('关联其他店铺'))!
    .trigger('click')
  await flushPromises()
  expect(wrapper.get('.pair-dialog').text()).toContain('按标题批量关联')
  expect(wrapper.find('.product-editor-workspace').exists()).toBe(false)
  wrapper.unmount()
})

it('采集任务直接显示持久诊断，旧任务提示继续后记录，文本按纯文本渲染', () => {
  const job: KnowledgeJob = {
    id: 'j',
    storeId: 's',
    kind: 'collect',
    status: 'paused',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    payload: {},
    checkpoint: {},
    progress: { completed: 0, total: 10 },
    error: '页面错误',
  }
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.text()).toContain('旧任务未记录详细日志')
  return wrapper
    .setProps({
      job: {
        ...job,
        checkpoint: {
          diagnostics: [
            {
              at: 1,
              step: '读取详情入口',
              status: 'failed',
              path: '/goods/goods_list',
              message: '<script>页面错误</script>',
            },
          ],
        },
      },
    })
    .then(() => {
      expect(wrapper.text()).toContain('读取详情入口 · 失败')
      expect(wrapper.text()).toContain('<script>页面错误</script>')
      expect(wrapper.find('script').exists()).toBe(false)
      wrapper.unmount()
    })
})

it.each(['running', 'succeeded'] as const)(
  'never selects an automatic-fill %s child as the main product learning job',
  (status) => {
    const card = productCard('p', '自动建议隔离样品')
    const parent: KnowledgeJob = {
      id: 'parent-human',
      kind: 'learn',
      storeId: card.binding.storeId,
      status: 'paused',
      revision: 1,
      createdAt: 1,
      updatedAt: 2,
      payload: { productLearning: true, bindingIds: [card.binding.id], bindingId: card.binding.id },
      checkpoint: { stage: 'human', state: 'ready' },
      progress: { completed: 13, total: 13 },
      error: '',
    }
    const child: KnowledgeJob = {
      ...parent,
      id: 'automatic-child',
      status,
      createdAt: 3,
      updatedAt: 4,
      payload: { ...parent.payload, automaticFill: { parentJobId: parent.id } },
    }
    const wrapper = mount(KnowledgeProductCards, {
      props: {
        canLearn: true,
        products: [card],
        selection: [],
        page: 0,
        jobs: [child, parent],
        loadAsset: async () => '',
      },
    })
    expect(wrapper.getComponent(KnowledgeJobProgress).props('job').id).toBe('parent-human')
    wrapper.unmount()
  },
)

it('offers visible training, review, backup, raw materials and edit actions on product cards', async () => {
  const directory = createKnowledgeTestDirectory('knowledge-card-actions-')
  const repository = createKnowledgeRepository({ directory, workspaceId: 'w' })
  try {
    const canonical = repository.saveCanonical({ title: '商品' })
    repository.bindProduct({
      canonicalId: canonical.id,
      storeId: 's',
      productId: '123',
      title: '商品',
    })
    const card = repository.listProducts({ storeId: 's' }).items[0]!
    const wrapper = mount(KnowledgeProductCards, {
      props: {
        canLearn: true,
        products: [card],
        selection: [],
        page: 0,
        loadAsset: async () => '',
      },
    })
    expect(
      wrapper.findAll('.knowledge-card-actions button').map((button) => button.text()),
    ).toEqual(['编辑', '更多', '同款备份', 'AI训练场'])
    expect(wrapper.get('.card-more').attributes('popovertarget')).toBe(
      wrapper.get('[popover="auto"]').attributes('id'),
    )
    expect(wrapper.get('[popover="auto"]').text()).toContain('同款备份')
    expect(wrapper.find('[data-testid="knowledge-card-approve"]').exists()).toBe(false)
    await wrapper
      .findAll('.knowledge-card-actions button')
      .find((b) => b.text() === '同款备份')!
      .trigger('click')
    expect(wrapper.emitted('backup')).toEqual([[card.canonical.id, card.binding.id]])
    await wrapper.setProps({ products: [{ ...card, drafts: 3 }] })
    const approve = wrapper.find('[data-testid="knowledge-card-approve"]')
    expect(approve.element.previousElementSibling?.textContent?.trim()).toBe('编辑')
    expect(approve.text()).toBe('通过审核')
    expect(approve.classes()).toContain('primary')
    await approve.trigger('click')
    expect(wrapper.emitted('approve')).toEqual([[{ ...card, drafts: 3 }]])
    await wrapper.setProps({ approving: card.binding.id })
    expect(wrapper.find('[data-testid="knowledge-card-approve"]').text()).toBe('审核中…')
    await wrapper.setProps({ approving: '', products: [{ ...card, drafts: 0, approved: 2 }] })
    expect(wrapper.find('[data-testid="knowledge-card-approve"]').exists()).toBe(false)
    wrapper.unmount()
  } finally {
    repository.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('collapses long image training descriptions on the product card', async () => {
  const directory = createKnowledgeTestDirectory('knowledge-card-description-')
  const repository = createKnowledgeRepository({ directory, workspaceId: 'w' })
  try {
    const canonical = repository.saveCanonical({ title: '商品' })
    repository.bindProduct({
      canonicalId: canonical.id,
      storeId: 's',
      productId: '123',
      title: '商品',
    })
    const card = repository.listProducts({ storeId: 's' }).items[0]!
    card.sourceSummary.imageTraining = [
      {
        sourceId: 'source-a',
        sourceRevision: 1,
        assetId: null,
        imagePath: 'images/carousel_01.jpg',
        status: '已审核',
        description: '这是一段很长的图片训练说明，用来验证商品卡片默认折叠。'.repeat(4),
        group: 'carousel',
        position: 1,
      },
    ]
    const wrapper = mount(KnowledgeProductCards, {
      props: {
        canLearn: true,
        products: [card],
        selection: [],
        page: 0,
        loadAsset: async () => '',
      },
    })
    expect(wrapper.get('.knowledge-image-description').classes()).not.toContain('expanded')
    await wrapper.get('.knowledge-image-description-toggle').trigger('click')
    expect(wrapper.get('.knowledge-image-description').classes()).toContain('expanded')
    await wrapper.get('.knowledge-image-description-toggle').trigger('click')
    expect(wrapper.get('.knowledge-image-description').classes()).not.toContain('expanded')
    wrapper.unmount()
  } finally {
    repository.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each(['local', 'managed'] as const)(
  'routes learning through sources in %s mode without automatically starting a model request',
  async (modelMode) => {
    const card = productCard('p1', '商品训练样品')
    card.sourceSummary.thumbnailAssetId = 'editor-product-thumb'
    const { wrapper } = await setup(false, true, () => {
      fake.asset.mockResolvedValue('data:image/png;base64,aW1hZ2U=')
      useRuntimeStore().snapshot.capabilities.modelMode = modelMode
      const original = fake.query.getMockImplementation()!
      fake.query.mockImplementation(async (input) =>
        input.type === 'products'
          ? { items: [card], total: 1, revision: 1 }
          : input.type === 'detail'
            ? { canonical: card.canonical, bindings: [card.binding], entries: [], sources: [] }
            : original(input),
      )
    })
    fake.pipeline.mockClear()
    wrapper.getComponent(KnowledgeProductCards).vm.$emit('knowledge', card)
    await flushPromises()
    expect(wrapper.get('.knowledge-workspace-thumbnail img').attributes('src')).toBe(
      'data:image/png;base64,aW1hZ2U=',
    )
    expect(wrapper.get('.knowledge-workspace-meta').text()).toContain('商品 ID p1')
    expect(wrapper.find('[data-testid="knowledge-detail-training"]').exists()).toBe(false)
    await wrapper
      .findAll('.knowledge-workspace > nav button')
      .find((button) => button.text() === '原始资料')!
      .trigger('click')
    await flushPromises()
    expect(
      wrapper.findAll('.knowledge-workspace > nav button').map((button) => button.text()),
    ).toEqual([
      '商品资料',
      '知识问答',
      '原始资料',
      ...(modelMode === 'managed' ? ['发送上下文'] : []),
      '整理知识库',
    ])
    if (modelMode === 'local') {
      await wrapper
        .findAll('.source-actions button')
        .find((button) => button.text() === '商品综合学习…')!
        .trigger('click')
      await flushPromises()
      const panel = wrapper.getComponent(KnowledgeProductPackage)
      expect(panel.props('binding')).toEqual(card.binding)
      expect(panel.props('unlimitedCalls')).toBe(true)
      expect(panel.props('autoRetry')).toBe(true)
      expect(fake.productPackage).toHaveBeenCalledWith({
        action: 'read',
        storeId: 'a',
        bindingId: card.binding.id,
      })
    } else {
      expect(wrapper.findComponent(KnowledgeProductPackage).exists()).toBe(false)
      expect(wrapper.findAll('.source-actions button').map((button) => button.text())).toContain(
        '学习本商品资料',
      )
      fake.productReplyRequests.mockResolvedValue([
        {
          id: 1,
          at: 1,
          endpoint: '/api/client/chat/completions',
          model: '托管模型',
          body: '{"messages":[{"content":"实际发送正文"}]}',
          truncated: false,
        },
      ])
      await wrapper
        .findAll('.knowledge-workspace > nav button')
        .find((button) => button.text() === '发送上下文')!
        .trigger('click')
      await flushPromises()
      expect(fake.productReplyRequests).toHaveBeenCalledWith(card.binding.id)
      expect(wrapper.get('.product-reply-requests pre').text()).toContain('实际发送正文')
    }
    expect(fake.pipeline).not.toHaveBeenCalled()
    expect(fake.publish).not.toHaveBeenCalled()
    wrapper.unmount()
  },
)

it('passes explicit unlimited and retry choices through the local product estimate bridge', async () => {
  const card = productCard('p1', '不限次数样品')
  const { wrapper } = await setup(false, true, () => {
    useRuntimeStore().snapshot.capabilities.modelMode = 'local'
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'products'
        ? { items: [card], total: 1, revision: 1 }
        : input.type === 'detail'
          ? { canonical: card.canonical, bindings: [card.binding], entries: [], sources: [] }
          : original(input),
    )
  })
  wrapper.getComponent(KnowledgeProductCards).vm.$emit('knowledge', card)
  await flushPromises()
  await wrapper
    .findAll('.knowledge-workspace > nav button')
    .find((button) => button.text() === '原始资料')!
    .trigger('click')
  await flushPromises()
  await wrapper
    .findAll('.source-actions button')
    .find((button) => button.text() === '商品综合学习…')!
    .trigger('click')
  await flushPromises()
  fake.pipeline.mockClear()
  const panel = wrapper.getComponent(KnowledgeProductPackage)
  await panel.props('estimate')('standard', false, {
    unlimitedCalls: true,
    autoRetry: true,
    collectQuestions: true,
  })
  expect(fake.pipeline).toHaveBeenCalledWith({
    action: 'product-estimate',
    storeId: 'a',
    bindingId: card.binding.id,
    mode: 'standard',
    force: false,
    unlimitedCalls: true,
    autoRetry: true,
    collectQuestions: true,
  })
  fake.pipeline.mockClear()
  await panel.props('reviewRead')!('job')
  await panel.props('reviewSave')!('job', {
    expectedReviewRevision: 1,
    sourceFingerprint: 'snapshot',
    answers: [{ questionId: 'q', decision: 'keep-unknown', text: '' }],
  })
  await panel.props('reviewComplete')!('job', {
    expectedReviewRevision: 2,
    sourceFingerprint: 'snapshot',
    requestId: 'explicit-completion',
  })
  await panel.props('reviewAutoFill')!('job', {
    expectedReviewRevision: 2,
    sourceFingerprint: 'snapshot',
    requestId: 'explicit-ai-suggestion',
  })
  expect(fake.pipeline.mock.calls.map(([input]) => input)).toEqual([
    { action: 'product-review-read', storeId: 'a', jobId: 'job' },
    {
      action: 'product-review-save',
      storeId: 'a',
      jobId: 'job',
      expectedReviewRevision: 1,
      sourceFingerprint: 'snapshot',
      answers: [{ questionId: 'q', decision: 'keep-unknown', text: '' }],
    },
    {
      action: 'product-review-complete',
      storeId: 'a',
      jobId: 'job',
      expectedReviewRevision: 2,
      sourceFingerprint: 'snapshot',
      requestId: 'explicit-completion',
    },
    {
      action: 'product-review-auto-fill',
      storeId: 'a',
      jobId: 'job',
      expectedReviewRevision: 2,
      sourceFingerprint: 'snapshot',
      requestId: 'explicit-ai-suggestion',
    },
  ])
  expect(fake.publish).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('keeps root product training behind the existing unsaved-package close guard', async () => {
  const { wrapper, manager } = await setup(true)
  manager!.setPackageSaveGuard(async () => {
    throw Error('保留未保存的人工包')
  })
  fake.query.mockClear()
  await expect(manager!.openProduct(productCard('p1', '样品'), 'package')).rejects.toThrow(
    '保留未保存的人工包',
  )
  expect(fake.query).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('keeps the bulk bar visible and reflects the current page selection in its header checkbox', async () => {
  const { wrapper } = await setup(false, false, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'products'
        ? {
            items: [productCard('p1', '商品一'), productCard('p2', '商品二')],
            total: 2,
            revision: 1,
          }
        : original(input),
    )
  })
  const cardCheckboxes = () => wrapper.findAll('.knowledge-card > input[type="checkbox"]')
  expect(cardCheckboxes()).toHaveLength(2)
  const bar = wrapper.get('.knowledge-selection')
  const headerCheckbox = () => bar.get('input[type="checkbox"]')
  expect(bar.text()).toContain('已选 0 项')
  expect(bar.text()).toContain('全选本页')
  expect(bar.text()).toContain('全选当前筛选')
  expect(bar.text()).toContain('审核所选草稿')
  expect(bar.text()).not.toContain('店铺：')
  expect(bar.text()).not.toContain('筛选：')
  expect((headerCheckbox().element as HTMLInputElement).checked).toBe(false)
  await cardCheckboxes()[0]!.setValue(true)
  await flushPromises()
  expect(bar.text()).toContain('已选 1 项')
  expect((headerCheckbox().element as HTMLInputElement).checked).toBe(false)
  expect((headerCheckbox().element as HTMLInputElement).indeterminate).toBe(true)
  await cardCheckboxes()[1]!.setValue(true)
  await flushPromises()
  expect((headerCheckbox().element as HTMLInputElement).checked).toBe(true)
  await cardCheckboxes()[0]!.setValue(false)
  await flushPromises()
  expect(bar.text()).toContain('已选 1 项')
  expect((headerCheckbox().element as HTMLInputElement).checked).toBe(false)
  await cardCheckboxes()[1]!.setValue(false)
  await flushPromises()
  expect(wrapper.find('.knowledge-selection').exists()).toBe(true)
  expect(bar.text()).toContain('已选 0 项')
  expect(cardCheckboxes()).toHaveLength(2)
  wrapper.unmount()
})

it('bulk unlinks the selected products only after explicit confirmation', async () => {
  const { wrapper } = await setup(false, false, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'products'
        ? {
            items: [productCard('p1', '商品一'), productCard('p2', '商品二')],
            total: 2,
            revision: 1,
          }
        : original(input),
    )
  })
  const bar = wrapper.get('.knowledge-selection')
  expect(wrapper.findAll('.knowledge-selection button').some((b) => b.text() === '解除关联')).toBe(
    false,
  )
  const cardCheckboxes = wrapper.findAll('.knowledge-card > input[type="checkbox"]')
  await cardCheckboxes[0]!.setValue(true)
  await cardCheckboxes[1]!.setValue(true)
  await flushPromises()
  await bar
    .findAll('button')
    .find((b) => b.text() === '解除关联')!
    .trigger('click')
  await flushPromises()
  expect(fake.command).not.toHaveBeenCalled()
  await wrapper
    .findAll('.knowledge-modal .danger')
    .find((b) => b.text() === '确认解除所选关联')!
    .trigger('click')
  await flushPromises()
  expect(fake.command).toHaveBeenCalledWith({
    type: 'unlink',
    bindingId: 'p1',
    expectedRevision: 1,
  })
  expect(fake.command).toHaveBeenCalledWith({
    type: 'unlink',
    bindingId: 'p2',
    expectedRevision: 1,
  })
  expect(wrapper.get('.knowledge-selection').text()).toContain('已选 0 项')
  wrapper.unmount()
})

it('product card approve publishes every draft of that product and refreshes counts', async () => {
  const { wrapper, manager: state } = await setup(true),
    manager = state!
  const canonical = { id: 'shared-a', title: 'a店商品', code: '', revision: 1, updatedAt: 1 },
    binding = {
      id: 'binding-a',
      canonicalId: 'shared-a',
      storeId: 'a',
      productId: 'product-a',
      skuId: '',
      title: 'a店商品',
      revision: 1,
      active: true,
      updatedAt: 1,
    },
    card = {
      canonical,
      binding,
      sources: 0,
      approved: 0,
      drafts: 3,
      sourceSummary: { count: 0, kinds: [], thumbnailAssetId: null },
    }
  const drafts = [1, 3, 5].map(pendingEntry),
    approvedEntry = { ...pendingEntry(7), status: 'approved' as const }
  const original = fake.query.getMockImplementation()!
  fake.query.mockImplementation(async (input) =>
    input.type === 'detail'
      ? { canonical, bindings: [binding], entries: [...drafts, approvedEntry], sources: [] }
      : original(input),
  )
  fake.publish.mockImplementation(async (version: KnowledgeVersion) => {
    if (version.id === 'entry-5') throw Error('source来源已变化，请重新学习审核')
    return { affectedBindings: [] }
  })
  const summaries = fake.query.mock.calls.filter(([input]) => input.type === 'summary').length
  await manager.approveProduct(card)
  expect(fake.publish.mock.calls.map(([version]) => version.id)).toEqual([
    'entry-1',
    'entry-3',
    'entry-5',
  ])
  expect(manager.notice.value).toContain('已通过 2 条，失败 1 条')
  expect(manager.batchResults.value.find((r) => r.entryId === 'entry-5')?.status).toBe('failed')
  expect(manager.approvingId.value).toBe('')
  expect(fake.query.mock.calls.filter(([input]) => input.type === 'summary').length).toBe(
    summaries + 1,
  )
  wrapper.unmount()
})

it('product card approve asks for confirmation above 20 drafts and reports nothing to approve', async () => {
  const { wrapper, manager: state } = await setup(true),
    manager = state!
  const canonical = { id: 'shared-a', title: 'a店商品', code: '', revision: 1, updatedAt: 1 },
    binding = {
      id: 'binding-a',
      canonicalId: 'shared-a',
      storeId: 'a',
      productId: 'product-a',
      skuId: '',
      title: 'a店商品',
      revision: 1,
      active: true,
      updatedAt: 1,
    },
    card = {
      canonical,
      binding,
      sources: 0,
      approved: 0,
      drafts: 21,
      sourceSummary: { count: 0, kinds: [], thumbnailAssetId: null },
    }
  let entries = Array.from({ length: 21 }, (_, index) => pendingEntry(index * 2 + 1))
  const original = fake.query.getMockImplementation()!
  fake.query.mockImplementation(async (input) =>
    input.type === 'detail'
      ? { canonical, bindings: [binding], entries, sources: [] }
      : original(input),
  )
  await manager.approveProduct(card)
  expect(fake.publish).not.toHaveBeenCalled()
  expect(manager.approveConfirm.value?.count).toBe(21)
  await manager.approveProduct(card, true)
  expect(fake.publish).toHaveBeenCalledTimes(21)
  expect(manager.approveConfirm.value).toBeUndefined()
  expect(manager.notice.value).toBe('已通过 21 条，AI 客服现在可以检索这些知识。')
  entries = []
  await manager.approveProduct(card)
  expect(fake.publish).toHaveBeenCalledTimes(21)
  expect(manager.notice.value).toContain('没有待审核的草稿')
  wrapper.unmount()
})

it.each(['paused', 'needs-confirmation', 'cancelled'] as const)(
  'updates the collecting banner after durable collection becomes %s',
  async (status) => {
    const { wrapper, manager: state } = await setup(true)
    const manager = state!
    const original = fake.query.getMockImplementation()!
    const job: KnowledgeJob = {
      id: 'collect-job',
      kind: 'collect',
      storeId: 'a',
      revision: 1,
      status,
      checkpoint: {},
      payload: {},
      progress: { completed: 0, total: null },
      error: '详情权限不足',
      createdAt: 1,
      updatedAt: 1,
    }
    fake.query.mockImplementation(async (input) =>
      input.type === 'jobs' ? { items: [job], total: 1, revision: 1 } : original(input),
    )
    manager.notice.value = '正在采集商品资料，完成后可在商品条目开始学习。'
    await manager.refresh()
    expect(manager.notice.value).not.toContain('正在采集')
    expect(manager.notice.value).toContain('资料已保留')
    if (status !== 'cancelled') expect(manager.notice.value).toContain('任务原因')
    wrapper.unmount()
  },
)
it('shows off-page learning progress and removes the card once the job succeeds', async () => {
  let status: KnowledgeJob['status'] = 'running'
  const { wrapper } = await setup(false, true, () => {
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) =>
      input.type === 'jobs'
        ? {
            items: [
              {
                id: 'batch',
                kind: 'learn',
                storeId: 'a',
                status,
                payload: { bindingIds: ['off-page'] },
                checkpoint: {},
                progress: { completed: 3, total: 8 },
                revision: 1,
                createdAt: 1,
                updatedAt: 1,
                error: '',
              },
            ],
            total: 1,
            revision: 1,
          }
        : original(input),
    )
  })
  const progress = '[aria-label="商品学习进度"]'
  expect(wrapper.get(progress + ' progress').attributes('value')).toBe('3')
  status = 'succeeded'
  await wrapper.get('.knowledge-pagination button:last-child').trigger('click')
  await flushPromises()
  expect(wrapper.find(progress).exists()).toBe(false)
  wrapper.unmount()
})

it('keeps model settings out of the knowledge library across modes', async () => {
  const { wrapper } = await setup()
  const runtime = useRuntimeStore()
  runtime.snapshot.capabilities.modelMode = 'managed'
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '设置')!
    .trigger('click')
  await flushPromises()
  const settings = wrapper.get('.knowledge-settings')
  expect(settings.text()).toContain('动态资料有效期')
  expect(settings.text()).not.toContain('学习并发')
  expect(settings.text()).not.toContain('本机模型上下文容量')
  expect(settings.find('input[type="time"]').exists()).toBe(false)
  runtime.snapshot.capabilities.modelMode = 'local'
  await flushPromises()
  expect(settings.text()).not.toContain('商品学习默认策略')
  expect(settings.text()).not.toContain('学习并发')
  expect(settings.text()).not.toContain('本机模型上下文容量')
  wrapper.unmount()
})
