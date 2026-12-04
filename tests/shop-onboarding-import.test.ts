import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ElementPlus from 'element-plus'
import ShopOnboardingGuide from '../src/modules/shops/components/ShopOnboardingGuide.vue'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import { useRuntimeStore } from '../src/shared/state/runtime'
import type { LocalStore } from '../src/shared/contracts/backend'

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  document.body.innerHTML = ''
})

async function fixture(platform = 'pdd-web', simulation?: { platform: string; fixture: string }) {
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.available = true
  runtime.onboardingSupported = true
  runtime.snapshot.workspaceId = '00000000-0000-4000-8000-000000000001'
  runtime.snapshot.stores = [
    {
      id: 'shop-a',
      storeName: '测试店',
      platform,
      group: '',
      aiEnabled: false,
      sendMode: 'review',
      ...(simulation ? { developerSimulation: simulation } : {}),
      runtime: { open: true, online: true },
    } satisfies LocalStore,
  ]
  const setup = useShopSetupStore()
  setup.open('shop-a')
  setup.onboardingPhase = 'import'
  const loadCatalog = vi.spyOn(setup.onboarding, 'loadCatalog').mockResolvedValue()
  const chooseFiles = vi.spyOn(setup.onboarding, 'chooseFiles').mockResolvedValue()
  const loadSimulation = vi.spyOn(setup.onboarding, 'loadSimulation').mockResolvedValue()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  await router.push('/')
  const wrapper = mount(ShopOnboardingGuide, { global: { plugins: [ElementPlus, router] } })
  wrappers.push(wrapper)
  return { setup, wrapper, loadCatalog, chooseFiles, loadSimulation }
}

it('拼多多导入首页只显示读取按钮和进度环', async () => {
  const { wrapper, setup } = await fixture()
  expect(wrapper.get('[data-onboarding-start]').text()).toBe('读取在售商品')
  expect(wrapper.text()).toContain('点击下方按钮')
  expect(wrapper.text()).not.toContain('%')
  expect(wrapper.find('.catalog-echoes').exists()).toBe(false)
  setup.onboarding.busy = true
  setup.onboarding.readProgress = { count: 2, total: null }
  await flushPromises()
  expect(wrapper.get('[role="progressbar"]').text()).toContain('2 件')
  expect(wrapper.get('.catalog-echo').text()).toBe('测试店')
  setup.onboarding.readProgress = { count: 2, total: 5 }
  await flushPromises()
  expect(wrapper.get('[role="progressbar"]').text()).toBe('40%')
  setup.onboarding.busy = false
  await flushPromises()
  expect(wrapper.find('.catalog-echoes').exists()).toBe(false)
  expect(wrapper.find('[data-onboarding-skip]').exists()).toBe(false)
})

it('京麦新店在认店成功后才进入与拼多多相同的商品选择流程', async () => {
  const { setup, wrapper, loadCatalog, chooseFiles } = await fixture('jd')
  const runtime = useRuntimeStore()
  runtime.selectedStoreId = 'shop-a'
  runtime.snapshot.stores[0]!.runtime = { open: true, online: false, authenticated: null }
  const open = vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  const request = vi.fn().mockResolvedValueOnce({ catalog: false, reason: '无法核对店铺编号' })
    .mockResolvedValueOnce({ catalog: true, collect: true })
  vi.stubGlobal('yunduoDesktop', { knowledge: { request } })
  try {
    setup.queueAfterLogin('shop-a')
    await setup.confirmLogin()
    expect(setup.onboardingPhase).toBe('login')
    expect(setup.error).toContain('无法核对店铺编号')
    await setup.confirmLogin()
    await flushPromises()
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ input: { action: 'capabilities', storeId: 'shop-a' } }))
    expect(open).not.toHaveBeenCalled()
    expect(runtime.snapshot.stores[0]!.runtime.online).toBe(false)
    expect(setup.onboardingPhase).toBe('import')
    expect(wrapper.get('[data-onboarding-start]').text()).toBe('读取在售商品')
    await wrapper.get('[data-onboarding-start]').trigger('click')
    expect(loadCatalog).toHaveBeenCalledOnce()
    expect(chooseFiles).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})

it('拼多多和闲鱼都从店铺后台读取目录', async () => {
  const pdd = await fixture('pdd-web')
  await pdd.wrapper.get('[data-onboarding-start]').trigger('click')
  await flushPromises()
  expect(pdd.loadCatalog).toHaveBeenCalledTimes(1)
  expect(pdd.chooseFiles).not.toHaveBeenCalled()
  expect(pdd.loadSimulation).not.toHaveBeenCalled()

  const xianyu = await fixture('xianyu')
  await xianyu.wrapper.get('[data-onboarding-start]').trigger('click')
  await flushPromises()
  expect(xianyu.chooseFiles).not.toHaveBeenCalled()
  expect(xianyu.loadCatalog).toHaveBeenCalledTimes(1)
  expect(xianyu.loadSimulation).not.toHaveBeenCalled()
})

