import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ElementPlus from 'element-plus'
import AddShopDialog from '../src/modules/shops/components/AddShopDialog.vue'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import { useRuntimeStore } from '../src/shared/state/runtime'

afterEach(() => {
  document.body.innerHTML = ''
})
async function fixture() {
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.available = true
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
  expect(wrapper.findAll('[data-platform]')).toHaveLength(11)
  expect(wrapper.find('[data-platform="qianniu"]').text()).toContain(
    '千牛功能仅在服务端登录模式下可用',
  )
  expect(wrapper.find('[data-platform="doudian-web"]').text()).toContain('未开通')
  expect(wrapper.find('[data-platform="doudian-web"]').attributes('disabled')).toBeDefined()
  expect(wrapper.find('[data-platform="jd"]').attributes('disabled')).toBeDefined()
  expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined()
  expect(wrapper.find('input[aria-label="店铺名称"]').exists()).toBe(false)
  await wrapper.find('form').trigger('submit')
  expect(run).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('京麦入口打开原生客户端，失败可重试且不会登记店铺', async () => {
  const { wrapper, run, runtime } = await fixture()
  runtime.snapshot.capabilities.jingmaiClientLauncher = true
  await flushPromises()
  const card = wrapper.find('[data-platform="jd"]')
  expect(card.text()).toContain('客户端入口')
  await card.trigger('click')
  expect(wrapper.find('button[type="submit"]').text()).toBe('打开京麦客户端')
  expect(wrapper.text()).toContain('需要在京麦完成登录并打开咚咚接待')
  expect(run).not.toHaveBeenCalled()

  run.mockRejectedValueOnce(new Error('未找到京麦客户端')).mockResolvedValueOnce({
    status: 'ok',
    message: '已请求打开京麦客户端',
    data: {},
  })
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(wrapper.text()).toContain('未找到京麦客户端')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run.mock.calls).toEqual([
    [{ action: 'open-jingmai-client' }],
    [{ action: 'open-jingmai-client' }],
  ])
  expect(wrapper.find('[role="status"]').text()).toBe('已请求打开京麦客户端')
  expect(runtime.snapshot.stores).toEqual([])
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  wrapper.unmount()
})
it('京麦接入可用时连接店铺、登记店号并打开', async () => {
  const { wrapper, run, runtime } = await fixture()
  runtime.snapshot.capabilities.jingmaiClientLauncher = true
  runtime.snapshot.capabilities.platforms.push({ id: 'jingmai', label: '京麦客户端' })
  await flushPromises()
  const card = wrapper.find('[data-platform="jd"]')
  expect(card.text()).toContain('已开通')
  await card.trigger('click')
  expect(wrapper.find('button[type="submit"]').text()).toBe('连接京麦店铺')
  run.mockResolvedValueOnce({
    status: 'ok',
    message: '已连接京麦店铺：测试店（已桥接登录态）',
    data: {
      accounts: [{ venderId: '123456', shopName: '测试店', waiterPin: 'sellerPin' }],
      authenticated: true,
      bridged: true,
      detail: '',
      receiver: { listening: true, processIds: [4321], lastMessageAt: 0 },
    },
  })
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(wrapper.text()).toContain('已连接：测试店（店号 123456）')
  expect(wrapper.find('button[type="submit"]').text()).toBe('添加店铺')

  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'add-store',
    values: { platform: 'jingmai', venderId: '123456' },
  })
  expect(run).toHaveBeenCalledWith({ action: 'open-store', storeId: 'new-shop' })
  wrapper.unmount()
})
it('京麦和咚咚分别显示实际窗口状态，切到接待不登记店铺', async () => {
  const { wrapper, run, runtime } = await fixture()
  runtime.snapshot.capabilities.jingmaiClientLauncher = true
  await flushPromises()
  await wrapper.find('[data-platform="jd"]').trigger('click')
  const status = wrapper.find('[aria-label="京麦客户端状态"]')
  const refresh = status.findAll('button').find((button) => button.text() === '刷新状态')!
  const focus = status.findAll('button').find((button) => button.text() === '切到咚咚接待')!
  const readStates = () => status.findAll('dd').map((state) => state.text())
  expect(readStates()).toEqual(['待检查', '待检查'])
  run.mockResolvedValueOnce({
    status: 'ok',
    message: '',
    data: { client: 'window-open', workbench: 'running' },
  })
  await refresh.trigger('click')
  await flushPromises()
  expect(readStates()).toEqual(['窗口已打开', '运行中，窗口未打开'])

  run.mockRejectedValueOnce(new Error('请先在京麦登录并打开咚咚接待工作台。'))
  await focus.trigger('click')
  await flushPromises()
  expect(status.find('[role="status"]').exists()).toBe(false)
  expect(wrapper.text()).toContain('请先在京麦登录并打开咚咚接待工作台。')

  run.mockResolvedValueOnce({
    status: 'ok',
    message: '已切到咚咚接待工作台。',
    data: { client: 'window-open', workbench: 'window-open' },
  })
  await focus.trigger('click')
  await flushPromises()
  expect(run.mock.calls).toEqual([
    [{ action: 'get-jingmai-client-status' }],
    [{ action: 'focus-jingmai-workbench' }],
    [{ action: 'focus-jingmai-workbench' }],
  ])
  expect(readStates()).toEqual(['窗口已打开', '窗口已打开'])
  expect(status.find('[role="status"]').text()).toBe('已切到咚咚接待工作台。')
  expect(runtime.snapshot.stores).toEqual([])
  wrapper.unmount()
})
it('闲鱼店铺必须填写名称并随添加提交', async () => {
  const { wrapper, run, runtime } = await fixture()
  runtime.snapshot.capabilities.platforms.push({ id: 'xianyu', label: '闲鱼' })
  await flushPromises()
  await wrapper.find('[data-platform="xianyu"]').trigger('click')
  await flushPromises()
  const input = wrapper.find('input[aria-label="店铺名称"]')
  expect(input.exists()).toBe(true)
  expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined()
  await input.setValue('我的闲鱼店')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'add-store',
    values: { platform: 'xianyu', storeName: '我的闲鱼店' },
  })
  wrapper.unmount()
})
it('千牛从本机服务读取账号，未连接不能添加，绑定精确客服身份', async () => {
  const { wrapper, run, runtime } = await fixture()
  runtime.snapshot.capabilities.platforms.push({ id: 'qianniu', label: '千牛客户端' })
  await flushPromises()
  expect(wrapper.find('[data-platform="qianniu"]').attributes('disabled')).toBeDefined()
  const managed = runtime.snapshot.managed
  managed.active.mode = managed.configured.mode = 'managed'
  managed.session.status = 'signed_in'
  managed.session.expiresAt = Date.now() / 1000 + 60
  managed.session.account = {
    userId: 1,
    displayName: '测试',
    trial: { limit: 0, used: 0, reserved: 0, remaining: 0, expiresAt: 0 },
  }
  await flushPromises()
  await wrapper.find('[data-platform="qianniu"]').trigger('click')
  expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined()
  run.mockResolvedValueOnce({
    status: 'ok',
    message: '已连接',
    data: {
      accounts: [
        {
          serviceId: '测试店:客服甲',
          name: '测试店',
          mallId: '12345',
          nativeReady: true,
          online: true,
        },
      ],
    },
  })
  const connect = wrapper.findAll('button').find((button) => button.text() === '连接千牛客户端')
  expect(connect).toBeDefined()
  await connect!.trigger('click')
  await flushPromises()
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({ action: 'connect-qianniu' })
  expect(run).toHaveBeenCalledWith({
    action: 'add-store',
    values: { platform: 'qianniu', serviceId: '测试店:客服甲' },
  })
  wrapper.unmount()
})
it('添加后直接打开登录，失败重试只打开已建记录', async () => {
  const { wrapper, run, runtime, added } = await fixture()
  run.mockImplementationOnce(async () => added()).mockRejectedValueOnce(new Error('客户端未启动'))
  await wrapper.find('[data-platform="doudian-client"]').trigger('click')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run.mock.calls.map(([c]) => c.action)).toEqual(['add-store', 'open-store'])
  expect(wrapper.text()).toContain('店铺已添加，登录界面打开失败')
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
  expect(useShopSetupStore().visible).toBe(true)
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
it('本机模拟保留独立入口、名称校验且不打开真实平台', async () => {
  const { wrapper, run } = await fixture()
  await wrapper.find('[aria-label="本机模拟店铺入口"]').trigger('click')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('需要一个名字')
  await wrapper.find('input[aria-label="店铺名称"]').setValue('演练店')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledTimes(1)
  expect(run).toHaveBeenCalledWith({
    action: 'add-store',
    values: { platform: 'sim-local', storeName: '演练店' },
  })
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
