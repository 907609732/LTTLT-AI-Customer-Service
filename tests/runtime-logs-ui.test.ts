import { afterEach, expect, it, vi } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import { emptySnapshot } from '../src/shared/contracts/backend'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { serializeLogRows } from '../src/modules/auxiliary/conversation-logs'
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
it('expands a skipped message with the previous send failure from that buyer', async () => {
  const { view, runtime } = await setup()
  const base = runtime.snapshot.review.logs[0]!
  runtime.snapshot.review.logs = [
    { ...base, id: 'gate', kind: '发送前复核取消', text: '发送前店铺连接状态为离线，未发送。' },
    { ...base, id: 'other', uid: 'other', kind: 'AI 失败', text: '其他买家的异常' },
    { ...base, id: 'failed', at: 2, kind: 'reply:failed', text: 'send_unconfirmed' },
    {
      ...base,
      id: 'skip',
      at: 3,
      kind: '买家消息',
      ai: {
        stage: 'skipped',
        code: 'suppressed_quality',
        reason: '请核对上次异常',
        submitted: false,
        updatedAt: 3,
      },
    },
  ]
  await view.get('.el-tabs__item:nth-child(2)').trigger('click')
  const entry = view.get('[data-log-id="skip"]')
  await entry.get('button').trigger('click')
  expect(entry.text()).toContain('发送前店铺连接状态为离线')
  expect(entry.text()).toContain('send_unconfirmed')
  expect(entry.text()).not.toContain('其他买家的异常')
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
  await view.get('#tab-logs').trigger('click')
  await view.get('[data-log-id^="trace-"] .message-details-button').trigger('click')
  await flushPromises()
  const record = view.get('.trace-card')
  expect(record.get('.trace-status').text()).toBe('请求未发出')
  expect(record.get('.trace-technical').attributes('open')).toBeUndefined()
  expect(record.get('.trace-technical').text()).toContain('模型请求未提交')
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
  await view.get('#tab-logs').trigger('click')
  await view.get('[data-log-id^="trace-"] .message-details-button').trigger('click')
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

it('按店铺和买家隔离同 ID 的会话，切换时只显示当前会话的完整时间线', async () => {
  const { view, runtime } = await setup()
  const fixture = runtime.snapshot.review.logs[0]!
  runtime.snapshot.review.logs = [
    { ...fixture, id: 'a1', storeId: 's1', storeName: '甲店', text: '甲店问句' },
    { ...fixture, id: 'a2', at: 2, storeId: 's1', storeName: '甲店', text: '甲店答案' },
    { ...fixture, id: 'b', at: 3, storeId: 's2', storeName: '乙店', text: '乙店问句' },
  ]
  await view.get('#tab-logs').trigger('click')
  const sessions = view.findAll('[data-log-session]')
  expect(sessions).toHaveLength(2)
  await sessions.find((row) => row.text().includes('甲店'))!.trigger('click')
  const timeline = view.get('[data-log-console]')
  expect(timeline.text()).toContain('甲店问句')
  expect(timeline.text()).toContain('甲店答案')
  expect(timeline.text()).not.toContain('乙店问句')
  expect(view.find('[data-jsonl-export]').exists()).toBe(true)
  await view.get('.logs-search input').setValue('甲店问句')
  expect(timeline.text()).toContain('甲店问句')
  expect(timeline.text()).not.toContain('甲店答案')

  const create = vi.fn((_data: Blob) => 'blob:fixture')
  const revoke = vi.fn()
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }),
  )
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  try {
    await view.get('[data-jsonl-export]').trigger('click')
    const file = create.mock.calls[0]![0]
    const serialized = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(file)
    })
    expect(
      serialized
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).id),
    ).toEqual(['a1'])
    expect(download).toHaveBeenCalledTimes(1)
    expect(download.mock.instances[0]).toHaveProperty('download', 'reception-logs.jsonl')
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    expect(revoke).toHaveBeenCalledWith('blob:fixture')
  } finally {
    download.mockRestore()
    vi.unstubAllGlobals()
    view.unmount()
  }
})

it('JSONL 每行可单独解析，保留消息换行和明确的 AI 状态', () => {
  const text = '第一行\n第二行'
  const output = serializeLogRows([
    {
      id: 'one',
      at: 1,
      storeId: 's',
      storeName: '测试店',
      uid: 'u',
      buyerName: '买家',
      kind: '买家消息',
      text,
      ai: {
        stage: 'confirming',
        code: 'awaiting_confirmation',
        submitted: true,
        reason: '待审核',
        updatedAt: 2,
      },
    },
  ])
  const [line, end] = output.split('\n')
  expect(end).toBe('')
  expect(JSON.parse(line!)).toMatchObject({
    buyerId: 'u',
    timestamp: '1970-01-01T00:00:00.001Z',
    text,
    ai: { stage: 'confirming', submitted: true },
  })
})

it('opens only the selected store and buyer AI request and reply inline on the matching row', async () => {
  const { view, runtime, run } = await setup()
  const trace = {
    id: 'current',
    at: 1,
    purpose: 'reply' as const,
    storeId: 's',
    storeName: 'fixture',
    uid: 'u',
    buyerName: 'buyer',
    model: 'fixture',
    messages: JSON.stringify([
      { role: 'system', content: '规则仅在请求正文中展示' },
      { role: 'user', content: '之前的消息' },
      { role: 'assistant', content: '之前的回答' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '当前会话请求' },
          { type: 'image_url', image_url: { url: 'https://img.example/item.png' } },
        ],
      },
    ]),
    thread: '',
    reply: '当前会话回复',
    error: '',
    submittedAt: 1,
  }
  runtime.snapshot.review.traces = [
    trace,
    { ...trace, id: 'other-store', storeId: 'other', messages: '另一店铺请求' },
    { ...trace, id: 'other-buyer', uid: 'other', messages: '另一买家请求' },
  ]
  runtime.snapshot.review.logs.push({
    ...runtime.snapshot.review.logs[0]!,
    id: 'generated',
    at: 2,
    kind: 'AI 生成',
    traceId: trace.id,
  })
  try {
    await view.get('.el-tabs__item:nth-child(2)').trigger('click')
    await view.get('[data-log-id="log"] .message-details-button').trigger('click')
    expect(view.get('[data-log-id="log"]').text()).toContain('没有可查看的 AI 请求')
    await view.get('[data-trace-id="current"] .message-details-button').trigger('click')
    const selected = view.get('[data-trace-id="current"] .trace-card')
    expect(selected.get('.trace-status').text()).toBe('已返回')
    expect(selected.get('.trace-input-preview').text()).toContain('当前会话请求 [图片]')
    expect(selected.get('.trace-input-preview').text()).not.toContain('之前的消息')
    expect(selected.get('details[open] pre').text()).toBe(trace.messages)
    expect(selected.get('.trace-reply').text()).toBe('当前会话回复')
    expect(selected.text()).not.toContain('另一店铺请求')
    expect(selected.text()).not.toContain('另一买家请求')
    expect(selected.get('.trace-technical').attributes('open')).toBeUndefined()
    expect(view.text()).not.toContain('另一店铺请求')
    expect(view.text()).not.toContain('另一买家请求')
    expect(run).not.toHaveBeenCalled()
  } finally {
    view.unmount()
  }
})

// Unmount even when an assertion fails, releasing watchers and polling timers.
enableAutoUnmount(afterEach)
