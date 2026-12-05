import { enableAutoUnmount } from '@vue/test-utils'
import { afterEach as disposePlatformView } from 'vitest'
import { isolatePlatformCases } from './helpers/platform-isolation'
import { mount, flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import ElementPlus from 'element-plus'
import ShopSetupGuide from '../src/modules/shops/components/ShopSetupGuide.vue'
import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { useShopSetupStore } from '../src/modules/shops/setup-store'

const knowledge = vi.hoisted(() => ({ open: vi.fn(async () => {}) }))
vi.mock('../src/modules/knowledge/manager-service', () => ({
  openKnowledgeManager: knowledge.open,
  createKnowledgeClient: vi.fn(),
}))

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  knowledge.open.mockClear()
})
function fixture() {
  const runtime = useRuntimeStore()
  runtime.onboardingSupported = true
  runtime.snapshot.workspaceId = 'workspace-a'
  runtime.snapshot.stores.push({
    id: 'shop-a',
    storeName: '店铺A',
    platform: 'pdd-web',
    group: '',
    aiEnabled: false,
    runtime: { open: false, online: false },
  })
  const setup = useShopSetupStore()
  return { runtime, setup }
}
it.each(['dismiss', 'finish'] as const)('%s 后可重开引导，不启用AI或修改配置', (close) => {
  const { runtime, setup } = fixture()
  const run = vi.spyOn(runtime, 'run')
  setup.open('shop-a')
  expect(setup.visible).toBe(true)
  expect(setup.step).toBe(0)
  setup[close]()
  expect(setup.storeId).toBe('')
  expect(setup.visible).toBe(false)
  setup.open('shop-a')
  expect(setup.step).toBe(0)
  expect(setup.visible).toBe(true)
  expect(run).not.toHaveBeenCalled()
  expect(runtime.snapshot.stores[0]?.aiEnabled).toBe(false)
})
it('旧桌面没有布局能力时保留原引导，不热加载会被原生网页盖住的新步骤条', async () => {
  const { runtime, setup } = fixture()
  runtime.onboardingSupported = false
  setup.queueAfterLogin('shop-a')
  expect(setup.onboardingPhase).toBeNull()
  runtime.snapshot.stores[0]!.runtime = { open: true, online: true, authenticated: true }
  await nextTick()
  expect(setup.visible).toBe(true)
})
it('新店引导切换目标必须重置旧加载状态与租约，普通基础设置不继承新店阶段', () => {
  const { runtime, setup } = fixture()
  runtime.snapshot.stores.push({ ...runtime.snapshot.stores[0]!, id: 'shop-b', storeName: 'B' })
  setup.queueAfterLogin('shop-a')
  setup.onboardingPhase = 'settings'
  setup.loaded = true
  setup.loading = true
  setup.open('shop-b')
  expect(setup.storeId).toBe('shop-b')
  expect(setup.onboardingPhase).toBeNull()
  expect(setup.loaded).toBe(false)
  expect(setup.loading).toBe(false)
  expect(setup.hasPendingOnboarding('shop-b')).toBe(false)
  expect(setup.hasPendingOnboarding('shop-a')).toBe(true)
  setup.resumeOnboarding('shop-a')
  expect(setup.onboardingPhase).toBe('settings')
  setup.onboardingPhase = 'complete'
  expect(setup.hasPendingOnboarding('shop-a')).toBe(false)
  expect(setup.loaded).toBe(false)
})
it('账号变化即使共用同一工作区也清除新店任务与草稿租约', () => {
  const { runtime, setup } = fixture()
  setup.queueAfterLogin('shop-a')
  const workspace = runtime.snapshot.workspaceId
  runtime.snapshot.managed.session.account = {
    userId: 2,
    displayName: 'B',
    trial: { limit: 0, used: 0, reserved: 0, remaining: 0, expiresAt: 0 },
  }
  expect(runtime.snapshot.workspaceId).toBe(workspace)
  expect(setup.storeId).toBe('')
  expect(setup.onboardingPhase).toBeNull()
  expect(setup.onboarding.jobId).toBe('')
  setup.queueAfterLogin('shop-a')
  runtime.snapshot.managed.session.account = { ...runtime.snapshot.managed.session.account! }
  expect(setup.storeId).toBe('shop-a')
  expect(setup.onboardingPhase).toBe('login')
})
it('软件账号变化并重新打开后，继续到本店原设置步骤，不恢复旧账号的学习任务', () => {
  const { runtime, setup } = fixture()
  setup.queueAfterLogin('shop-a')
  setup.onboardingPhase = 'settings'
  setup.step = 3
  setup.onboarding.jobId = 'old-collect'
  setup.onboarding.submissionUnknown = true
  setup.dismiss()
  runtime.snapshot.managed.session.account = {
    userId: 2,
    displayName: 'B',
    trial: { limit: 0, used: 0, reserved: 0, remaining: 0, expiresAt: 0 },
  }
  expect(setup.hasPendingOnboarding('shop-a')).toBe(true)
  setup.resumeOnboarding('shop-a')
  expect(setup.onboardingPhase).toBe('settings')
  expect(setup.step).toBe(3)
  expect(setup.onboarding.jobId).toBe('')
  expect(setup.onboarding.submissionUnknown).toBe(false)
})

