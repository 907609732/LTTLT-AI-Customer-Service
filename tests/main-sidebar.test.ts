import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, onBeforeRouteLeave } from 'vue-router'
import { h, ref } from 'vue'
import ElementPlus from 'element-plus'
import MainLayout from '../src/app/layouts/MainLayout.vue'
import ContactQrDialog from '../src/shared/ui/ContactQrDialog.vue'
import { routes } from '../src/app/router'
import StoreSidebarCard from '../src/modules/shops/components/StoreSidebarCard.vue'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import { useRuntimeStore } from '../src/shared/state/runtime'

const knowledge = vi.hoisted(() => ({ open: vi.fn(async () => {}) }))
vi.mock('../src/modules/knowledge/manager-service', () => ({
  openKnowledgeManager: knowledge.open,
  createKnowledgeClient: vi.fn(),
}))

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})
async function fixture() {
  const blockLeaving = ref(false)
  const pinia = createPinia()
  setActivePinia(pinia)
  const runtime = useRuntimeStore()
  runtime.snapshot.workspaceId = 'sidebar-workspace'
  runtime.snapshot.stores = [
    {
      id: 'shop-a',
      storeName: '验收店',
      platform: 'pdd-web',
      group: '',
      aiEnabled: false,
      runtime: { open: true, online: true },
    },
  ]
  runtime.platformStoreId = 'shop-a'
  const run = vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  const present = vi.spyOn(runtime, 'presentStore').mockResolvedValue(undefined)
  const listenerProbe = {
    template:
      '<div><span data-listener-probe>{{ Object.keys($attrs).sort().join(",") }}</span></div>',
  }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/shop/recharge',
        name: 'shop-recharge',
        component: { template: '<div>充值页</div>' },
      },
      {
        path: '/',
        component: MainLayout,
        children: [
          { path: '', component: { template: '<div>店铺内容</div>' } },
          { path: 'listener-probe', component: listenerProbe },
          {
            path: 'shop/manage',
            name: 'shop-manage',
            component: listenerProbe,
          },
          { path: 'settings', component: { template: '<div />' } },
          {
            path: 'knowledge',
            component: {
              setup() {
                onBeforeRouteLeave(() => !blockLeaving.value)
                return () => h('div', '知识库编辑器')
              },
            },
          },
        ],
      },
    ],
  })
  await router.push('/')
  const wrapper = mount(
    { template: '<router-view />' },
    {
      global: {
        plugins: [pinia, router, ElementPlus],
        stubs: {
          AddShopDialog: true,
          QuickReplyDialog: true,
          ScheduledTasksDialog: true,
          LoginDialog: true,
        },
      },
    },
  )
  wrappers.push(wrapper)
  await wrapper.find('[role="tab"]').trigger('click')
  await flushPromises()
  return { wrapper, runtime, run, present, router, blockLeaving, setup: useShopSetupStore() }
}
it('试用次数用完时显示暂停原因，点击店铺开关直接打开处理入口', async () => {
  const { wrapper, runtime, run } = await fixture()
  runtime.snapshot.modelIssue = {
    code: 'daily_limit',
    at: 1,
    message: '今日服务试用上限已达到',
    requiresReview: false,
  }
  await flushPromises()
  expect(wrapper.text()).toContain('AI 接待已暂停')
  expect(wrapper.text()).toContain('今日服务试用次数已达上限')
  expect(wrapper.text()).toContain('请点击左下角「添加客服」')
  const contact = wrapper.findAll('button').find((button) => button.text() === '联系客服')
  expect(contact).toBeDefined()
  await contact!.trigger('click')
  expect(wrapper.getComponent({ name: 'ContactQrDialog' }).props('modelValue')).toBe(true)
  expect(wrapper.getComponent({ name: 'LoginDialog' }).props('modelValue')).toBe(false)
  wrapper.getComponent({ name: 'ContactQrDialog' }).vm.$emit('update:modelValue', false)
  const card = wrapper.getComponent(StoreSidebarCard)
  expect(card.text()).toContain('AI 已暂停 · 查看原因')
  run.mockClear()
  await card.get('[role="switch"]').trigger('click')
  expect(wrapper.getComponent({ name: 'LoginDialog' }).props('modelValue')).toBe(true)
  expect(run).not.toHaveBeenCalled()
  runtime.snapshot.modelIssue = null
  await flushPromises()
  expect(card.text()).not.toContain('AI 已暂停')
})
it('知识库阻止离开时不执行开店，也不让原生页面覆盖未保存草稿', async () => {
  const { wrapper, router, blockLeaving, run, present } = await fixture()
  await router.push('/knowledge')
  blockLeaving.value = true
  run.mockClear()
  await wrapper.findComponent(StoreSidebarCard).vm.$emit('open')
  await flushPromises()
  expect(router.currentRoute.value.path).toBe('/knowledge')
  expect(run).not.toHaveBeenCalled()
  expect(present).toHaveBeenLastCalledWith('shop-a', false)
  expect(wrapper.text()).toContain('知识库编辑器')
})
it('算力明细打开时让原生店铺页让开，Escape 关闭后恢复当前店铺', async () => {
  const { wrapper, runtime, present, run } = await fixture()
  runtime.snapshot.managed.session.status = 'signed_in'
  await flushPromises()
  expect(present).toHaveBeenLastCalledWith('shop-a', true)
  await wrapper.get('.top-compute-trigger').trigger('click')
  expect(wrapper.find('[aria-label="算力明细"]').exists()).toBe(true)
  expect(present).toHaveBeenLastCalledWith('shop-a', false)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await flushPromises()
  expect(wrapper.find('[aria-label="算力明细"]').exists()).toBe(false)
  expect(present).toHaveBeenLastCalledWith('shop-a', true)
  expect(run).not.toHaveBeenCalled()
})
it('算力明细里的账号设置接管弹层时保持原生店铺页隐藏', async () => {
  const { wrapper, runtime, present } = await fixture()
  runtime.snapshot.managed.session.status = 'signed_in'
  await flushPromises()
  await wrapper.get('.top-compute-trigger').trigger('click')
  await wrapper.get('.top-compute .account-entry').trigger('click')
  await flushPromises()
  expect(wrapper.find('[aria-label="算力明细"]').exists()).toBe(false)
  expect(present).toHaveBeenLastCalledWith('shop-a', false)
  expect(present.mock.calls.slice(1).some(([, visible]) => visible)).toBe(false)
})
it('等待充值页面加载时不会把原生店铺页闪回到关闭的算力明细下方', async () => {
  const { wrapper, router, runtime, present } = await fixture()
  runtime.available = true
  runtime.snapshot.managed.active.mode = 'managed'
  runtime.snapshot.managed.session.status = 'signed_in'
  await flushPromises()
  let allowNavigation!: () => void
  const pending = new Promise<void>((resolve) => {
    allowNavigation = resolve
  })
  router.beforeEach((to) => {
    if (to.path === '/shop/recharge') return pending
  })
  await wrapper.get('.top-compute-trigger').trigger('click')
  present.mockClear()
  try {
    await wrapper
      .findAll('.top-compute-cta')
      .find((button) => button.text() === '去充值')!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    expect(present).not.toHaveBeenCalledWith('shop-a', true)
  } finally {
    allowNavigation()
    await flushPromises()
  }
  expect(router.currentRoute.value.path).toBe('/shop/recharge')
  expect(present).not.toHaveBeenCalledWith('shop-a', true)
})
it('基础设置隐藏原生页面，关闭引导后恢复，不顺带打开或启用AI', async () => {
  const { wrapper, run, present, setup } = await fixture()
  wrapper.findComponent(StoreSidebarCard).vm.$emit('setup')
  await flushPromises()
  expect(setup.visible).toBe(true)
  expect(setup.storeId).toBe('shop-a')
  expect(present).toHaveBeenLastCalledWith('shop-a', false)
  expect(wrapper.find('aside.store-sidebar').attributes('inert')).toBeUndefined()
  expect(wrapper.find('header.workbench-titlebar').attributes('inert')).toBeUndefined()
  expect(wrapper.find('main.workbench-main').attributes('inert')).toBeDefined()
  expect(run).not.toHaveBeenCalled()
  setup.finish()
  await flushPromises()
  expect(present).toHaveBeenLastCalledWith('shop-a', true)
})
it('引导显示时点击左侧店铺，可退出引导并显示所选店铺', async () => {
  const { wrapper, setup, runtime, present } = await fixture()
  setup.open('shop-a')
  await flushPromises()
  wrapper.findComponent(StoreSidebarCard).vm.$emit('open')
  await flushPromises()
  expect(setup.visible).toBe(false)
  expect(runtime.platformStoreId).toBe('shop-a')
  expect(present).toHaveBeenLastCalledWith('shop-a', true)
})
it('后台动作独立于聊天；关闭断开而不删除店铺知识记录', async () => {
  const { wrapper, run, runtime } = await fixture()
  const card = wrapper.findComponent(StoreSidebarCard)
  card.vm.$emit('backend')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith({ action: 'open-store-backend', storeId: 'shop-a' })
  card.vm.$emit('close')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith({ action: 'close-store', storeId: 'shop-a' })
  expect(runtime.snapshot.stores).toHaveLength(1)
  expect(runtime.platformStoreId).toBe('')
  expect(
    run.mock.calls.some(([command]) =>
      ['set-ai', 'remove-store', 'open-store'].includes(command.action),
    ),
  ).toBe(false)
})
it('点击京麦店铺会选中并展示右侧客服页，而不是直接返回', async () => {
  const { wrapper, runtime, run, present } = await fixture()
  runtime.snapshot.stores = [
    {
      id: 'jd-shop',
      storeName: '京麦店铺',
      platform: 'jd',
      group: '',
      aiEnabled: false,
      runtime: { open: true, online: true, authenticated: true },
    },
  ]
  runtime.platformStoreId = ''
  await flushPromises()
  run.mockClear()
  present.mockClear()
  wrapper.findAllComponents(StoreSidebarCard)[0]!.vm.$emit('open')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({ action: 'open-store', storeId: 'jd-shop' })
  expect(runtime.platformStoreId).toBe('jd-shop')
  expect(present).toHaveBeenCalledWith('jd-shop', true)
  expect(wrapper.findComponent(StoreSidebarCard).props('selected')).toBe(true)
})

