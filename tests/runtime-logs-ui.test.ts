import { afterEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import { emptySnapshot } from '../src/shared/contracts/backend'
import { useRuntimeStore } from '../src/shared/state/runtime'
import RuntimeLogsView from '../src/modules/auxiliary/components/RuntimeLogsView.vue'
const desktop = vi.hoisted(() => ({
  isElectron: true,
  isAlwaysOnTop: vi.fn(),
  setAlwaysOnTop: vi.fn(),
  minimize: vi.fn(),
  close: vi.fn(),
}))
vi.mock('../src/shared/platform/desktop', () => ({ getDesktop: () => desktop }))
afterEach(() => vi.clearAllMocks())
async function setup() {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  })
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.available = true
  runtime.snapshot = emptySnapshot()
  runtime.snapshot.review.replies = [
    {
      id: 'pending',
      at: 1,
      storeId: 's',
      storeName: 'fixture',
      uid: 'u',
      buyerName: 'buyer',
      text: '等待核对',
      traceId: '',
      status: 'pending',
      reason: '',
    },
  ]
  runtime.snapshot.review.logs = [
    {
      id: 'log',
      at: 1,
      storeId: 's',
      storeName: 'fixture',
      uid: 'u',
      buyerName: 'buyer',
      kind: 'test',
      text: 'fixture log',
    },
  ]
  desktop.isAlwaysOnTop.mockResolvedValue(true)
  desktop.setAlwaysOnTop.mockImplementation(async (value) => value)
  const run = vi.spyOn(runtime, 'run').mockImplementation(async () => {
    runtime.snapshot.review.logs = []
    return { status: 'ok', message: '已清除日志；待确认保留', data: {} }
  })
  const view = mount(RuntimeLogsView, { global: { plugins: [ElementPlus] } })
  await flushPromises()
  return { view, runtime, run }
}
it('toggles the actual pin state and keeps the clear action separate from reply approval', async () => {
  const { view, runtime, run } = await setup()
  let pin = view.findAll('button').find((b) => b.text() === '取消置顶')!
  expect(pin.attributes('aria-pressed')).toBe('true')
  await pin.trigger('click')
  await flushPromises()
  expect(desktop.setAlwaysOnTop).toHaveBeenLastCalledWith(false)
  pin = view.findAll('button').find((b) => b.text() === '置顶')!
  expect(pin.attributes('aria-pressed')).toBe('false')
  await pin.trigger('click')
  await flushPromises()
  expect(desktop.setAlwaysOnTop).toHaveBeenLastCalledWith(true)
  await view
    .findAll('button')
    .find((b) => b.text() === '清除日志')!
    .trigger('click')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({ action: 'clear-runtime-logs' })
  expect(runtime.snapshot.review.replies[0]?.status).toBe('pending')
  expect(view.text()).toContain('待确认保留')
  expect(run.mock.calls.some(([input]) => input.action === 'review-reply')).toBe(false)
  view.unmount()
})
it('shows pre-submission model failures in AI context debugging', async () => {
  const { view, runtime } = await setup()
  runtime.snapshot.review.traces = [
    {
      id: 'trace',
      at: 1,
      startedAt: 1,
      purpose: 'reply',
      storeId: 's',
      storeName: 'fixture',
      uid: 'u',
      buyerName: 'buyer',
      model: 'fixture-vision',
      messages: '尚未构造正式模型 messages。',
      thread: '[{"from":"buyer","type":"image","content":"[图片]"}]',
      reply: '',
      error: 'vision_unavailable',
    },
  ]
  await flushPromises()
  await view.get('.el-tabs__item:nth-child(3)').trigger('click')
  await flushPromises()
  expect(view.text()).toContain('模型请求未提交')
  expect(view.text()).toContain('vision_unavailable')
  expect(view.text()).toContain('尚未构造正式模型 messages。')
  view.unmount()
})
it('shows pin failures without claiming the native state changed', async () => {
  const { view } = await setup()
  desktop.setAlwaysOnTop.mockRejectedValueOnce(Error('设置失败'))
  await view
    .findAll('button')
    .find((b) => b.text() === '取消置顶')!
    .trigger('click')
  await flushPromises()
  expect(view.text()).toContain('设置失败')
  expect(
    view
      .findAll('button')
      .find((b) => b.text() === '取消置顶')
      ?.attributes('aria-pressed'),
  ).toBe('true')
  view.unmount()
})

it('在商品工具续轮显示本店快照，旧记录及资料未取得的调用仍可展开', async () => {
  const { view, runtime } = await setup()
  runtime.snapshot.review.traces = [
    {
      id: 'product-tool',
      at: 5,
      purpose: 'reply',
      submittedAt: 2,
      storeId: 's',
      storeName: '验收店',
      uid: 'u',
      buyerName: 'buyer',
      model: 'fixture-model',
      messages: '[]',
      thread: '[]',
      reply: '',
      error: '',
      productRounds: [
        { round: 1, submittedAt: 2, wire: '首轮请求' },
        {
          round: 2,
          submittedAt: 4,
          wire: '实际续轮模型请求',
          productMaterials: [
            {
              callId: 'one',
              productId: 'p1',
              snapshot: { title: 'NFC 卡', revision: 1, body: '配送规则：港澳台不配送' },
            },
            { callId: 'two', productId: 'p2', snapshot: null },
          ],
        },
      ],
    },
  ]
  await view.get('.el-tabs__item:nth-child(3)').trigger('click')
  await flushPromises()
  const first = view.get('[data-tool-call-id="one"]')
  expect(first.text()).toContain('NFC 卡 v1')
  expect(first.text()).toContain('来源店铺 验收店（本店）')
  expect(first.text()).toContain('配送规则：港澳台不配送')
  expect(view.get('[data-tool-call-id="two"]').text()).toContain('本次未取得可展示的商品详情快照')
  expect(view.text()).toContain('首轮请求')
  expect(view.text()).toContain('实际续轮模型请求')
  view.unmount()
})

it('用紧凑状态显示买家消息，历史原因和商品链接原文按需展开', async () => {
  const { view, runtime } = await setup()
  const original = 'https://mobile.yangkeduo.com/goods.html?goods_id=748885844809&tracking=fixture'
  const base = runtime.snapshot.review.logs[0]!
  runtime.snapshot.review.logs = [
    {
      ...base,
      id: 'historical',
      kind: '买家消息',
      text: original,
      ai: {
        stage: 'unknown',
        submitted: null,
        code: 'historical_unknown',
        reason: '仅旧记录，无法还原调用。',
        updatedAt: 1,
      },
    },
    {
      ...base,
      id: 'confirmed',
      kind: '买家消息',
      text: '什么时候发货？',
      ai: {
        stage: 'confirming',
        submitted: true,
        code: 'awaiting_confirmation',
        reason: '等待你确认后才发送。',
        updatedAt: 2,
      },
    },
  ]
  await view.get('.el-tabs__item:nth-child(2)').trigger('click')
  const history = view.get('[data-log-id="historical"]')
  expect(history.text()).toContain('商品链接 · 748885844809')
  expect(history.text()).toContain('无记录')
  expect(history.text()).not.toContain('无法还原调用')
  expect(history.text()).not.toContain('tracking=fixture')
  expect(view.get('[data-log-id="confirmed"]').text()).toContain('待确认')
  await history.get('button').trigger('click')
  expect(history.text()).toContain(original)
  expect(history.text()).toContain('无法还原调用')
  view.unmount()
})