it.each(['pdd-web', 'xianyu', 'doudian-web', 'kuaishou'] as const)(
  '已登记模拟店（%s）开始读取固定样例，不打开文件选择或真实平台目录',
  async (simulationPlatform) => {
    const { wrapper, loadCatalog, chooseFiles, loadSimulation } = await fixture('sim-local', {
      platform: simulationPlatform,
      fixture: 'normal',
    })
    expect(wrapper.text()).toContain('模拟验收店将读取本店固定的本机样例')
    await wrapper.get('[data-onboarding-start]').trigger('click')
    await flushPromises()
    expect(loadSimulation).toHaveBeenCalledTimes(1)
    expect(chooseFiles).not.toHaveBeenCalled()
    expect(loadCatalog).not.toHaveBeenCalled()
  },
)

it('未登记的 sim-local 也不打开文件选择，由主进程模拟分支明确拒绝', async () => {
  const { wrapper, chooseFiles, loadSimulation } = await fixture('sim-local')
  await wrapper.get('[data-onboarding-start]').trigger('click')
  await flushPromises()
  expect(loadSimulation).toHaveBeenCalledTimes(1)
  expect(chooseFiles).not.toHaveBeenCalled()
})

it.each(['pdd-web', 'xianyu', 'jd'])('%s 支持采集时读取后可选择与确认导入', async (platform) => {
  const { setup, wrapper } = await fixture(platform)
  setup.onboarding.canCollect = true
  setup.onboarding.catalog = {
    identityVersion: 'v1',
    scopeToken: 'scope',
    items: [{ productId: 'p1', title: '样例商品' }],
    nextCursor: null,
    total: 1,
    complete: true,
    range: '在售商品',
  }
  setup.onboarding.selected = ['p1']
  const startImport = vi.spyOn(setup.onboarding, 'startImport').mockResolvedValue()
  await flushPromises()
  expect(wrapper.find('[data-onboarding-start]').exists()).toBe(false)
  expect(wrapper.text()).toContain('已选 1 件')
  expect(wrapper.text()).toContain('样例商品')
  await wrapper
    .findAll('.import-selection button')
    .find((button) => button.text().includes('确认导入'))!
    .trigger('click')
  expect(startImport).toHaveBeenCalledWith('collect')
})

it('闲鱼目录中的所有已读商品均可浏览和搜索', async () => {
  const { setup, wrapper } = await fixture('xianyu')
  setup.onboarding.catalog = {
    identityVersion: 'v1',
    scopeToken: 's',
    total: 31,
    complete: true,
    range: '在售商品',
    nextCursor: null,
    items: Array.from({ length: 31 }, (_, i) => ({
      productId: String(i + 1),
      title: `闲置品-${i + 1}号`,
    })),
  }
  await flushPromises()
  expect(wrapper.text()).toContain('已读取 31 件')
  expect(wrapper.text()).toContain('闲置品-1号')
  expect(wrapper.text()).not.toContain('确认导入商品')
  await wrapper
    .findAll('button')
    .find((b) => b.text() === '下一页')!
    .trigger('click')
  expect(wrapper.text()).toContain('闲置品-31号')
  await wrapper.get('[aria-label="搜索已读取商品"]').setValue('闲置品-1号')
  expect(wrapper.text()).toContain('闲置品-1号')
  expect(wrapper.text()).not.toContain('闲置品-31号')
})
it('模拟样例读取后仍在原预览页确认导入资料', async () => {
  const { setup, wrapper } = await fixture('sim-local', {
    platform: 'pdd-web',
    fixture: 'normal',
  })
  setup.onboarding.preview = {
    previewId: 'sim-preview',
    files: 1,
    parts: 3,
    duplicates: 0,
    encodings: ['源码GM-普通商品.json：utf-8'],
    warnings: [],
    rows: [],
  }
  const startImport = vi.spyOn(setup.onboarding, 'startImport').mockResolvedValue()
  await flushPromises()
  expect(wrapper.find('[data-onboarding-start]').exists()).toBe(false)
  expect(wrapper.text()).toContain('预览：1 个文件')
  expect(wrapper.text()).not.toContain('此平台暂不支持自动导入')
  await wrapper
    .findAll('.import-selection button')
    .find((button) => button.text().includes('确认导入'))!
    .trigger('click')
  expect(startImport).toHaveBeenCalledWith('import')
})

