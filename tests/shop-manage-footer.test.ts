import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ElementPlus from 'element-plus'
import ShopManageView from '../src/app/layouts/ShopManageView.vue'
import SidebarFooter from '../src/app/components/SidebarFooter.vue'
import ContactQrDialog from '../src/shared/ui/ContactQrDialog.vue'
import { LoginDialog } from '../src/modules/settings'
import { QuickReplyDialog } from '../src/modules/workbench'
import { useRuntimeStore } from '../src/shared/state/runtime'

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()))

async function fixture() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const runtime = useRuntimeStore()
  runtime.available = true
  runtime.snapshot.workspaceId = 'config-footer-workspace'
  const run = vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['/shop/manage', '/shop/recharge'].map((path) => ({
      path,
      component: { template: '<div />' },
    })),
  })
  await router.push('/shop/manage')
  const wrapper = mount(ShopManageView, {
    global: {
      plugins: [pinia, router, ElementPlus],
      stubs: { LoginDialog: true, ContactQrDialog: true, QuickReplyDialog: true },
    },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return { wrapper, runtime, run, router, footer: wrapper.getComponent(SidebarFooter) }
}

it('独立配置页的帮助和登录弹窗可用，监控沿用原命令且不执行支付或发送', async () => {
  const { wrapper, run, footer } = await fixture()
  footer.vm.$emit('contact')
  footer.vm.$emit('quick-reply')
  footer.vm.$emit('login')
  await flushPromises()
  expect(wrapper.getComponent(ContactQrDialog).props('modelValue')).toBe(true)
  expect(wrapper.getComponent(QuickReplyDialog).props('modelValue')).toBe(true)
  expect(wrapper.getComponent(LoginDialog).props('modelValue')).toBe(true)
  expect(run).not.toHaveBeenCalled()
  footer.vm.$emit('reply-monitor')
  await flushPromises()
  expect(run).toHaveBeenCalledTimes(1)
  expect(run).toHaveBeenCalledWith({ action: 'open-reply-monitor' })
})

it('登录账号额度随快照更新，充值按钮只进入原充值页', async () => {
  const { runtime, router, footer } = await fixture()
  runtime.snapshot.managed.active.mode = 'managed'
  runtime.snapshot.managed.session.status = 'signed_in'
  runtime.snapshot.managed.session.account = {
    userId: 'fixture',
    displayName: '合成账号',
    trial: { limit: 20000, used: 7655, reserved: 0, remaining: 12345, expiresAt: 0 },
  }
  await flushPromises()
  expect(footer.text()).toContain('12,345')
  const recharge = footer.get('[aria-label="充值算力"]')
  await recharge.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.path).toBe('/shop/recharge')
})
