import { afterEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import ShopOpsPanel from '../src/modules/reception/components/ShopOpsPanel.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import type { BackendResult } from '../src/shared/contracts/backend'

vi.mock('../src/shared/platform/desktop', () => ({ getDesktop: () => ({ isElectron: false }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.restoreAllMocks()
})
async function fixture() {
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.snapshot.workspaceId = 'keyword-races'
  runtime.available = true
  runtime.snapshot.receptionKeywordsByStore['test-store'] = {
    keywords: [],
    manualKeywords: ['A'],
    manualEnabled: true,
    handoffEnabled: true,
  }
  const wrapper = mount(ShopOpsPanel, {
    props: { storeId: 'test-store', viewKey: 'transfer', embedded: true },
    global: { plugins: [ElementPlus] },
  })
  wrappers.push(wrapper)
  await flushPromises()
  const resolvers: ((result: BackendResult) => void)[] = []
  const run = vi.spyOn(runtime, 'run').mockImplementation(
    (command) =>
      new Promise((resolve) =>
        resolvers.push((result) => {
          if (result.status === 'ok')
            runtime.snapshot.receptionKeywordsByStore[command.storeId!] = command.values!
              .next as (typeof runtime.snapshot.receptionKeywordsByStore)[string]
          resolve(result)
        }),
      ),
  )
  return { wrapper, run, resolvers, runtime }
}
const ok = (): BackendResult => ({ status: 'ok', message: '保存成功', data: {} })
it('saving B then blurring reverted A persists the latest A after B completes', async () => {
  const { wrapper, run, resolvers } = await fixture()
  const input = wrapper.get('textarea[aria-label="客服接管关键词"]')
  await input.setValue('B')
  await input.trigger('blur')
  await input.setValue('A')
  await input.trigger('blur')
  expect(run).toHaveBeenCalledTimes(1)
  resolvers.shift()!(ok())
  await flushPromises()
  expect(run).toHaveBeenCalledTimes(2)
  expect(run.mock.calls[1]![0].values).toMatchObject({
    next: { manualKeywords: ['A'] },
    expected: { manualKeywords: ['B'] },
  })
  resolvers.shift()!(ok())
  await flushPromises()
})
it('rapid off then on persists the final on after the off request completes', async () => {
  const { wrapper, run, resolvers } = await fixture()
  const control = wrapper
    .findAllComponents({ name: 'ElSwitch' })
    .find((item) => item.classes().includes('keyword-switch-handoff'))!
  control.vm.$emit('update:modelValue', false)
  control.vm.$emit('change', false)
  await flushPromises()
  control.vm.$emit('update:modelValue', true)
  control.vm.$emit('change', true)
  await flushPromises()
  expect(run).toHaveBeenCalledTimes(1)
  resolvers.shift()!(ok())
  await flushPromises()
  expect(run).toHaveBeenCalledTimes(2)
  expect(run.mock.calls[1]![0].values).toMatchObject({
    next: { handoffEnabled: true },
    expected: { handoffEnabled: false },
  })
  resolvers.shift()!(ok())
  await flushPromises()
})
it('late result after store change cannot replace the next shop or hold its busy flag', async () => {
  const { wrapper, runtime, run, resolvers } = await fixture()
  runtime.snapshot.receptionKeywordsByStore['second'] = {
    keywords: [],
    manualKeywords: ['B'],
    handoffEnabled: true,
    manualEnabled: true,
  }
  const input = wrapper.get('textarea[aria-label="客服接管关键词"]')
  await input.setValue('first only')
  await input.trigger('blur')
  await wrapper.setProps({ storeId: 'second' })
  resolvers.shift()!(ok())
  await flushPromises()
  expect(run.mock.calls[0]![0].storeId).toBe('test-store')
  expect(runtime.snapshot.receptionKeywordsByStore.second.manualKeywords).toEqual(['B'])
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('B')
  expect(wrapper.emitted('busy')?.at(-1)).toEqual([false])
})