it('切换工作区后晚到的打开结果不会重新展示旧店铺', async () => {
  const { wrapper, run, runtime, present } = await fixture()
  let done!: () => void
  run.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      done = resolve
    })
    return { status: 'ok', message: '', data: {} }
  })
  wrapper.findComponent(StoreSidebarCard).vm.$emit('open')
  await flushPromises()
  runtime.snapshot.workspaceId = 'new-workspace'
  runtime.snapshot.stores = []
  runtime.platformStoreId = ''
  await flushPromises()
  present.mockClear()
  done()
  await flushPromises()
  expect(runtime.platformStoreId).toBe('')
  expect(present).not.toHaveBeenCalledWith('shop-a', true)
})
it('设置页点击卡片先返回工作台，再展示平台页', async () => {
  const { wrapper, router, present } = await fixture()
  await router.push('/settings')
  await flushPromises()
  expect(present).toHaveBeenLastCalledWith('shop-a', false)
  wrapper.findComponent(StoreSidebarCard).vm.$emit('open')
  await flushPromises()
  expect(router.currentRoute.value.path).toBe('/')
  expect(present).toHaveBeenLastCalledWith('shop-a', true)
})

it('单店模式切换只调用指定命令，主入口打开回复监控', async () => {
  const { wrapper, run } = await fixture()
  wrapper.findComponent(StoreSidebarCard).vm.$emit('sendMode', 'auto')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith({
    action: 'set-store-send-mode',
    values: { storeId: 'shop-a', mode: 'auto' },
  })
  await wrapper.get('[aria-label="回复监控"]').trigger('click')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith({ action: 'open-reply-monitor' })
  expect(wrapper.find('header [aria-label="回复监控"]').exists()).toBe(false)
  expect(wrapper.find('footer.sidebar-footer [aria-label="回复监控"]').exists()).toBe(true)
})

