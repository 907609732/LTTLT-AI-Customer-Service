import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ShopHomePanel from '../src/modules/shops/components/ShopHomePanel.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'

const mockDesktop = vi.hoisted(() => ({
  isElectron: true,
  openAssist: vi.fn(async () => {}),
}))

vi.mock('../src/shared/platform/files', () => ({ downloadText: vi.fn() }))
vi.mock('../src/shared/platform/desktop', () => ({ getDesktop: () => mockDesktop }))

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})
async function fixture(available = true) {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.available = available
  runtime.snapshot.workspaceId = available ? 'one' : ''
  runtime.snapshot.stores = [
    {
      id: 'a',
      storeName: '真实店铺',
      platform: 'pdd-web',
      group: '',
      aiEnabled: false,
      runtime: { online: false, open: false },
    },
  ]
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '', data: { packs: [], revision: 0 } })
  const refresh = vi.spyOn(runtime, 'refresh').mockResolvedValue()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.push('/shop/manage?panel=home')
  const wrapper = mount(ShopHomePanel, { global: { plugins: [router] } })
  await flushPromises()
  return { runtime, run, refresh, router, wrapper }
}
it('ends with reception analytics and keeps period selection and refresh available', async () => {
  const { wrapper, refresh, run } = await fixture()
  for (const label of [
    'AI 已开启',
    '意图包覆盖',
    '套餐余量',
    '待回积压店铺',
    '风险待办',
    '平台订单',
    '导出全店汇总',
    '辅助中心',
  ])
    expect(wrapper.text()).not.toContain(label)
  expect(wrapper.text()).toContain('热门商品')
  await wrapper.get('[data-period="week"]').trigger('click')
  expect(wrapper.get('[data-period="week"]').attributes('aria-pressed')).toBe('true')
  await wrapper.get('[data-action="refresh"]').trigger('click')
  expect(refresh).toHaveBeenCalledOnce()
  expect(run).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('shows AI, human, and unknown shares for the selected shop and period', async () => {
  const { wrapper, runtime } = await fixture()
  const ts = Date.now() - 1000
  runtime.snapshot.stores.push({ ...runtime.snapshot.stores[0], id: 'b', storeName: '乙店' })
  runtime.snapshot.conversations = ['a', 'b'].map((storeId) => ({
    storeId,
    uid: 'same',
    name: '',
    status: 'replied',
    messages:
      storeId === 'a'
        ? [
            { from: 'seller', content: '', ts, replySource: 'ai' },
            { from: 'seller', content: '', ts },
          ]
        : [{ from: 'seller', content: '', ts, replySource: 'human' }],
  }))
  await flushPromises()
  const composition = () => wrapper.get('.analytics .charts article:last-child').text()
  expect(composition()).toContain('33.3%')
  await wrapper.get('select[aria-label="分析店铺"]').setValue('a')
  expect(composition()).toMatch(/AI 回复\s*1 条 · 50%/)
  expect(composition()).toMatch(/未知来源\s*1 条 · 50%/)
  await wrapper.get('[data-period="yesterday"]').trigger('click')
  expect(composition()).toContain('本期暂无客服回复')
  wrapper.unmount()
})
it('renders per-store median, nearest-rank P90 and mutually exclusive first-response bins', async () => {
  const { wrapper, runtime } = await fixture()
  const now = Date.now(),
    first = now - 3600000
  runtime.snapshot.stores.push({ ...runtime.snapshot.stores[0], id: 'b', storeName: '乙店' })
  runtime.snapshot.firstResponses = [10000, 30000, 60000, 300000, 300001]
    .map((ms) => ({ storeId: 'a', first, reply: first + ms }))
    .concat([{ storeId: 'b', first, reply: first + 1000 }])
  await wrapper.get('[data-period="week"]').trigger('click')
  await wrapper.get('select[aria-label="分析店铺"]').setValue('a')
  expect(
    wrapper
      .get('.response-bars')
      .findAll('strong')
      .map((e) => e.text()),
  ).toEqual(['1', '1', '1', '1', '1'])
  expect(wrapper.text()).toContain('中位 60 秒 · 90% 在 301 秒内回复 · 5 个有效样本')
  await wrapper.get('select[aria-label="分析店铺"]').setValue('b')
  expect(wrapper.text()).toContain('中位 1 秒 · 90% 在 1 秒内回复 · 1 个有效样本')
  wrapper.unmount()
})
it('filters handoff cohorts by entry time and shop while keeping pending live', async () => {
  const { wrapper, runtime } = await fixture()
  const t = Date.now() - 60000
  runtime.snapshot.handoffTimes = [
    { storeId: 'a', entered: t, accepted: t + 10000 },
    { storeId: 'a', entered: t, accepted: null },
    { storeId: 'a', entered: t, accepted: t + 30000 },
    { storeId: 'other', entered: t, accepted: t + 50000 },
  ]
  runtime.snapshot.conversations = [
    { storeId: 'a', uid: '1', status: 'handoff', messages: [], name: '' },
    { storeId: 'a', uid: '2', status: 'handoff', handoffAcceptedAt: t, messages: [], name: '' },
  ]
  await wrapper.get('[data-period="week"]').trigger('click')
  const metrics = () =>
    wrapper
      .get('.handoff-stats')
      .findAll('b')
      .map((el) => el.text())
  expect(metrics()).toEqual(['3', '20 秒', '1'])
  runtime.snapshot.handoffTimes = []
  await flushPromises()
  expect(metrics()).toEqual(['0', '—', '1'])
  wrapper.unmount()
})
