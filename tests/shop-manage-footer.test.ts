import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ElementPlus from 'element-plus'
import ShopManageView from '../src/app/layouts/ShopManageView.vue'
import SidebarFooter from '../src/app/components/SidebarFooter.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import type { ReplyReview } from '../src/shared/contracts/review'

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()))

const reply = (id: string, status: ReplyReview['status']): ReplyReview => ({
  id,
  at: 0,
  storeId: 'shop-a',
  storeName: '合成店铺',
  uid: 'buyer',
  buyerName: '买家',
  text: '',
  traceId: '',
  status,
  reason: '',
})

async function fixture() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const runtime = useRuntimeStore()
  runtime.snapshot.workspaceId = 'config-workspace'
  const run = vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/shop/manage', component: ShopManageView }],
  })
  await router.push('/shop/manage?panel=shops')
  const wrapper = mount(ShopManageView, {
    global: {
      plugins: [pinia, router, ElementPlus],
      stubs: { ShopsListPanel: true },
    },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return { wrapper, runtime, run }
}

it('配置中心共享帮助、更新和监控入口，账号与充值仍使用主顶栏', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.snapshot.review.replies = [
    reply('r1', 'pending'),
    reply('r2', 'pending'),
    reply('r3', 'sent'),
  ]
  await flushPromises()

  expect(wrapper.findComponent(SidebarFooter).exists()).toBe(true)
  expect(wrapper.text()).toContain('添加客服')
  expect(wrapper.text()).not.toContain('快捷回复')
  const monitor = wrapper.get('[aria-label="回复监控"]')
  expect(monitor.get('[aria-label="待确认回复数"]').text()).toBe('2')
  expect(wrapper.get('.app-version').text()).toMatch(/v\d+\.\d+\.\d+/)
  expect(wrapper.findComponent({ name: 'UpdateStatus' }).exists()).toBe(true)
})

it('旧回复监控保留忙碌禁用和真实失败提示', async () => {
  const busy = await fixture()
  busy.run.mockImplementationOnce(() => new Promise(() => {}))
  await busy.wrapper.get('[aria-label="回复监控"]').trigger('click')
  await flushPromises()
  expect(busy.wrapper.get('[aria-label="回复监控"]').attributes('disabled')).toBeDefined()
  expect(busy.run).toHaveBeenLastCalledWith({ action: 'open-reply-monitor' })

  const failed = await fixture()
  failed.run.mockRejectedValueOnce(Error('监控打开失败'))
  await failed.wrapper.get('[aria-label="回复监控"]').trigger('click')
  await flushPromises()
  expect(failed.wrapper.get('.monitor-error').text()).toContain('监控打开失败')
})