it('添加客服复用共享联系方式弹窗，并让原生店铺页避开弹窗', async () => {
  const { wrapper, present } = await fixture()
  const contact = wrapper.findAll('button').find((item) => item.text().includes('添加客服'))!
  await contact.trigger('click')
  await flushPromises()
  expect(wrapper.findComponent(ContactQrDialog).props('modelValue')).toBe(true)
  expect(present).toHaveBeenLastCalledWith('shop-a', false)
  wrapper.findComponent(ContactQrDialog).vm.$emit('update:modelValue', false)
  await flushPromises()
  expect(present).toHaveBeenLastCalledWith('shop-a', true)
})

it('配置中心与其他路由都不再附加 footer 事件监听', async () => {
  const { wrapper, router } = await fixture()
  await router.push('/listener-probe')
  await flushPromises()
  expect(wrapper.get('[data-listener-probe]').text()).toBe('')
  await router.push('/shop/manage')
  await flushPromises()
  expect(wrapper.get('[data-listener-probe]').text()).toBe('')
})

it('店铺知识库携带点击店铺打开独立知识库，不切换接待', async () => {
  const { wrapper, runtime } = await fixture()
  const selected = runtime.selectedStoreId
  wrapper.findComponent(StoreSidebarCard).vm.$emit('importKnowledge')
  await flushPromises()
  expect(knowledge.open).toHaveBeenLastCalledWith('shop-a')
  expect(runtime.selectedStoreId).toBe(selected)
})

