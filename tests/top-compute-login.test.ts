import { expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, reactive, ref } from 'vue'
import TopComputeCapsule from '../src/app/components/TopComputeCapsule.vue'

const session = reactive({ status: 'signed_out' })
vi.mock('@/shared/state/runtime', () => ({
  useRuntimeStore: () => ({ snapshot: { managed: { session } } }),
}))
vi.mock('@/app/sidebar-footer', () => ({
  useSidebarBalance: () => ref({ state: 'local', label: '本机 Key', balance: null }),
}))

it('未登录点击打开登录，登录后点击查看额度，退出时收起明细', async () => {
  const wrapper = mount(TopComputeCapsule, { global: { stubs: { ElIcon: true } } })
  const trigger = wrapper.get('button')
  expect(trigger.text()).toBe('未登录')
  await trigger.trigger('click')
  expect(wrapper.emitted('login')).toHaveLength(1)
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  session.status = 'signed_in'
  await nextTick()
  await trigger.trigger('click')
  expect(wrapper.get('[role="dialog"]').text()).toContain('算力明细')
  session.status = 'signed_out'
  await nextTick()
  expect(trigger.text()).toBe('未登录')
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  wrapper.unmount()
})
