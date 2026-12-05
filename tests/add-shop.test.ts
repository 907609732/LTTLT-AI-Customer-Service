import { enableAutoUnmount } from '@vue/test-utils'
import { afterEach as disposePlatformView } from 'vitest'
import { isolatePlatformCases } from './helpers/platform-isolation'
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ElementPlus from 'element-plus'
import AddShopDialog from '../src/modules/shops/components/AddShopDialog.vue'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import { useRuntimeStore } from '../src/shared/state/runtime'

afterEach(() => {
  localStorage.clear()
  document.body.innerHTML = ''
})
async function fixture() {
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.available = true
  runtime.onboardingSupported = true
  runtime.snapshot.workspaceId = 'test-workspace'
  runtime.snapshot.capabilities.platforms.push({ id: 'sim-local', label: '本机模拟店铺' })
  function added(id = 'new-shop') {
    runtime.snapshot.stores.push({
      id,
      storeName: '新店铺',
      platform: 'pdd-web',
      group: '',
      aiEnabled: false,
      runtime: { open: false, online: false },
    })
    return { status: 'ok' as const, message: '', data: { id } }
  }
  const run = vi
    .spyOn(runtime, 'run')
    .mockImplementation(async (command) =>
      command.action === 'add-store' ? added() : { status: 'ok', message: '', data: {} },
    )
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  await router.push('/')
  const wrapper = mount(AddShopDialog, {
    props: { modelValue: true },
    global: {
      plugins: [ElementPlus, router],
      stubs: {
        ElDialog: { template: '<div><slot name="header" /><slot /><slot name="footer" /></div>' },
      },
    },
  })
  return { runtime, run, wrapper, added }
}
it('真实平台按实际能力展示状态，默认未选且未接入不可添加', async () => {
  const { wrapper, run } = await fixture()
  expect(wrapper.findAll('[data-platform]')).toHaveLength(9)
  expect(wrapper.find('[data-platform="qianniu"]').text()).toContain('缺少加载项')
  expect(wrapper.find('[data-platform="doudian-web"]').text()).toContain('网页后台')
  for (const id of ['pdd-client', 'doudian-client'])
    expect(wrapper.find('[data-platform="' + id + '"]').exists()).toBe(false)
  expect(wrapper.find('[data-platform="qianfan"]').text()).toContain('小红书店铺')
  expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined()
  expect(wrapper.find('input[aria-label="店铺名称"]').exists()).toBe(false)
  await wrapper.find('form').trigger('submit')
  expect(run).not.toHaveBeenCalled()
  wrapper.unmount()
})
it.each(['jd', 'doudian-web', 'qianfan', 'dewu', 'kuaishou', 'wechat'])(
  '仅支持手动接待的网页平台可选择，但不显示已开通状态',
  async (id) => {
    const { wrapper } = await fixture()
    const card = wrapper.get('[data-platform="' + id + '"]')
    expect(card.attributes('disabled')).toBeUndefined()
    expect(card.get('.add-platform-status').text()).toBe('网页后台')
    expect(card.get('.add-platform-status').classes()).not.toContain('available')
    expect(wrapper.get('[data-platform="pdd-web"] .add-platform-status').text()).toBe('已开通')
    wrapper.unmount()
  },
)

it('源码启动允许选择待就绪平台并发起真实添加请求', async () => {
  const { wrapper, runtime, run } = await fixture()
  runtime.snapshot.capabilities.sourcePlatformDevelopment = true
  runtime.snapshot.capabilities.platforms.push({
    id: 'qianniu',
    label: '千牛',
    availability: 'not-ready',
  })
  await flushPromises()
  const card = wrapper.get('[data-platform="qianniu"]')
  expect(card.attributes('disabled')).toBeUndefined()
  expect(card.get('.add-platform-status').text()).toBe('待就绪')
  await card.trigger('click')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({ action: 'add-store', values: { platform: 'qianniu' } })
  wrapper.unmount()
})

it('内置平台明确报告待就绪时不显示已开通', async () => {
  const { wrapper, runtime } = await fixture()
  const item = runtime.snapshot.capabilities.platforms.find((entry) => entry.id === 'pdd-web')!
  item.availability = 'not-ready'
  await flushPromises()
  const card = wrapper.get('[data-platform="pdd-web"]')
  expect(card.get('.add-platform-status').text()).toBe('待就绪')
  expect(card.attributes('disabled')).toBeDefined()
  wrapper.unmount()
})