it('旧记录里已有导入进度时，软件账号下重建的登录记录不会覆盖该进度', () => {
  const { runtime, setup } = fixture()
  const { active } = runtime.snapshot.managed
  const legacyKey = (account: number | null) =>
    'shop-onboarding:' +
    JSON.stringify([runtime.snapshot.workspaceId, active.mode, active.apiOrigin, account, 'shop-a'])
  localStorage.setItem(
    legacyKey(null).replace('workspace-a', 'previous-launch'),
    JSON.stringify({ phase: 'import', jobId: 'old-collect' }),
  )
  runtime.snapshot.managed.session.account = {
    userId: 2,
    displayName: 'B',
    trial: { limit: 0, used: 0, reserved: 0, remaining: 0, expiresAt: 0 },
  }
  localStorage.setItem(legacyKey(2), JSON.stringify({ phase: 'login' }))
  expect(setup.hasPendingOnboarding('shop-a')).toBe(true)
  setup.resumeOnboarding('shop-a')
  expect(setup.onboardingPhase).toBe('import')
  expect(setup.onboarding.jobId).toBe('')
  runtime.snapshot.managed.session.account = null
  const refresh = vi.spyOn(setup.onboarding, 'refreshJob').mockResolvedValue()
  setup.resumeOnboarding('shop-a')
  expect(setup.onboarding.jobId).toBe('old-collect')
  expect(refresh).toHaveBeenCalledOnce()
  setup.onboardingPhase = 'complete'
  setup.finish()
  expect(setup.hasPendingOnboarding('shop-a')).toBe(false)
})
it('客户端重开可恢复尚未登录、确认信息和完成状态', () => {
  const { setup } = fixture()
  setup.queueAfterLogin('shop-a')
  function reopen(workspaceId: string) {
    setActivePinia(createPinia())
    const next = fixture()
    next.runtime.snapshot.workspaceId = workspaceId
    return next.setup
  }
  const afterLoginRestart = reopen('new-runtime-a')
  expect(afterLoginRestart.hasPendingOnboarding('shop-a')).toBe(true)
  afterLoginRestart.resumeOnboarding('shop-a')
  expect(afterLoginRestart.onboardingPhase).toBe('login')
  afterLoginRestart.onboardingPhase = 'settings'
  afterLoginRestart.step = 5
  const afterSettingsRestart = reopen('new-runtime-b')
  afterSettingsRestart.resumeOnboarding('shop-a')
  expect(afterSettingsRestart.onboardingPhase).toBe('settings')
  expect(afterSettingsRestart.step).toBe(5)
  expect(afterSettingsRestart.onboardingIndex).toBe(7)
  afterSettingsRestart.onboardingPhase = 'complete'
  expect(reopen('new-runtime-c').hasPendingOnboarding('shop-a')).toBe(false)
})

it('已完成店铺重开基础设置和切换步骤不会重新显示未完成引导', () => {
  const { runtime, setup } = fixture()
  runtime.snapshot.stores[0]!.runtime = { open: true, online: true, authenticated: true }
  setup.queueAfterLogin('shop-a')
  setup.onboardingPhase = 'complete'
  setup.finish()
  setup.openBasicSettings('shop-a')
  expect(setup.onboardingPhase).toBe('import')
  expect(setup.hasPendingOnboarding('shop-a')).toBe(false)
  setup.dismiss()
  expect(setup.hasPendingOnboarding('shop-a')).toBe(false)
})

