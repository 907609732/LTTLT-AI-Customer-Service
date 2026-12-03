import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import ModelSourceSettings from '../src/modules/settings/components/ModelSourceSettings.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()))
async function fixture() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const runtime = useRuntimeStore()
  runtime.snapshot.modelIssue = {
    code: 'model_unavailable',
    message: '托管模型暂不可用，请联系管理员检查模型服务。',
    at: 123,
    requiresReview: false,
    context: { requestId: 'checked-failed-request' },
  }
  const run = vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  const wrapper = mount(ModelSourceSettings, { global: { plugins: [pinia, ElementPlus] } })
  wrappers.push(wrapper)
  await flushPromises()
  return { runtime, run, wrapper }
}
it('历史失败明确为上次请求暂停，保留请求号和明确核对后的清除门', async () => {
  const { wrapper, run } = await fixture()
  expect(wrapper.text()).toContain('上次托管请求失败')
  expect(wrapper.text()).toContain('请点击左下角「添加客服」，联系客服人员处理')
  expect(wrapper.text()).toContain('checked-failed-request')
  expect(wrapper.text()).not.toContain('托管模型暂不可用')
  expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  expect(run).not.toHaveBeenCalled()
  await wrapper.get('input[type="checkbox"]').setValue(true)
  await wrapper.get('button').trigger('click')
  expect(run).toHaveBeenCalledTimes(1)
  expect(run).toHaveBeenCalledWith({
    action: 'acknowledge-model-issue',
    values: { confirmed: true, code: 'model_unavailable', at: 123 },
  })
})
it('新的失败覆盖旧提示时必须重新核对，账号资格错误保持原始含义', async () => {
  const { wrapper, runtime } = await fixture()
  await wrapper.get('input[type="checkbox"]').setValue(true)
  runtime.snapshot.modelIssue = {
    code: 'trial_exhausted',
    message: '调用额度不足',
    at: 456,
    requiresReview: false,
  }
  await flushPromises()
  expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('当前账号的 AI 调用次数已用完')
  expect(wrapper.text()).toContain('请点击左下角「添加客服」，联系客服人员处理')
  expect(wrapper.text()).not.toContain('上次托管请求失败')
})