it('加载项状态区分「缺件」与「已安装未就绪」', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.snapshot.capabilities.platforms.push(
    {
      id: 'jingmai',
      label: '京麦消息加载项',
      availability: 'addon-missing',
      reason: '缺少京麦消息加载项，暂时无法添加店铺',
    },
    {
      id: 'qianniu',
      label: '千牛消息加载项',
      availability: 'not-ready',
      reason: '千牛消息加载项已安装，平台尚未就绪',
    },
  )
  await flushPromises()
  const jingmai = wrapper.find('[data-platform="jd"]')
  expect(jingmai.text()).toContain('网页后台')
  expect(jingmai.attributes('disabled')).toBeUndefined()
  const qianniu = wrapper.find('[data-platform="qianniu"]')
  expect(qianniu.text()).toContain('待就绪')
  expect(qianniu.attributes('disabled')).toBeDefined()
  expect(qianniu.attributes('title')).toContain('平台尚未就绪')
  wrapper.unmount()
})
it('闲鱼无需填写店名，以待识别占位名添加并打开登录', async () => {
  const { wrapper, run, runtime } = await fixture()
  runtime.snapshot.capabilities.platforms.push({ id: 'xianyu', label: '闲鱼' })
  await flushPromises()
  await wrapper.find('[data-platform="xianyu"]').trigger('click')
  await flushPromises()
  expect(wrapper.find('input[aria-label="店铺名称"]').exists()).toBe(false)
  expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeUndefined()
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'add-store',
    values: { platform: 'xianyu', storeName: '闲鱼店铺' },
  })
  expect(run.mock.calls.map(([command]) => command.action)).toEqual(['add-store', 'open-store'])
  wrapper.unmount()
})
it('添加后直接打开登录，失败重试只打开已建记录', async () => {
  const { wrapper, run, runtime, added } = await fixture()
  run.mockImplementationOnce(async () => added()).mockRejectedValueOnce(new Error('客户端未启动'))
  await wrapper.find('[data-platform="pdd-web"]').trigger('click')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run.mock.calls.map(([c]) => c.action)).toEqual(['add-store', 'open-store'])
  expect(wrapper.text()).toContain('店铺已添加，登录界面打开失败')
  expect(useShopSetupStore().hasPendingOnboarding('new-shop')).toBe(true)
  expect(wrapper.find('[data-platform="pdd-web"]').attributes('disabled')).toBeDefined()
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run.mock.calls.map(([c]) => c.action)).toEqual(['add-store', 'open-store', 'open-store'])
  expect(runtime.platformStoreId).toBe('new-shop')
  expect(useShopSetupStore().visible).toBe(false)
  expect(useShopSetupStore().awaitingLogin).toBe(true)
  expect(useShopSetupStore().storeId).toBe('new-shop')
  expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  runtime.snapshot.stores[0]!.runtime.online = true
  runtime.snapshot.stores[0]!.runtime.authenticated = true
  await flushPromises()
  expect(useShopSetupStore().visible).toBe(false)
  expect(useShopSetupStore().onboardingPhase).toBe('login')
  wrapper.unmount()
})
it('等待期间不可重复提交或取消', async () => {
  const { wrapper, run } = await fixture()
  let finish!: (value: { status: 'ok'; message: string; data: { id: string } }) => void
  run.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await wrapper.find('[data-platform="pdd-web"]').trigger('click')
  await wrapper.find('form').trigger('submit')
  await wrapper.find('form').trigger('submit')
  expect(run).toHaveBeenCalledTimes(1)
  expect(wrapper.find('[aria-label="取消添加店铺"]').attributes('disabled')).toBeDefined()
  finish({ status: 'ok', message: '', data: { id: 'new-shop' } })
  await flushPromises()
  wrapper.unmount()
})
it('普通添加弹窗不展示内嵌机制说明或模拟店铺入口', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.snapshot.capabilities.platforms.push({ id: 'xianyu', label: '闲鱼' })
  await flushPromises()
  await wrapper.find('[data-platform="xianyu"]').trigger('click')
  expect(wrapper.text()).not.toContain('goofish.com')
  expect(wrapper.text()).not.toContain('内嵌')
  expect(wrapper.find('[aria-label="本机模拟店铺入口"]').exists()).toBe(false)
  wrapper.unmount()
})
it('创建过程中切工作区不打开旧工作区店铺', async () => {
  const { wrapper, run, runtime } = await fixture()
  let finish!: (value: { status: 'ok'; message: string; data: { id: string } }) => void
  run.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await wrapper.find('[data-platform="pdd-web"]').trigger('click')
  await wrapper.find('form').trigger('submit')
  runtime.snapshot.workspaceId = 'another-workspace'
  await flushPromises()
  finish({ status: 'ok', message: '', data: { id: 'old-workspace-shop' } })
  await flushPromises()
  expect(run).toHaveBeenCalledTimes(1)
  expect(runtime.platformStoreId).toBe('')
  wrapper.unmount()
})
it('关闭重开清空本次重试编号', async () => {
  const { wrapper, run } = await fixture()
  run
    .mockResolvedValueOnce({ status: 'ok', message: '', data: { id: 'first-shop' } })
    .mockRejectedValueOnce(new Error('打开失败'))
  await wrapper.find('[data-platform="pdd-web"]').trigger('click')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  await wrapper.setProps({ modelValue: false })
  await wrapper.setProps({ modelValue: true })
  expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined()
  await wrapper.find('[data-platform="pdd-web"]').trigger('click')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run.mock.calls.filter(([c]) => c.action === 'add-store')).toHaveLength(2)
  wrapper.unmount()
})

