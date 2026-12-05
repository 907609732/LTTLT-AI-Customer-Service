import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { deferredKnowledgeResult } from './helpers/knowledge-harness'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import InitialProductLearning from '../src/modules/shops/components/InitialProductLearning.vue'
const api = vi.hoisted(() => ({ query: vi.fn(), open: vi.fn() }))
vi.mock('../src/modules/knowledge', () => ({
  createKnowledgeClient: () => ({ query: api.query }),
  openKnowledgeManager: api.open,
}))
enableAutoUnmount(afterEach)
beforeEach(() => {
  api.query.mockReset()
  api.open.mockReset()
})
afterEach(() => vi.useRealTimers())
it('读取页面不读取或展示学习任务，入库后引导至独立商品页', async () => {
  api.query.mockClear().mockResolvedValue({ total: 1, items: [{ binding: { storeId: 'a' } }] })
  const view = mount(InitialProductLearning, {
    props: { storeId: 'a', workspaceId: 'w', collectionOnly: true },
    slots: { default: '开始读取', continue: '继续设置' },
  })
  await flushPromises()
  expect(api.query.mock.calls.every(([input]) => input.type === 'products')).toBe(true)
  expect(view.text()).toContain('读取商品')
  expect(view.text()).toContain('商品资料已入库')
  expect(view.text()).not.toContain('已完成初次学习')
  await view.get('button').trigger('click')
  expect(view.emitted('open-products')).toHaveLength(1)
  view.unmount()
})
it('只用本店成功的学习记录替换初次学习入口，并打开本店商品页', async () => {
  api.query.mockResolvedValue({
    total: 1,
    items: [{ storeId: 'a', kind: 'learn', status: 'succeeded' }],
  })
  const view = mount(InitialProductLearning, {
    props: { storeId: 'a', workspaceId: 'w' },
    slots: { default: '开始读取' },
  })
  await flushPromises()
  expect(view.text()).toContain('已完成初次学习，请到知识库训练商品。')
  await view.get('button').trigger('click')
  expect(api.open).toHaveBeenCalledWith('a', { tab: 'products' })
  await view.setProps({ storeId: 'b' })
  await flushPromises()
  expect(view.text()).toBe('开始读取')
  view.unmount()
})

it('再次打开时从本店知识库恢复入库状态，保留继续设置入口', async () => {
  api.query.mockImplementation(async ({ type }) =>
    type === 'jobs'
      ? { total: 0, items: [] }
      : { total: 6, items: [{ binding: { storeId: 'a' } }] },
  )
  const view = mount(InitialProductLearning, {
    props: { storeId: 'a', workspaceId: 'w' },
    slots: { default: '开始读取', continue: '继续设置' },
  })
  await flushPromises()
  expect(view.text()).toContain('商品资料已入库')
  expect(view.text()).toContain('继续设置')
  expect(view.text()).not.toContain('开始读取')
  view.unmount()
})

it('离开后返回优先显示本店运行任务，随任务刷新至完成', async () => {
  vi.useFakeTimers()
  const running = {
    storeId: 'a',
    kind: 'learn',
    status: 'running',
    progress: { completed: 37, total: 55 },
  }
  const done = { ...running, status: 'succeeded' }
  api.query
    .mockResolvedValueOnce({ total: 2, items: [done, running] })
    .mockResolvedValueOnce({ total: 1, items: [done] })
  const view = mount(InitialProductLearning, {
    props: { storeId: 'a', workspaceId: 'w', catalogState: 'imported' },
  })
  try {
    await flushPromises()
    expect(view.text()).toContain('37 / 55 资料步数')
    expect(view.find('.check').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(1500)
    expect(view.text()).toContain('已完成初次学习')
  } finally {
    view.unmount()
    vi.useRealTimers()
  }
})

it('切店后旧商品查询完成不能把其他店标记为已导入', async () => {
  const first = deferredKnowledgeResult<{
    total: number
    items: { binding: { storeId: string } }[]
  }>()
  api.query.mockImplementation(({ page }) =>
    page.storeId === 'a' ? first.promise : Promise.resolve({ total: 0, items: [] }),
  )
  const view = mount(InitialProductLearning, {
    props: { workspaceId: 'w', storeId: 'a', collectionOnly: true },
    slots: { default: '开始读取' },
  })
  await view.setProps({ storeId: 'b' })
  await flushPromises()
  expect(view.text()).toBe('开始读取')
  first.resolve({ total: 1, items: [{ binding: { storeId: 'a' } }] })
  await flushPromises()
  expect(view.text()).toBe('开始读取')
  expect(api.open).not.toHaveBeenCalled()
  expect(view.emitted('open-products')).toBeUndefined()
})
