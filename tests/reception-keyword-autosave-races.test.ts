import { enableAutoUnmount } from '@vue/test-utils'
import { afterEach as disposePlatformView } from 'vitest'
import { isolatePlatformCases } from './helpers/platform-isolation'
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
it('选择推荐词后取消不会写入，重新打开后可明确保存', async () => {
  const { wrapper, run, resolvers } = await fixture()
  await wrapper.get('.library-entry').trigger('click')
  await flushPromises()
  const dialog = wrapper.getComponent({ name: 'HandoffKeywordDialog' })
  const selectRecommendation = () => {
    const button = document.querySelector<HTMLButtonElement>('.manual-suggestions button')!
    expect(button.disabled).toBe(false)
    const phrase = button.textContent!.replace(/^＋/, '').trim()
    button.click()
    return phrase
  }
  const clickFooter = (text: string) => {
    const button = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.library-footer button'),
    ).find((el) => el.textContent?.trim() === text)!
    button.click()
  }
  selectRecommendation()
  clickFooter('取消')
  await flushPromises()
  expect(run).not.toHaveBeenCalled()
  await wrapper.get('.library-entry').trigger('click')
  expect(dialog.props('manualKeywords')).toEqual(['A'])
  const phrase = selectRecommendation()
  clickFooter('保存')
  await flushPromises()
  expect(run).toHaveBeenCalledTimes(1)
  expect(run.mock.calls[0]![0].values).toMatchObject({
    next: { manualKeywords: ['A', phrase] },
    expected: { manualKeywords: ['A'] },
  })
  resolvers.shift()!(ok())
  await flushPromises()
  expect(dialog.props('modelValue')).toBe(false)
})
it.each([
  { name: 'off-then-on', states: [false, true], final: true, writes: 2 },
  { name: 'off-on-off', states: [false, true, false], final: false, writes: 1 },
])(
  '$name serializes the final handoff intent without persisting obsolete intermediate values',
  async ({ states, final, writes }) => {
    const { wrapper, runtime, run, resolvers } = await fixture()
    const control = wrapper
      .findAllComponents({ name: 'ElSwitch' })
      .find((item) => item.classes().includes('keyword-switch-handoff'))!
    for (const state of states) {
      control.vm.$emit('update:modelValue', state)
      control.vm.$emit('change', state)
      await flushPromises()
    }
    expect(run).toHaveBeenCalledTimes(1)
    resolvers.shift()!(ok())
    await flushPromises()
    expect(run).toHaveBeenCalledTimes(writes)
    if (writes === 2) {
      expect(run.mock.calls[1]![0].values).toMatchObject({
        next: { handoffEnabled: true },
        expected: { handoffEnabled: false },
      })
      resolvers.shift()!(ok())
      await flushPromises()
    }
    expect(runtime.snapshot.receptionKeywordsByStore['test-store']?.handoffEnabled).toBe(final)
  },
)
it('late result after store change cannot replace the next shop or hold its busy flag', async () => {
  const { wrapper, runtime, run, resolvers } = await fixture()
  runtime.snapshot.receptionKeywordsByStore['second'] = {
    keywords: [],
    manualKeywords: ['B'],
    handoffEnabled: true,
    manualEnabled: true,
  }
  await wrapper.get('.library-entry').trigger('click')
  const dialog = wrapper.getComponent({ name: 'HandoffKeywordDialog' })
  dialog.vm.$emit('apply', dialog.props('groups'), ['first only'], true)
  await flushPromises()
  await wrapper.setProps({ storeId: 'second' })
  resolvers.shift()!(ok())
  await flushPromises()
  expect(run.mock.calls[0]![0].storeId).toBe('test-store')
  expect(runtime.snapshot.receptionKeywordsByStore.second.manualKeywords).toEqual(['B'])
  expect(wrapper.getComponent({ name: 'HandoffKeywordDialog' }).props('manualKeywords')).toEqual([
    'B',
  ])
  expect(wrapper.emitted('busy')?.at(-1)).toEqual([false])
})

isolatePlatformCases()

enableAutoUnmount(disposePlatformView)