it('展开更多选项后可为闲鱼填写店名，仍接续登录向导', async () => {
  const { wrapper, run, runtime } = await fixture()
  runtime.snapshot.capabilities.platforms.push({ id: 'xianyu', label: '闲鱼' })
  await flushPromises()
  await wrapper.get('[data-platform="xianyu"]').trigger('click')
  await wrapper.get('.add-platform-options button').trigger('click')
  await wrapper.get('[aria-label="店铺名称"]').setValue('闲鱼甲店')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(run.mock.calls.map(([command]) => command)).toEqual([
    { action: 'add-store', values: { platform: 'xianyu', storeName: '闲鱼甲店' } },
    { action: 'open-store', storeId: 'new-shop' },
  ])
  expect(useShopSetupStore().awaitingLogin).toBe(true)
  wrapper.unmount()
})

it('本机模拟店铺按名称创建后打开设置，不打开平台登录或启用 AI', async () => {
  const { wrapper, run } = await fixture()
  await wrapper.get('.add-platform-options button').trigger('click')
  await wrapper.get('[aria-label="本机模拟店铺入口"]').trigger('click')
  expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeDefined()
  await wrapper.get('[aria-label="店铺名称"]').setValue('本机回归')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(run.mock.calls.map(([command]) => command.action)).not.toContain('open-store')
  expect(run).toHaveBeenCalledWith({
    action: 'add-store',
    values: { platform: 'sim-local', storeName: '本机回归' },
  })
  expect(useShopSetupStore().storeId).toBe('new-shop')
  expect(useShopSetupStore().visible).toBe(true)
  wrapper.unmount()
})

it('千牛提供客户端设置教程', async () => {
  const { wrapper } = await fixture()
  expect(wrapper.findAll('.platform-guide-card a').map((link) => link.attributes('href'))).toEqual([
    'https://lttlt.top/guides/store/qianniu/',
  ])
  wrapper.unmount()
})

it.each(['jd', 'qianfan', 'doudian-web'])('网页店铺 %s 打开独立后台并保留店名', async (id) => {
  const { wrapper, run, runtime } = await fixture()
  await wrapper.find('[data-platform="' + id + '"]').trigger('click')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run.mock.calls[0]?.[0]).toMatchObject({
    action: 'add-store',
    values: { platform: id, storeName: expect.any(String) },
  })
  expect(run.mock.calls[1]?.[0]).toMatchObject({ action: 'open-store', storeId: 'new-shop' })
  expect(runtime.platformStoreId).toBeFalsy()
  expect(useShopSetupStore().awaitingLogin).toBe(false)
  wrapper.unmount()
})

isolatePlatformCases()

enableAutoUnmount(disposePlatformView)
