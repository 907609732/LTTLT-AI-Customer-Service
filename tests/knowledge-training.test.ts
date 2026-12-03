import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import ElementPlus from 'element-plus'
import { emptySnapshot } from '../src/shared/contracts/backend'
import type { KnowledgeProductCard } from '../src/shared/contracts/knowledge'
import { useRuntimeStore } from '../src/shared/state/runtime'
import KnowledgeStoreSelect from '../src/modules/knowledge/components/KnowledgeStoreSelect.vue'
import KnowledgeManagerView from '../src/modules/knowledge/components/KnowledgeManagerView.vue'
import * as imageInput from '../src/shared/platform/image-input'
import ShopTrainingPanel from '../src/modules/knowledge/components/ShopTrainingPanel.vue'

const fake = vi.hoisted(() => ({
  asset: vi.fn(),
  productProfile: vi.fn(),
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
  sourceHistory: vi.fn(),
  entryHistory: vi.fn(),
  backup: vi.fn(),
  export: vi.fn(),
  restorePreview: vi.fn(),
  clearPreview: vi.fn(),
}))
vi.mock('../src/modules/knowledge/manager-service', () => ({
  createKnowledgeClient: () => fake,
  openKnowledgeManager: vi.fn(),
}))
const backend = vi.hoisted(() => ({
  snapshot: vi.fn(),
  execute: vi.fn(),
  subscribe: vi.fn(),
  presentStore: vi.fn(),
}))
vi.mock('../src/shared/platform/backend', () => ({ getBackendBridge: () => backend }))