it('跳过复用现有设置流程，不发起模型学习或导入任务', async () => {
  const { setup, wrapper, chooseFiles } = await fixture('xianyu')
  const learning = vi.spyOn(setup.onboarding, 'startLearning')
  await wrapper.get('[data-onboarding-skip]').trigger('click')
  await flushPromises()
  expect(setup.onboardingPhase).toBe('settings')
  expect(chooseFiles).not.toHaveBeenCalled()
  expect(learning).not.toHaveBeenCalled()
  expect(setup.onboarding.jobId).toBe('')
})

it.each(['pdd-web', 'xianyu', 'doudian-web', 'kuaishou'] as const)(
  '已登记模拟店（%s）跳过时既不读取样例也不创建导入任务',
  async (simulationPlatform) => {
    const { setup, wrapper, chooseFiles, loadCatalog, loadSimulation } = await fixture(
      'sim-local',
      {
        platform: simulationPlatform,
        fixture: 'normal',
      },
    )
    const learning = vi.spyOn(setup.onboarding, 'startLearning')
    await wrapper.get('[data-onboarding-skip]').trigger('click')
    await flushPromises()
    expect(setup.onboardingPhase).toBe('settings')
    expect(loadSimulation).not.toHaveBeenCalled()
    expect(loadCatalog).not.toHaveBeenCalled()
    expect(chooseFiles).not.toHaveBeenCalled()
    expect(learning).not.toHaveBeenCalled()
    expect(setup.onboarding.jobId).toBe('')
  },
)

it('displays the current product and actual per-product collection results', async () => {
  const { setup, wrapper } = await fixture()
  vi.spyOn(setup.onboarding, 'refreshJob').mockResolvedValue()
  setup.onboarding.jobId = 'collect-a'
  setup.onboarding.job = {
    id: 'collect-a',
    storeId: 'shop-a',
    kind: 'collect',
    status: 'running',
    progress: { completed: 1, total: 2 },
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    error: '',
    payload: {},
    checkpoint: {
      readingProduct: { id: '2002', title: '铜锁芯' },
      diagnostics: [{ at: 2, step: '读取商品图片', message: '', path: '', status: 'started' }],
      results: [
        {
          productId: '2001',
          title: '钥匙胚',
          detail: 'partial',
          skuCount: null,
          skuPrices: 2,
          skuStocks: 0,
          acquiredImages: 1,
          expectedImages: 2,
          limitations: ['一张图片未取得'],
        },
      ],
    },
  }
  await flushPromises()
  const progress = wrapper.get('.import-progress')
  for (const text of [
    '铜锁芯',
    '2002',
    '读取商品图片',
    '钥匙胚',
    'SKU 数量未确认',
    '已读价格 2 项',
    '图片 1 / 2 张',
    '一张图片未取得',
  ]) {
    expect(progress.text()).toContain(text)
  }
  setup.onboarding.job.status = 'cancelled'
  await flushPromises()
  expect(progress.text()).not.toContain('正在读取')
})

it('旧京麦报告只用本任务对应商品的成功核对日志补显 SKU 数量', async () => {
  const { setup, wrapper } = await fixture('jd')
  vi.spyOn(setup.onboarding, 'refreshJob').mockResolvedValue()
  setup.onboarding.jobId = 'collect-jd'
  setup.onboarding.job = {
    id: 'collect-jd', storeId: 'shop-a', kind: 'collect', status: 'succeeded',
    progress: { completed: 3, total: 3 }, revision: 1, createdAt: 1, updatedAt: 1,
    error: '', payload: {},
    checkpoint: {
      diagnostics: [
        { at: 2, step: '核对京麦详情', status: 'succeeded', path: '', message: '商品 1001：已核对 11 个 SKU，取得 1 个图片地址' },
        { at: 3, step: '核对京麦详情', status: 'succeeded', path: '', message: '商品 1002：已核对 3 个 SKU，取得 1 个图片地址' },
      ],
      results: ['1001', '1002', '1003'].map(productId => ({
        productId, title: `商品 ${productId}`, detail: 'complete', skuCount: null,
        skuPrices: productId === '1001' ? 11 : 2, skuStocks: 0,
        acquiredImages: 1, expectedImages: 1, limitations: [],
      })),
    },
  }
  await flushPromises()
  const articles = wrapper.findAll('.collection-results article').map(row => row.text())
  expect(articles.find(text => text.includes('1001'))).toContain('SKU 11')
  expect(articles.find(text => text.includes('1002'))).toContain('SKU 数量未确认')
  expect(articles.find(text => text.includes('1003'))).toContain('SKU 数量未确认')
})
