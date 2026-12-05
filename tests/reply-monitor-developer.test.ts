import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import RuntimeLogsView from '../src/modules/auxiliary/components/RuntimeLogsView.vue'
import ReplyMonitorView from '../src/modules/auxiliary/components/ReplyMonitorView.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import type { DesktopApi } from '../src/shared/contracts/desktop'

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  delete window.yunduoDesktop
})
it('高级日志中 GM 的 Enter 只执行命令，不触发回复批准', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const runtime = useRuntimeStore()
  runtime.snapshot.workspaceId = '00000000-0000-4000-8000-000000000001'
  runtime.snapshot.stores = [
    {
      id: 'shop',
      storeName: '测试店',
      platform: 'pdd-web',
      group: '',
      aiEnabled: true,
      sendMode: 'review',
      runtime: { open: true, online: true },
    },
  ]
  runtime.snapshot.review.replies = [
    {
      id: 'reply',
      at: 1,
      storeId: 'shop',
      storeName: '测试店',
      uid: 'buyer',
      buyerName: '测试顾客',
      text: '这是待确认的回复',
      traceId: '',
      status: 'pending',
      reason: '等待用户确认',
    },
  ]
  const gm = vi.fn(async () => ({ ok: true, text: 'help output' }))
  window.yunduoDesktop = {
    isElectron: true,
    developerDebug: {
      gm,
      ptyConnect: vi.fn(),
      ptyWrite: vi.fn(),
      ptyResize: vi.fn(),
      ptyDisconnect: vi.fn(),
      onPtyData: () => () => {},
      onPtyExit: () => () => {},
    },
  } as unknown as DesktopApi
  const run = vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  const monitor = mount(ReplyMonitorView, { global: { plugins: [pinia] } })
  wrappers.push(monitor)
  expect(monitor.find('[data-action="developer-toggle"]').exists()).toBe(false)
  expect(monitor.find('[data-action="logs"]').exists()).toBe(true)
  const wrapper = mount(RuntimeLogsView, { global: { plugins: [pinia, ElementPlus] } })
  wrappers.push(wrapper)
  await wrapper.get('#tab-commands').trigger('click')
  await vi.dynamicImportSettled()
  await flushPromises()
  const input = wrapper.get('[data-gm-input]')
  await input.setValue('help')
  await input.trigger('keydown', { key: 'Enter' })
  await flushPromises()
  expect(gm).toHaveBeenLastCalledWith({
    workspaceId: runtime.snapshot.workspaceId,
    storeId: 'shop',
    input: 'help',
  })
  expect(run).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('help output')
  expect(wrapper.find('[data-gm-sim-tools]').exists()).toBe(true)
  await wrapper.get('[data-gm-sim-create]').trigger('click')
  await flushPromises()
  expect(gm).toHaveBeenLastCalledWith({
    workspaceId: runtime.snapshot.workspaceId,
    storeId: 'shop',
    input: 'onboarding create pdd-web normal',
  })
  await wrapper.get('[data-gm-sim-export]').trigger('click')
  await flushPromises()
  expect(gm).toHaveBeenLastCalledWith({
    workspaceId: runtime.snapshot.workspaceId,
    storeId: 'shop',
    input: 'onboarding export json',
  })
  runtime.snapshot.stores.push({
    id: 'sim-new',
    storeName: '模拟验收店',
    platform: 'sim-local',
    group: '',
    aiEnabled: false,
    sendMode: 'review',
    runtime: { open: false, online: false },
  })
  await flushPromises()
  expect((wrapper.get('[data-gm-store]').element as HTMLSelectElement).value).toBe('sim-new')
  await monitor.get('[data-action="approve"]').trigger('click')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith({
    action: 'review-reply',
    values: { id: 'reply', approve: true },
  })
})

it('高级日志没有源码权限时不显示 GM / CMD', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const wrapper = mount(RuntimeLogsView, { global: { plugins: [pinia, ElementPlus] } })
  wrappers.push(wrapper)
  expect(wrapper.find('#tab-commands').exists()).toBe(false)
  expect(wrapper.find('[data-gm-store]').exists()).toBe(false)
  expect(wrapper.find('[data-gm-input]').exists()).toBe(false)
})

// Unmount even when an assertion fails, releasing watchers and polling timers.
enableAutoUnmount(afterEach)