function productCard(storeId: string, productId: string, title = `商品${productId}`) {
  return {
    canonical: {
      id: `canonical-${storeId}-${productId}`,
      title,
      code: '',
      revision: 1,
      updatedAt: 1,
    },
    binding: {
      id: `binding-${storeId}-${productId}`,
      canonicalId: `canonical-${storeId}-${productId}`,
      storeId,
      productId,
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
  } satisfies KnowledgeProductCard
}

function page<T>(items: T[], total = items.length) {
  return { items, total, revision: 1 }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const catalogs: Record<string, KnowledgeProductCard[]> = {}
function listProducts(input: {
  page?: { storeId?: string; offset?: number; limit?: number; search?: string }
}) {
  const pageInput = input.page || {}
  const all = (catalogs[pageInput.storeId || ''] || []).filter((row) => {
    const search = (pageInput.search || '').trim().toLowerCase()
    return (
      !search ||
      (row.binding.title || row.canonical.title).toLowerCase().includes(search) ||
      row.binding.productId.toLowerCase().includes(search)
    )
  })
  const offset = pageInput.offset || 0
  const limit = pageInput.limit || 20
  return Promise.resolve(page(all.slice(offset, offset + limit), all.length))
}

let pinia: Pinia
beforeEach(async () => {
  pinia = createPinia()
  setActivePinia(pinia)
  const snapshot = emptySnapshot()
  snapshot.workspaceId = 'w'
  snapshot.stores = ['a', 'b'].map((id) => ({
    id,
    storeName: `店铺${id.toUpperCase()}`,
    platform: 'pdd-web',
    group: '',
    aiEnabled: false,
    runtime: { open: false, online: false },
  }))
  backend.snapshot.mockImplementation(async () => structuredClone(snapshot))
  backend.execute.mockResolvedValue({ status: 'ok', message: '', data: { reply: '测试回复' } })
  backend.subscribe.mockReturnValue(() => {})
  backend.presentStore.mockResolvedValue(undefined)
  await useRuntimeStore().refresh()
  catalogs.a = Array.from({ length: 125 }, (_, index) =>
    productCard('a', `P${index + 1}`, `训练商品${index + 1}`),
  )
  catalogs.b = [productCard('b', 'B1', 'B店商品')]
  fake.query.mockReset()
  fake.query.mockImplementation(
    async (input: { type: string; canonicalId?: string; page?: Record<string, unknown> }) => {
      if (input.type === 'summary')
        return {
          revision: 1,
          products: 125,
          entries: 0,
          generalEntries: 0,
          pending: 0,
          jobs: 0,
          misses: 0,
          readOnly: false,
          migration: { status: 'complete', error: '' },
        }
      if (input.type === 'jobs') return page([])
      if (input.type === 'settings') return { dynamicTtlMinutes: 60, dailyCheckTime: '09:00' }
      if (input.type === 'products') return listProducts(input)
      if (input.type === 'detail') {
        const card = Object.values(catalogs)
          .flat()
          .find((row) => row.canonical.id === input.canonicalId)
        return {
          canonical: card?.canonical,
          bindings: card ? [card.binding] : [],
          entries: [],
          sources: [],
        }
      }
      return page([])
    },
  )
  fake.pipeline.mockResolvedValue({
    catalog: true,
    collect: false,
    import: false,
    learn: false,
    dailyCheck: false,
    reason: '',
  })
  fake.general.mockResolvedValue(page([]))
  fake.context.mockResolvedValue({ workspaceId: 'w', storeId: 'a', revision: 1 })
  fake.onContext.mockReturnValue(() => {})
  fake.onCloseRequest.mockReturnValue(() => {})
  fake.hide.mockResolvedValue(undefined)
  fake.asset.mockResolvedValue('')
})

afterEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

async function mountManager() {
  const wrapper = mount(KnowledgeManagerView, {
    global: { plugins: [ElementPlus, pinia] },
  })
  await flushPromises()
  return wrapper
}

function trainingTab(wrapper: ReturnType<typeof mount>) {
  return wrapper
    .findAll('.knowledge-tabs button')
    .find((button) => button.text().includes('AI训练场'))!
}

describe('knowledge AI training tab', () => {
  it('picks a store product from a searchable dialog with its knowledge thumbnail', async () => {
    const image = 'data:image/png;base64,fixture'
    const card = catalogs.a[124]!
    catalogs.a[124] = {
      ...card,
      displayTitle: '知识库商品名称',
      imageAssetIds: ['fixture-image'],
      canonical: { ...card.canonical, code: 'FIXTURE-CODE' },
    }
    fake.asset.mockResolvedValue(image)
    const wrapper = await mountManager()
    try {
      await trainingTab(wrapper).trigger('click')
      await flushPromises()
      await wrapper.get('[data-testid="training-product-picker"]').trigger('click')
      const search = wrapper.get('[aria-label="搜索训练商品"]')
      await search.setValue('找不到的商品')
      expect(wrapper.text()).toContain('没有匹配的商品')
      await search.setValue('fixture-code')
      await flushPromises()
      const rows = wrapper.findAll('[data-testid="training-product-option"]')
      expect(rows).toHaveLength(1)
      expect(rows[0]!.text()).toContain('知识库商品名称')
      expect(rows[0]!.text()).toContain('P125')
      expect(rows[0]!.get('img').attributes('src')).toBe(image)
      await rows[0]!.trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="training-product-current"]').text()).toContain('P125')
      expect(wrapper.get('[data-testid="training-product-current"] img').attributes('src')).toBe(
        image,
      )
      expect(backend.execute).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('preserves typed questions during an ordinary backend snapshot refresh', async () => {
    const wrapper = await mountManager()
    await trainingTab(wrapper).trigger('click')
    await flushPromises()
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('保留输入')
    await useRuntimeStore().refresh()
    await flushPromises()
    expect((wrapper.get('[aria-label="模拟买家问题"]').element as HTMLTextAreaElement).value).toBe(
      '保留输入',
    )
    await wrapper
      .findAll('.knowledge-tabs button')
      .find((b) => b.text().startsWith('待审核'))!
      .trigger('click')
    await flushPromises()
    expect(wrapper.find('.knowledge-pagination').exists()).toBe(true)
    wrapper.unmount()
  })

  it('invalidates a pending reply on hide and starts fresh on same-product reopen', async () => {
    const old = deferred<{ status: string; message: string; data: { reply: string } }>()
    backend.execute.mockImplementationOnce(() => old.promise)
    const wrapper = await mountManager()
    await wrapper
      .findAll('.knowledge-card-actions button')
      .find((b) => b.text() === 'AI训练场')!
      .trigger('click')
    await flushPromises()
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('隐藏前问题')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[aria-label="关闭知识库"]').exists()).toBe(false)
    fake.onCloseRequest.mock.calls.at(-1)![0]()
    await flushPromises()
    old.resolve({ status: 'ok', message: '', data: { reply: '隐藏后的旧回复' } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('隐藏后的旧回复')
    const listener = fake.onContext.mock.calls[0]![0]
    listener({ workspaceId: 'w', storeId: 'a', tab: 'training', productId: 'P1', revision: 2 })
    await flushPromises()
    expect(wrapper.text()).not.toContain('隐藏前问题')
    expect(wrapper.text()).not.toContain('隐藏后的旧回复')
    wrapper.unmount()
  })
  it('places the training tab next to products, loads every product page and filters by name or code', async () => {
    const wrapper = await mountManager()
    const tabs = wrapper.findAll('.knowledge-tabs button')
    expect(tabs[0]!.text()).toContain('商品')
    expect(tabs[1]!.text()).toContain('AI训练场')
    await trainingTab(wrapper).trigger('click')
    await flushPromises()
    await flushPromises()
    const requests = fake.query.mock.calls
      .map(([input]) => input)
      .filter((input) => input.type === 'products' && input.page.limit === 100)
    expect(requests.map((input) => input.page.offset)).toEqual([0, 100])
    await wrapper.get('[data-testid="training-product-picker"]').trigger('click')
    await wrapper.get('[aria-label="搜索训练商品"]').setValue('训练商品125')
    const rows = wrapper.findAll('[data-testid="training-product-option"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.text()).toContain('P125')
    expect(backend.execute).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it.each(['商品卡', '编辑弹窗'] as const)(
    '从%s进入训练场，预选本店商品且只在发送时调用模型',
    async (entry) => {
      const runtime = useRuntimeStore()
      runtime.selectedStoreId = 'b'
      const card = catalogs.a[0]!
      fake.productProfile.mockResolvedValue({
        canonical: card.canonical,
        binding: card.binding,
        title: card.binding.title,
        productId: card.binding.productId,
        storeId: card.binding.storeId,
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
      const wrapper = await mountManager()
      if (entry === '编辑弹窗') {
        await wrapper.get('[data-testid="product-edit"]').trigger('click')
        await flushPromises()
        const profile = wrapper.get('.knowledge-product-profile')
        const trainingButton = profile
          .findAll('button')
          .find((button) => button.text() === 'AI训练场')!
        const title = profile.get('[aria-label="商品标题"]')
        await title.setValue('未保存的标题')
        await trainingButton.trigger('click')
        await flushPromises()
        expect(profile.text()).toContain('请先保存或取消商品资料修改')
        expect(trainingTab(wrapper).classes()).not.toContain('active')
        await title.setValue(card.binding.title)
        await trainingButton.trigger('click')
      } else {
        await wrapper
          .findAll('.knowledge-card-actions button')
          .find((button) => button.text() === 'AI训练场')!
          .trigger('click')
      }
      await flushPromises()
      await flushPromises()
      expect(wrapper.find('.knowledge-product-profile').exists()).toBe(false)
      expect(trainingTab(wrapper).classes()).toContain('active')
      expect(
        wrapper.get('[data-testid="training-product-current"]').attributes('data-product-id'),
      ).toBe('P1')
      expect(backend.execute).not.toHaveBeenCalled()
      await wrapper.get('[aria-label="模拟买家问题"]').setValue('这个商品怎么安装？')
      await wrapper.get('form.runtime-form').trigger('submit')
      await flushPromises()
      expect(backend.execute).toHaveBeenCalledTimes(1)
      expect(backend.execute.mock.calls[0]![0]).toMatchObject({
        action: 'start-training',
        storeId: 'a',
        values: { question: '这个商品怎么安装？', productId: 'P1' },
      })
      expect(wrapper.text()).toContain('测试回复')
      wrapper.unmount()
    },
  )

  it('drops a delayed A reply when the knowledge shop changes to B and then sends with B identity', async () => {
    const oldReply = deferred<{ status: string; message: string; data: { reply: string } }>()
    backend.execute.mockImplementationOnce(() => oldReply.promise)
    const wrapper = await mountManager()
    const firstTrainingButton = wrapper
      .findAll('.knowledge-card-actions button')
      .find((button) => button.text() === 'AI训练场')!
    await firstTrainingButton.trigger('click')
    await flushPromises()
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('A店问题')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(backend.execute).toHaveBeenCalledTimes(1)
    wrapper.getComponent(KnowledgeStoreSelect).vm.$emit('change', 'b')
    await flushPromises()
    await flushPromises()
    expect(
      wrapper.get('[data-testid="training-product-current"]').attributes('data-product-id'),
    ).toBe('')
    oldReply.resolve({ status: 'ok', message: '', data: { reply: '迟到A回复' } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('迟到A回复')
    backend.execute.mockResolvedValueOnce({
      status: 'ok',
      message: '',
      data: { reply: 'B店回复' },
    })
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('B店问题')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(backend.execute.mock.calls.at(-1)![0]).toMatchObject({
      action: 'start-training',
      storeId: 'b',
      values: { question: 'B店问题' },
    })
    expect(wrapper.text()).toContain('B店回复')
    expect(wrapper.text()).not.toContain('A店问题')
    wrapper.unmount()
  })

  it('applies an owner-opened training tab and product preset without generating', async () => {
    let contextListener:
      | ((context: {
          workspaceId: string
          storeId: string
          tab: 'training'
          productId: string
          revision: number
        }) => void)
      | undefined
    fake.onContext.mockImplementation((listener) => {
      contextListener = listener
      return () => {}
    })
    const wrapper = await mountManager()
    contextListener!({
      workspaceId: 'w',
      storeId: 'a',
      tab: 'training',
      productId: 'P120',
      revision: 2,
    })
    await flushPromises()
    await flushPromises()
    expect(trainingTab(wrapper).classes()).toContain('active')
    expect(
      wrapper.get('[data-testid="training-product-current"]').attributes('data-product-id'),
    ).toBe('P120')
    expect(backend.execute).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('keeps the newest product list when an older store load resolves late', async () => {
    const delayedA = deferred<ReturnType<typeof page<KnowledgeProductCard>>>()
    const original = fake.query.getMockImplementation()!
    fake.query.mockImplementation(async (input) => {
      if (input.type === 'products' && input.page.limit === 100 && input.page.storeId === 'a')
        return delayedA.promise
      return original(input)
    })
    const wrapper = await mountManager()
    await trainingTab(wrapper).trigger('click')
    await flushPromises()
    wrapper.getComponent(KnowledgeStoreSelect).vm.$emit('change', 'b')
    await flushPromises()
    await flushPromises()
    await wrapper.get('[data-testid="training-product-picker"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="training-product-option"]').text()).toContain('B店商品')
    delayedA.resolve(page(catalogs.a!))
    await flushPromises()
    const rows = wrapper.findAll('[data-testid="training-product-option"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.text()).toContain('B1')
    wrapper.unmount()
  })
})

describe('shop training panel isolation', () => {
  const options = { global: { plugins: [ElementPlus] } }

  it('drops stale image conversions and sends pasted or dropped files with the selected product', async () => {
    const png = { id: 'first', name: '截图', bytes: 40, url: 'data:image/png;base64,fixture' }
    const delayed = deferred<typeof png>()
    const convert = vi
      .spyOn(imageInput, 'toComposerImage')
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValue(png)
    const wrapper = mount(ShopTrainingPanel, {
      ...options,
      props: {
        storeId: 'a',
        products: [productCard('a', 'P1'), productCard('a', 'P2')],
        productId: 'P1',
      },
    })
    try {
      const file = new File(['fixture'], '截图.png', { type: 'image/png' })
      const paste = () => wrapper.get('form').trigger('paste', { clipboardData: { files: [file] } })
      await paste()
      await wrapper.setProps({ productId: 'P2' })
      delayed.resolve(png)
      await flushPromises()
      expect(wrapper.find('.training-images__list img').exists()).toBe(false)
      await paste()
      await flushPromises()
      expect(wrapper.get('.training-images__list img').attributes('src')).toBe(png.url)
      await wrapper.get('[aria-label="移除第 1 张测试图片"]').trigger('click')
      await wrapper.get('.training-images').trigger('drop', { dataTransfer: { files: [file] } })
      await flushPromises()
      await wrapper.get('[aria-label="模拟买家问题"]').setValue('看图')
      await wrapper.get('[aria-label="测试图片地址"]').setValue('https://img.example/second.png')
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(backend.execute.mock.calls.at(-1)![0]).toMatchObject({
        storeId: 'a',
        values: { productId: 'P2', images: [png.url, 'https://img.example/second.png'] },
      })
    } finally {
      wrapper.unmount()
      convert.mockRestore()
    }
  })

  it('rejects missing or unvalidated product presets without falling back to generic training', async () => {
    const wrapper = mount(ShopTrainingPanel, {
      ...options,
      props: { storeId: 'a', products: [], productId: 'MISSING' },
    })
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('商品问题')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(backend.execute).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('商品不可用')
    await wrapper.get('[data-testid="training-product-picker"]').trigger('click')
    await wrapper.get('[data-testid="training-product-general"]').trigger('click')
    expect(wrapper.emitted('update:productId')?.at(-1)).toEqual([''])
    await wrapper.setProps({ products: [productCard('a', 'MISSING')], productLoading: true })
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(backend.execute).not.toHaveBeenCalled()
    await wrapper.setProps({ productId: '', productLoading: false })
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('通用问题')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(backend.execute).toHaveBeenCalledTimes(1)
    expect(backend.execute.mock.calls[0]![0].values).not.toHaveProperty('productId')
    wrapper.unmount()
  })

  it('shows an unreviewed product error without a second generic request', async () => {
    backend.execute.mockRejectedValueOnce(new Error('商品知识尚未审核'))
    const wrapper = mount(ShopTrainingPanel, {
      ...options,
      props: { storeId: 'a', products: [productCard('a', 'P1')], productId: 'P1' },
    })
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('商品问题')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(backend.execute).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('商品知识尚未审核')
    wrapper.unmount()
  })

  it('uses the knowledge shop rather than the shared runtime selection and clears chat when the product changes', async () => {
    const runtime = useRuntimeStore()
    runtime.selectedStoreId = 'b'
    const first = deferred<{ status: string; message: string; data: { reply: string } }>()
    backend.execute.mockImplementationOnce(() => first.promise)
    const wrapper = mount(ShopTrainingPanel, {
      ...options,
      props: {
        storeId: 'a',
        storeName: '店铺A',
        products: [productCard('a', 'P1'), productCard('a', 'P2')],
        productId: 'P1',
      },
    })
    const question = wrapper.get('[aria-label="模拟买家问题"]')
    await question.setValue('旧商品问题')
    for (const options of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        ...options,
      })
      question.element.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(backend.execute).not.toHaveBeenCalled()
    await question.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(backend.execute).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ productId: 'P2' })
    first.resolve({ status: 'ok', message: '', data: { reply: '旧商品迟到回复' } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('旧商品迟到回复')
    expect(wrapper.text()).not.toContain('旧商品问题')
    backend.execute.mockResolvedValueOnce({
      status: 'ok',
      message: '',
      data: { reply: '新商品回复' },
    })
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('新商品问题')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(backend.execute.mock.calls.at(-1)![0]).toMatchObject({
      action: 'start-training',
      storeId: 'a',
      values: { productId: 'P2', question: '新商品问题' },
    })
    expect(wrapper.text()).toContain('新商品回复')
    expect(wrapper.text()).not.toContain('测试店铺')
    wrapper.unmount()
  })

  it('keeps image testing, stale error suppression and history clearing', async () => {
    const old = deferred<{ status: string; message: string; data: { reply: string } }>()
    backend.execute.mockImplementationOnce(() => old.promise)
    const wrapper = mount(ShopTrainingPanel, {
      ...options,
      props: { storeId: 'a', storeName: '店铺A', products: [], productId: '' },
    })
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('看图')
    await wrapper.get('[aria-label="测试图片地址"]').setValue('https://img.example/a.png')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(backend.execute.mock.calls[0]![0].values.images).toEqual(['https://img.example/a.png'])
    await wrapper.setProps({ storeId: 'b' })
    old.reject(new Error('旧店铺错误'))
    await flushPromises()
    expect(wrapper.text()).not.toContain('旧店铺错误')
    backend.execute.mockResolvedValueOnce({
      status: 'ok',
      message: '',
      data: { reply: '可清空回复' },
    })
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('新店铺')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('可清空回复')
    const clear = wrapper.findAll('button').find((button) => button.text() === '清空模拟对话')!
    const attachment = wrapper.get<HTMLTextAreaElement>('[aria-label="测试图片地址"]')
    await attachment.setValue('https://img.example/next.png')
    await clear.trigger('click')
    expect(wrapper.text()).not.toContain('可清空回复')
    expect(attachment.element.value).toBe('')
    expect(wrapper.get('[aria-label="测试图片地址"]').element.tagName).toBe('TEXTAREA')
    wrapper.unmount()
  })

  it('sends cloneable history on later rounds, carries earlier turns and keeps the last 20 messages', async () => {
    let round = 0
    backend.execute.mockImplementation(async (command) => {
      // Electron structured-clones every IPC argument before the main process sees it.
      structuredClone(command)
      round += 1
      return { status: 'ok', message: '', data: { reply: `第${round}轮回复` } }
    })
    const wrapper = mount(ShopTrainingPanel, {
      ...options,
      props: {
        storeId: 'a',
        storeName: '店铺A',
        products: [productCard('a', 'P1')],
        productId: 'P1',
      },
    })
    async function ask(text: string) {
      await wrapper.get('[aria-label="模拟买家问题"]').setValue(text)
      await wrapper.get('form.runtime-form').trigger('submit')
      await flushPromises()
    }
    await wrapper.get('[aria-label="测试图片地址"]').setValue('https://img.example/a.png')
    await ask('第1轮问题')
    expect(backend.execute.mock.calls[0]![0].values).toEqual({
      question: '第1轮问题',
      history: [],
      productId: 'P1',
      images: ['https://img.example/a.png'],
    })
    expect(wrapper.text()).toContain('第1轮回复')
    await ask('第2轮问题')
    expect(backend.execute.mock.calls[1]![0].values).toEqual({
      question: '第2轮问题',
      history: [
        { from: 'buyer', content: '[图片] 第1轮问题' },
        { from: 'seller', content: '第1轮回复' },
      ],
      productId: 'P1',
    })
    expect(wrapper.text()).toContain('第2轮回复')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    await ask('第3轮问题')
    expect(backend.execute.mock.calls[2]![0].values).toEqual({
      question: '第3轮问题',
      history: [
        { from: 'buyer', content: '[图片] 第1轮问题' },
        { from: 'seller', content: '第1轮回复' },
        { from: 'buyer', content: '第2轮问题' },
        { from: 'seller', content: '第2轮回复' },
      ],
      productId: 'P1',
    })
    for (let index = 4; index <= 11; index += 1) await ask(`第${index}轮问题`)
    const last = backend.execute.mock.calls.at(-1)![0].values
    expect(last.history).toHaveLength(20)
    expect(last.history[0]).toEqual({ from: 'buyer', content: '[图片] 第1轮问题' })
    expect(last.history.at(-1)).toEqual({ from: 'seller', content: '第10轮回复' })
    expect(wrapper.text()).not.toContain('第1轮问题')
    expect(wrapper.text()).toContain('第11轮回复')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(backend.execute).toHaveBeenCalledTimes(11)
    wrapper.unmount()
  })

  it('keeps the question and image inputs after a clone-safe failure and retries only on demand', async () => {
    let attempts = 0
    backend.execute.mockImplementation(async (command) => {
      structuredClone(command)
      attempts += 1
      throw new Error('模型暂不可用')
    })
    const wrapper = mount(ShopTrainingPanel, {
      ...options,
      props: { storeId: 'a', storeName: '店铺A', products: [], productId: '' },
    })
    await wrapper.get('[aria-label="模拟买家问题"]').setValue('失败问题')
    await wrapper.get('[aria-label="测试图片地址"]').setValue('https://img.example/fail.png')
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(attempts).toBe(1)
    expect(backend.execute).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('模型暂不可用')
    expect((wrapper.get('[aria-label="模拟买家问题"]').element as HTMLTextAreaElement).value).toBe(
      '失败问题',
    )
    expect((wrapper.get('[aria-label="测试图片地址"]').element as HTMLTextAreaElement).value).toBe(
      'https://img.example/fail.png',
    )
    await wrapper.get('form.runtime-form').trigger('submit')
    await flushPromises()
    expect(attempts).toBe(2)
    expect(backend.execute.mock.calls[1]![0].values).toEqual({
      question: '失败问题',
      history: [],
      images: ['https://img.example/fail.png'],
    })
    wrapper.unmount()
  })
})
