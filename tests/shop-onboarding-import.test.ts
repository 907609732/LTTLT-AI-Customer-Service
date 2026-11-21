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

async function fixture(platform = 'pdd-web') {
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
      runtime: { open: true, online: true },
    } satisfies LocalStore,
  ]
  const setup = useShopSetupStore()
  setup.open('shop-a')
  setup.onboardingPhase = 'import'
  const loadCatalog = vi.spyOn(setup.onboarding, 'loadCatalog').mockResolvedValue()
  const chooseFiles = vi.spyOn(setup.onboarding, 'chooseFiles').mockResolvedValue()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  await router.push('/')
  const wrapper = mount(ShopOnboardingGuide, { global: { plugins: [ElementPlus, router] } })
  wrappers.push(wrapper)
  return { setup, wrapper, loadCatalog, chooseFiles }
}

it('默认导入页只有开始读取和跳过两个大按钮，并解释知识库用途', async () => {
  const { wrapper } = await fixture()
  expect(wrapper.get('[aria-label="导入商品与学习"]').text()).toContain(
    '知识库用于保存商品信息和常见问答，帮助 AI 根据店铺资料回答顾客问题。',
  )
  expect(wrapper.findAll('[data-onboarding-start], [data-onboarding-skip]')).toHaveLength(2)
  expect(wrapper.get('[data-onboarding-start]').text()).toBe('开始读取')
  expect(wrapper.get('[data-onboarding-skip]').text()).toBe('跳过')
  expect(wrapper.find('[aria-label="导入商品与学习"] footer').exists()).toBe(false)
})

it('拼多多开始读取复用目录，其他平台复用文件选择', async () => {
  const pdd = await fixture('pdd-web')
  await pdd.wrapper.get('[data-onboarding-start]').trigger('click')
  await flushPromises()
  expect(pdd.loadCatalog).toHaveBeenCalledTimes(1)
  expect(pdd.chooseFiles).not.toHaveBeenCalled()

  const xianyu = await fixture('xianyu')
  await xianyu.wrapper.get('[data-onboarding-start]').trigger('click')
  await flushPromises()
  expect(xianyu.chooseFiles).toHaveBeenCalledTimes(1)
  expect(xianyu.loadCatalog).not.toHaveBeenCalled()
})

it('读取后保留原商品选择与确认导入', async () => {
  const { setup, wrapper } = await fixture('pdd-web')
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
  expect(wrapper.text()).toContain('已选择 1 件')
  expect(wrapper.text()).toContain('样例商品')
  await wrapper.get('.import-selection button').trigger('click')
  expect(startImport).toHaveBeenCalledWith('collect')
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