it('没有旧记录的待识别店铺仍从登录开始，并显示继续入口', () => {
  const { runtime, setup } = fixture()
  runtime.snapshot.stores[0]!.storeName = ''
  expect(setup.hasPendingOnboarding('shop-a')).toBe(true)
  setup.resumeOnboarding('shop-a')
  expect(setup.onboardingPhase).toBe('login')
})

it('点击我已登录仍未认证时不得进入导入，切店后的登录结果不得推进旧流程', async () => {
  const { runtime, setup } = fixture()
  const run = vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  setup.queueAfterLogin('shop-a')
  await setup.confirmLogin()
  expect(setup.onboardingPhase).toBe('login')
  expect(setup.error).toContain('尚未确认登录')
  let finish!: () => void
  run.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ status: 'ok', message: '', data: {} })
      }),
  )
  const pending = setup.confirmLogin()
  runtime.snapshot.stores.push({ ...runtime.snapshot.stores[0]!, id: 'shop-b', storeName: 'B' })
  setup.open('shop-b')
  finish()
  await pending
  expect(setup.storeId).toBe('shop-b')
  expect(setup.onboardingPhase).toBeNull()
  expect(setup.pending).toBe(false)
})
it.each(['workspace', 'removed-store', 'missing-store'] as const)(
  '配置页可返回，但 %s 变化后不保留旧店铺',
  async (change) => {
    const { runtime, setup } = fixture()
    const run = vi.spyOn(runtime, 'run')
    setup.open('shop-a')
    setup.pauseForConfiguration()
    expect(setup.visible).toBe(false)
    expect(setup.returnAvailable).toBe(true)
    setup.resume()
    expect(setup.visible).toBe(true)
    if (change === 'workspace') runtime.snapshot.workspaceId = 'workspace-b'
    else if (change === 'removed-store') runtime.snapshot.stores = []
    else setup.open('missing')
    await nextTick()
    expect(setup.storeId).toBe('')
    expect(setup.visible).toBe(false)
    expect(run).not.toHaveBeenCalled()
  },
)
it('登录期间隐藏引导，真实在线后继续，不自动开启AI', async () => {
  const { runtime, setup } = fixture()
  vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  setup.open('shop-a')
  await setup.connect(async () => {})
  expect(setup.visible).toBe(false)
  expect(setup.awaitingLogin).toBe(true)
  expect(runtime.platformStoreId).toBe('shop-a')
  runtime.snapshot.stores[0]!.runtime.online = true
  runtime.snapshot.stores[0]!.runtime.authenticated = true
  await nextTick()
  expect(setup.visible).toBe(true)
  expect(setup.step).toBe(0)
})
it('新店登录须用户确认并重新核验，自动检测不得跳步', async () => {
  const { runtime, setup } = fixture()
  vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  setup.queueAfterLogin('shop-a')
  expect(setup.visible).toBe(false)
  runtime.snapshot.stores[0]!.runtime.open = true
  runtime.snapshot.stores[0]!.runtime.online = true
  await nextTick()
  expect(setup.visible).toBe(false)
  runtime.snapshot.stores[0]!.runtime.authenticated = false
  await nextTick()
  expect(setup.visible).toBe(false)
  runtime.snapshot.stores[0]!.runtime.authenticated = true
  await nextTick()
  expect(setup.visible).toBe(false)
  expect(setup.onboardingPhase).toBe('login')
  await setup.confirmLogin()
  expect(setup.visible).toBe(true)
  expect(setup.onboardingPhase).toBe('import')
  expect(setup.awaitingLogin).toBe(false)
  setup.dismiss()
  runtime.snapshot.stores[0]!.runtime.online = false
  runtime.snapshot.stores[0]!.runtime.online = true
  await nextTick()
  expect(setup.visible).toBe(false)
})
it('登录失败恢复引导，切工作区后的迟到结果不得呈现旧店铺', async () => {
  const { runtime, setup } = fixture()
  const run = vi.spyOn(runtime, 'run').mockRejectedValue(new Error('登录失败'))
  setup.open('shop-a')
  await setup.connect(async () => {})
  expect(setup.visible).toBe(true)
  expect(setup.error).toContain('登录失败')
  let complete!: () => void
  run.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = () => resolve({ status: 'ok', message: '', data: {} })
      }),
  )
  const job = setup.connect(async () => {})
  runtime.snapshot.workspaceId = 'workspace-b'
  await nextTick()
  complete()
  await job
  expect(runtime.platformStoreId).toBe('')
  expect(setup.visible).toBe(false)
})

