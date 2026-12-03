import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import { useRuntimeStore } from '../src/shared/state/runtime'

beforeEach(() => localStorage.clear())

const workspaceId = '00000000-0000-4000-8000-000000000001'
function fixture(platform: string) {
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.available = true
  runtime.onboardingSupported = true
  runtime.snapshot.workspaceId = workspaceId
  runtime.snapshot.stores = [
    {
      id: 'shop-a',
      storeName: '模拟验收店',
      platform,
      group: '',
      aiEnabled: false,
      sendMode: 'review',
      runtime: { open: false, online: false, authenticated: null },
    },
  ]
  const setup = useShopSetupStore()
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    if (command.action === 'open-store') {
      runtime.snapshot.stores[0]!.runtime = { open: true, online: true, authenticated: null }
    }
    return { status: 'ok', message: '', data: {} }
  })
  return { runtime, setup, run }
}

it('本机模拟店点击后进入正常登录引导，打开模拟通道即可继续导入', async () => {
  const { runtime, setup, run } = fixture('sim-local')
  runtime.selectedStoreId = 'shop-a'
  setup.queueAfterLogin('shop-a')
  expect(setup.onboardingPhase).toBe('login')
  await setup.confirmLogin()
  expect(run).toHaveBeenLastCalledWith({ action: 'open-store', storeId: 'shop-a' })
  expect(setup.onboardingPhase).toBe('import')
  expect(runtime.snapshot.stores[0]!.runtime.authenticated).toBeNull()
})

it('真实平台仍要求实际认证，不因打开页面就通过', async () => {
  const { runtime, setup } = fixture('pdd-web')
  runtime.selectedStoreId = 'shop-a'
  setup.queueAfterLogin('shop-a')
  await setup.confirmLogin()
  expect(setup.onboardingPhase).toBe('login')
  expect(setup.error).toContain('尚未确认登录')
})