it('待恢复店铺点击实际关闭的 AI 开关会取消恢复而非另发开启', async () => {
  const { wrapper, runtime, run } = await fixture()
  runtime.snapshot.stores[0]!.aiRestore = {
    desiredEnabled: true,
    status: 'waiting',
    message: '等待登录',
  }
  await flushPromises()
  wrapper.findComponent(StoreSidebarCard).vm.$emit('toggleAi')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith({
    action: 'set-ai',
    storeId: 'shop-a',
    values: { enabled: false },
  })
})

it('配置中心与首页复用同一个工作台，原生店铺页随内容切换隐藏和恢复', async () => {
  const { wrapper, router, runtime, present, run } = await fixture()
  const header = wrapper.get('.workbench-titlebar').element
  const search = wrapper.get('.store-sidebar input')
  await search.setValue('验收')
  const config = wrapper
    .findAll('.top-navigation button')
    .find((button) => button.text() === '配置中心')!
  await config.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.path).toBe('/shop/manage')
  expect(wrapper.get('.workbench-titlebar').element).toBe(header)
  expect(wrapper.get('.store-sidebar').attributes('style')).toContain('display: none')
  expect(config.classes()).toContain('active')
  expect(present).toHaveBeenLastCalledWith('shop-a', false)
  await wrapper
    .findAll('.top-navigation button')
    .find((button) => button.text() === '店铺首页')!
    .trigger('click')
  await flushPromises()
  expect(wrapper.get('.workbench-titlebar').element).toBe(header)
  expect(wrapper.get('.store-sidebar').attributes('style') ?? '').not.toContain('display: none')
  expect((wrapper.get('.store-sidebar input').element as HTMLInputElement).value).toBe('验收')
  expect(runtime.platformStoreId).toBe('shop-a')
  expect(present).toHaveBeenLastCalledWith('shop-a', true)
  expect(run).not.toHaveBeenCalled()
})
it('正式配置中心路由归属工作台外壳，保持原有链接地址', () => {
  const router = createRouter({ history: createMemoryHistory(), routes })
  const home = router.resolve('/')
  const configuration = router.resolve('/shop/manage?panel=shops')
  expect(configuration.matched).toHaveLength(2)
  expect(configuration.matched[0]).toBe(home.matched[0])
  expect(configuration.name).toBe('shop-manage')
  expect(configuration.query.panel).toBe('shops')
})

it('侧栏批量开启只操作已登录的在线店铺，批量关闭仍覆盖全部店铺', async () => {
  const { wrapper, runtime, run } = await fixture()
  const shop = runtime.snapshot.stores[0]
  shop.runtime.authenticated = true
  runtime.snapshot.stores.push({
    ...shop,
    id: 'logged-out',
    runtime: { open: true, online: true, authenticated: false },
  })
  await flushPromises()
  const controls = wrapper.get('[aria-label="店铺 AI 批量操作"]')
  expect(wrapper.find('.top-actions .store-control-trigger').exists()).toBe(false)
  await controls.get('button').trigger('click')
  await flushPromises()
  expect(run).toHaveBeenCalledTimes(1)
  expect(run).toHaveBeenLastCalledWith({
    action: 'set-ai',
    storeId: 'shop-a',
    values: { enabled: true },
  })
  await controls.get('.stop-ai').trigger('click')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith({ action: 'batch', values: { operation: 'disable' } })
})

it('当前店铺登录后自动显示在线店名，后续快照保留手动分组', async () => {
  const { runtime, wrapper } = await fixture()
  const shop = runtime.snapshot.stores[0]!
  shop.runtime.online = false
  shop.storeName = ''
  await flushPromises()
  const tabs = wrapper.findAll('[role="tab"]')
  await tabs[1]!.trigger('click')
  expect(wrapper.get('.store-name').text()).toContain('待识别')
  shop.storeName = '识别后的店铺'
  shop.runtime.online = true
  await flushPromises()
  expect(wrapper.get('.store-name').text()).toBe('识别后的店铺')
  expect(tabs[0]!.attributes('aria-selected')).toBe('true')
  await tabs[1]!.trigger('click')
  runtime.snapshot.stores = [...runtime.snapshot.stores]
  await flushPromises()
  expect(tabs[1]!.attributes('aria-selected')).toBe('true')
})

it('首页将持久保存的模型失败标为上次请求，不冒充实时服务状态', async () => {
  const { wrapper, runtime, run } = await fixture()
  runtime.snapshot.modelIssue = {
    code: 'model_unavailable',
    message: '托管模型暂不可用',
    at: 123,
    requiresReview: false,
  }
  await flushPromises()
  expect(wrapper.get('.store-sidebar .el-alert').text()).toContain('上次托管请求失败')
  expect(wrapper.get('.store-sidebar .el-alert').text()).not.toContain('托管模型暂不可用')
  expect(run).not.toHaveBeenCalled()
})
