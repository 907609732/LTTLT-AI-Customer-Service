import { enableAutoUnmount } from '@vue/test-utils'
import { afterEach as disposePlatformView } from 'vitest'
import { isolatePlatformCases } from './helpers/platform-isolation'
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ElementPlus from 'element-plus'
import ShopOnboardingGuide from '../src/modules/shops/components/ShopOnboardingGuide.vue'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import { useRuntimeStore } from '../src/shared/state/runtime'
import type { LocalStore } from '../src/shared/contracts/backend'
import * as knowledge from '../src/modules/knowledge'

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  localStorage.clear()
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

it('登录确认采用可高亮的主按钮，点击后沿用店铺登录核验', async () => {
  const { wrapper, setup } = await fixture()
  setup.onboardingPhase = 'login'
  const confirmLogin = vi.spyOn(setup, 'confirmLogin').mockResolvedValue()
  await flushPromises()
  const button = wrapper.get('.login-confirm button')
  expect(button.classes()).toContain('app-action-button')
  expect(button.classes()).toContain('is-highlighted')
  await button.trigger('click')
  expect(confirmLogin).toHaveBeenCalledOnce()
})

it.each([
  [5, 40],
  [10, 20],
])('拼多多导入首页只显示读取按钮和进度环 %s', async (total, percent) => {
  const { wrapper, setup } = await fixture()
  expect(wrapper.get('[data-onboarding-start]').text()).toBe('读取在售商品')
  expect(wrapper.text()).toContain('点击下方按钮')
  expect(wrapper.text()).not.toContain('%')
  expect(wrapper.find('.catalog-echoes').exists()).toBe(false)
  setup.onboarding.busy = true
  setup.onboarding.readProgress = { count: 2, total: null, titles: ['铜锁芯', '钥匙胚'] }
  await flushPromises()
  expect(wrapper.get('[role="progressbar"]').text()).toContain('2 件')
  expect(wrapper.findAll('.catalog-echo').map((node) => node.text())).toEqual(['铜锁芯', '钥匙胚'])
  setup.onboarding.readProgress = { count: 2, total }
  await flushPromises()
  expect(wrapper.get('[role="progressbar"]').text()).toBe(percent + '%')
  setup.onboarding.busy = false
  await flushPromises()
  expect(wrapper.find('.catalog-echoes').exists()).toBe(false)
  expect(wrapper.find('[data-onboarding-skip]').exists()).toBe(false)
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

it.each(['pdd-web', 'xianyu'])('%s 支持采集时读取后可选择与确认导入', async (platform) => {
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

it('未读取商品时没有跳过入口，也不能经步骤条进入后续设置', async () => {
  const { setup, wrapper } = await fixture('xianyu')
  expect(wrapper.find('.new-store-title button').exists()).toBe(false)
  expect(wrapper.findAll('button.wizard-step:enabled')).toHaveLength(0)
  await wrapper.findAll('.wizard-step')[5]!.trigger('click')
  await setup.startOnboardingSettings()
  expect(setup.onboardingPhase).toBe('import')
  expect(wrapper.find('[data-onboarding-continue-reading]').exists()).toBe(false)
})

it('点击顶部回看已到达的步骤，保留草稿并限制前置条件和保存期间的跳转', async () => {
  const { setup, wrapper } = await fixture('jingmai')
  expect(wrapper.get('.new-store-title img').attributes('src')).toContain(
    'workbench-platform-jingmai',
  )
  setup.onboardingPhase = 'settings'
  setup.step = 3
  setup.draft.customPrompt = '本店草稿'
  await flushPromises()
  const step = (index: number) => wrapper.findAll<HTMLButtonElement>('button.wizard-step')[index]!
  expect(step(0).element.disabled).toBe(true)
  expect(step(6).element.disabled).toBe(true)
  expect(step(8).element.disabled).toBe(true)
  await step(1).trigger('click')
  expect(setup.onboardingPhase).toBe('settings')
  expect(step(1).attributes('aria-current')).toBe('step')
  expect(wrapper.find('[data-onboarding-start]').exists()).toBe(false)
  await wrapper.get('[data-onboarding-return-settings]').trigger('click')
  expect(setup.step).toBe(3)
  await step(2).trigger('click')
  expect(setup.step).toBe(0)
  await step(5).trigger('click')
  expect(setup.step).toBe(2)
  expect(setup.onboardingShippingBlocked).toBe(true)
  expect(setup.error).toBe('')
  expect(setup.draft.customPrompt).toBe('本店草稿')
  setup.settingsNavigationBusy = true
  await flushPromises()
  expect(wrapper.findAll('button.wizard-step:enabled')).toHaveLength(0)
})

it('确认空商品目录后可以进入配置，读取范围不完整时继续停留', async () => {
  const { setup, wrapper } = await fixture('pdd-web')
  setup.onboarding.canCollect = true
  setup.onboarding.catalog = {
    identityVersion: 'v1',
    scopeToken: 'empty',
    items: [],
    total: 0,
    nextCursor: null,
    complete: false,
    range: '在售商品',
  }
  await flushPromises()
  expect(wrapper.find('[data-onboarding-continue-reading]').exists()).toBe(false)
  setup.onboarding.catalog.complete = true
  await flushPromises()
  await wrapper.get('[data-onboarding-continue-reading]').trigger('click')
  expect(setup.onboardingPhase).toBe('settings')
  expect(setup.onboardingIndex).toBe(2)
})

function runningLearning() {
  return {
    id: 'learn-a',
    storeId: 'shop-a',
    kind: 'learn' as const,
    status: 'running' as const,
    progress: { completed: 1, total: 3 },
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    error: '',
    payload: {},
    checkpoint: {},
  }
}

it('正在读取或学习时不能直接继续设置', async () => {
  const { setup, wrapper } = await fixture()
  vi.spyOn(setup.onboarding, 'refreshJob').mockResolvedValue()
  setup.onboarding.job = runningLearning()
  setup.onboarding.jobId = 'learn-a'
  await flushPromises()
  await setup.startOnboardingSettings()
  expect(setup.onboardingPhase).toBe('import')
  expect(wrapper.find('[data-onboarding-continue-reading]').exists()).toBe(false)
})

it.each([false, true])('重开客户端仍能查看保存的后台学习结果（旧版检查点：%s）', async (legacy) => {
  const { setup, wrapper } = await fixture()
  const refresh = vi.spyOn(setup.onboarding, 'refreshJob').mockResolvedValue()
  setup.onboarding.job = runningLearning()
  setup.onboarding.jobId = 'learn-a'
  await flushPromises()
  setup.onboardingPhase = 'settings'
  setup.step = 2
  const key = Object.keys(localStorage).find((entry) =>
    entry.startsWith('shop-onboarding-task:v2:'),
  )!
  const checkpoint = JSON.parse(localStorage.getItem(key)!)
  if (legacy) delete checkpoint.backgroundJobId
  else checkpoint.backgroundJobId = 'learn-a'
  localStorage.setItem(key, JSON.stringify(checkpoint))
  setup.finish()
  refresh.mockImplementation(async () => {
    setup.onboarding.job = {
      ...runningLearning(),
      status: 'succeeded',
      progress: { completed: 3, total: 3 },
    }
  })
  setup.resumeOnboarding('shop-a')
  await flushPromises()
  expect(wrapper.text()).toContain('已处理 3 / 3')
  expect(setup.onboarding.jobId).toBe('learn-a')
  expect(setup.step).toBe(2)
  await wrapper.get('[data-onboarding-return-settings]').trigger('click')
  expect(setup.viewingOnboardingJob).toBe(false)
  setup.dismiss()
  setup.resumeOnboarding('shop-a')
  await flushPromises()
  expect(wrapper.text()).not.toContain('已处理 3 / 3')
  expect(setup.step).toBe(2)
})

it('旧学习任务完成后仍停留在读取步骤，确认结果后才进入设置', async () => {
  const { setup, wrapper } = await fixture()
  vi.spyOn(setup.onboarding, 'refreshJob').mockResolvedValue()
  setup.onboarding.job = runningLearning()
  setup.onboarding.jobId = 'learn-a'
  await flushPromises()
  setup.onboarding.job = {
    ...runningLearning(),
    status: 'succeeded',
    progress: { completed: 3, total: 3 },
  }
  await flushPromises()
  expect(setup.onboardingPhase).toBe('import')
  expect(wrapper.text()).toContain('已处理 3 / 3')
  await wrapper.get('[data-onboarding-continue-reading]').trigger('click')
  expect(setup.onboardingPhase).toBe('settings')
})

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
  expect(progress.findAll('.product-echo').map((echo) => echo.text())).toEqual(['铜锁芯', '钥匙胚'])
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

it('读取成功只保存资料并提供独立商品学习页入口，不启动学习', async () => {
  const { setup, wrapper } = await fixture()
  const open = vi.spyOn(knowledge, 'openKnowledgeManager').mockResolvedValue()
  const learning = vi.spyOn(setup.onboarding, 'startLearning').mockResolvedValue()
  setup.onboarding.jobId = 'collected'
  setup.onboarding.job = {
    id: 'collected',
    storeId: 'shop-a',
    kind: 'collect',
    status: 'succeeded',
    progress: { completed: 2, total: 2 },
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    error: '',
    payload: {},
    checkpoint: {},
  }
  setup.onboarding.imported = true
  await flushPromises()
  expect(wrapper.findAll('button').some((button) => button.text() === '前往商品学习页')).toBe(true)
  expect(wrapper.findAll('button').some((button) => button.text().startsWith('开始学习'))).toBe(
    false,
  )
  expect(learning).not.toHaveBeenCalled()
  expect(setup.onboardingPhase).toBe('import')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '前往商品学习页')!
    .trigger('click')
  await flushPromises()
  expect(open).toHaveBeenCalledWith('shop-a', { tab: 'products' })
  expect(setup.returnAvailable).toBe(true)
  expect(wrapper.find('[aria-label="新店铺引导"]').exists()).toBe(false)
  expect(learning).not.toHaveBeenCalled()
  open.mockRestore()
})

it('读取部分完成后只展示读取结果，学习必须在独立商品页手动发起', async () => {
  const { setup, wrapper } = await fixture()
  vi.spyOn(setup.onboarding, 'refreshJob').mockResolvedValue()
  const startLearning = vi.spyOn(setup.onboarding, 'startLearning').mockResolvedValue()
  const result = {
    title: '商品',
    detail: 'complete' as const,
    skuCount: 1,
    skuPrices: 1,
    skuStocks: 1,
    acquiredImages: 1,
    expectedImages: 1,
    limitations: [],
  }
  const issue = '0个SKU动态字段未完整核对；缺失值不补零；attributes：页面属性与本轮原生属性响应冲突'
  setup.onboarding.jobId = 'collect-a'
  setup.onboarding.job = {
    id: 'collect-a',
    storeId: 'shop-a',
    kind: 'collect',
    status: 'needs-confirmation',
    progress: { completed: 2, total: 2 },
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    error: '部分完成或待确认：部分采集：p2：' + issue,
    payload: {},
    checkpoint: {
      results: [
        { ...result, productId: 'p1' },
        { ...result, productId: 'p2', detail: 'partial', limitations: [issue] },
      ],
    },
  }
  await flushPromises()
  expect(wrapper.text()).toContain('1 件已读取，1 件待核对')
  expect(wrapper.text()).toContain('商品页面与平台返回的属性不一致')
  expect(wrapper.text()).not.toContain('0个SKU动态字段未完整核对')
  expect(startLearning).not.toHaveBeenCalled()
  expect(wrapper.findAll('button').some((button) => button.text().startsWith('开始学习'))).toBe(
    false,
  )
  const skip = wrapper.get('[data-onboarding-continue-reading]')
  setup.onboarding.busy = true
  await flushPromises()
  expect(skip.attributes('disabled')).toBeDefined()
  setup.onboarding.busy = false
  await flushPromises()
  await skip.trigger('click')
  await flushPromises()
  expect(setup.onboardingPhase).toBe('settings')
  expect(setup.onboarding.jobId).toBe('collect-a')
  expect(startLearning).not.toHaveBeenCalled()
})

isolatePlatformCases()

enableAutoUnmount(disposePlatformView)