it('商品知识进入真实配置页，AI训练打开知识库训练场且移除旧模型设置入口', async () => {
  const { setup, runtime } = fixture()
  runtime.snapshot.stores[0]!.runtime.online = true
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['/', '/shop/manage', '/settings'].map((path) => ({
      path,
      component: { template: '<div />' },
    })),
  })
  await router.push('/')
  setup.open('shop-a')
  setup.step = 5
  setup.saved = true
  const wrapper = mount(ShopSetupGuide, {
    global: {
      plugins: [ElementPlus, router],
      stubs: {
        ElDialog: { template: '<div><slot name="header" /><slot /><slot name="footer" /></div>' },
      },
    },
  })
  await wrapper
    .findAll('button')
    .find((button) => button.text().includes('商品知识'))!
    .trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.query.panel).toBe('goods')
  expect(runtime.selectedStoreId).toBe('shop-a')
  expect(setup.returnAvailable).toBe(true)
  await wrapper.find('button.shop-setup-resume').trigger('click')
  await flushPromises()
  expect(setup.visible).toBe(true)
  expect(setup.step).toBe(5)
  expect(wrapper.text()).not.toContain('模型连接设置')
  await wrapper
    .findAll('button')
    .find((button) => button.text().includes('AI训练场'))!
    .trigger('click')
  await flushPromises()
  expect(knowledge.open).toHaveBeenCalledWith('shop-a', { tab: 'training' })
  expect(router.currentRoute.value.query.panel).not.toBe('training')
  setup.resume()
  await flushPromises()
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '继续知识库配置')!
    .trigger('click')
  await flushPromises()
  expect(knowledge.open).toHaveBeenLastCalledWith('shop-a', { tab: 'products' })
  expect(setup.visible).toBe(false)
  expect(setup.saved).toBe(true)
  expect(runtime.snapshot.stores[0]?.aiEnabled).toBe(false)
  wrapper.unmount()
})

it('连接A期间切到B后迟到结果和在线事件不会抢回店铺', async () => {
  const { runtime, setup } = fixture()
  runtime.snapshot.stores.push({
    id: 'shop-b',
    storeName: '店铺B',
    platform: 'pdd-web',
    group: '',
    aiEnabled: false,
    runtime: { open: false, online: false },
  })
  let complete!: () => void
  vi.spyOn(runtime, 'run').mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = () => resolve({ status: 'ok', message: '', data: {} })
      }),
  )
  setup.open('shop-a')
  const navigate = vi.fn(async () => {})
  const job = setup.connect(navigate)
  runtime.selectedStoreId = 'shop-b'
  runtime.platformStoreId = 'shop-b'
  complete()
  await job
  runtime.snapshot.stores[0]!.runtime.online = true
  await nextTick()
  expect(navigate).not.toHaveBeenCalled()
  expect(runtime.platformStoreId).toBe('shop-b')
  expect(setup.visible).toBe(false)
  expect(setup.awaitingLogin).toBe(false)
  expect(setup.pending).toBe(false)
  expect(setup.storeId).toBe('')
})

it('整页向导进入配置页保留继续入口，用户退出后结束引导', async () => {
  const { runtime, setup } = fixture()
  runtime.snapshot.stores[0]!.runtime.online = true
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['/', '/shop/manage'].map((path) => ({ path, component: { template: '<div />' } })),
  })
  await router.push('/')
  setup.open('shop-a')
  setup.step = 5
  setup.saved = true
  const wrapper = mount(ShopSetupGuide, {
    attachTo: document.body,
    global: { plugins: [ElementPlus, router], stubs: { transition: false } },
  })
  await flushPromises()
  const button = Array.from(document.body.querySelectorAll('button')).find((item) =>
    item.textContent?.includes('商品知识'),
  )
  expect(button).toBeDefined()
  button!.click()
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 150))
  await flushPromises()
  expect(router.currentRoute.value.query.panel).toBe('goods')
  expect(setup.returnAvailable).toBe(true)
  expect(wrapper.find('.shop-setup-resume').exists()).toBe(true)
  await wrapper.find('.shop-setup-resume').trigger('click')
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 100))
  document.body.querySelector<HTMLButtonElement>('[data-dismiss]')!.click()
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 150))
  await flushPromises()
  expect(setup.storeId).toBe('')
  expect(setup.returnAvailable).toBe(false)
  wrapper.unmount()
})

isolatePlatformCases()

enableAutoUnmount(disposePlatformView)
