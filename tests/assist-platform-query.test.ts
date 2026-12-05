import { isolatePlatformCases } from './helpers/platform-isolation'
import { describe, it, expect, vi, afterEach, onTestFinished } from 'vitest'
import type { Session, WebContents } from 'electron'
import { createAssistQueryMonitor } from '../electron/assist-platform-query'

afterEach(() => vi.useRealTimers())
function createMonitor() {
  const monitor = createAssistQueryMonitor()
  onTestFinished(() => monitor.dispose())
  return monitor
}
function fixture() {
  const callbacks = new Map<string, (details: object) => void>()
  const request = Object.fromEntries(
    ['onSendHeaders', 'onCompleted', 'onErrorOccurred'].map((name) => [
      name,
      vi.fn((_filter, callback) => {
        if (callback) callbacks.set(name, callback)
        else callbacks.delete(name)
      }),
    ]),
  )
  const session = { webRequest: request } as unknown as Session
  const page = { id: 7, session, isDestroyed: () => false } as unknown as WebContents
  const emit = (name: string, patch: object = {}) =>
    callbacks.get(name)?.({
      id: 1,
      webContentsId: 7,
      resourceType: 'xhr',
      url: 'https://mms.pinduoduo.com/fixture-query',
      statusCode: 200,
      ...patch,
    })
  return { callbacks, request, page, emit }
}
describe('平台查询原生请求完成观察', () => {
  it('慢导航完成后仍核对其原生响应和DOM，不因导航已超过八秒而跳过核对', async () => {
    vi.useFakeTimers()
    const f = fixture(),
      monitor = createMonitor()
    const ready = vi.fn(async () => true)
    const pending = monitor.run(
      f.page,
      async () => {
        f.emit('onSendHeaders')
        await new Promise((resolve) => setTimeout(resolve, 9000))
        f.emit('onCompleted')
      },
      ready,
    )
    await vi.advanceTimersByTimeAsync(9300)
    await expect(pending).resolves.toBeUndefined()
    expect(ready).toHaveBeenCalled()
    monitor.dispose()
  })
  it('原生表单重置可以无请求，但仍等待稳定；正式读取默认必须有查询', async () => {
    vi.useFakeTimers()
    const f = fixture(),
      monitor = createMonitor()
    const pending = monitor.run(
      f.page,
      async () => {},
      async () => true,
      undefined,
      ['/fixture-query'],
      { requireRequest: false },
    )
    await vi.advanceTimersByTimeAsync(250)
    await expect(pending).resolves.toBeUndefined()
    monitor.dispose()
  })
  it('仅以已观察到的原生列表路径确认，忽略同页广告失败响应', async () => {
    vi.useFakeTimers()
    const f = fixture(),
      monitor = createMonitor()
    const pending = monitor.run(
      f.page,
      async () => {
        f.emit('onSendHeaders', { id: 2, url: 'https://mms.pinduoduo.com/ads' })
        f.emit('onCompleted', { id: 2, url: 'https://mms.pinduoduo.com/ads', statusCode: 403 })
        f.emit('onSendHeaders')
        f.emit('onCompleted')
      },
      async () => true,
      undefined,
      ['/fixture-query'],
    )
    await vi.advanceTimersByTimeAsync(250)
    await expect(pending).resolves.toBeUndefined()
    monitor.dispose()
  })
  it('同店铺分区的多个采集器共享监听，关闭其中一个不覆盖其他查询', async () => {
    vi.useFakeTimers()
    const f = fixture(),
      first = createMonitor(),
      second = createMonitor()
    const other = { ...f.page, id: 8 } as WebContents
    const one = first
      .run(
        f.page,
        async () => {
          f.emit('onSendHeaders')
        },
        async () => true,
      )
      .catch(() => undefined)
    const two = second.run(
      other,
      async () => {
        f.emit('onSendHeaders', { id: 2, webContentsId: 8 })
      },
      async () => true,
    )
    await vi.advanceTimersByTimeAsync(50)
    first.dispose()
    f.emit('onCompleted', { id: 2, webContentsId: 8 })
    await vi.advanceTimersByTimeAsync(250)
    await Promise.all([one, two])
    expect(f.request.onSendHeaders).toHaveBeenCalledTimes(1)
    second.dispose()
    expect(f.callbacks.size).toBe(0)
  })
  it('页面保存的原始fetch不经过JS包装仍能确认，但不能在响应体结束前完成', async () => {
    vi.useFakeTimers()
    const f = fixture(),
      monitor = createMonitor()
    let finished = false
    const action = vi.fn(async () => f.emit('onSendHeaders'))
    const pending = monitor
      .run(f.page, action, async () => true)
      .then(() => {
        finished = true
      })
    await vi.advanceTimersByTimeAsync(400)
    expect(finished).toBe(false)
    f.emit('onCompleted')
    await vi.advanceTimersByTimeAsync(250)
    await pending
    expect(action).toHaveBeenCalledTimes(1)
    monitor.dispose()
  })
  it.each([
    { name: '其他页面', patch: { webContentsId: 8 }, started: true },
    { name: '外站', patch: { url: 'https://other.test/' }, started: true },
    { name: '静态资源', patch: { resourceType: 'image' }, started: true },
    { name: '未观察到发起的响应', patch: {}, started: false },
  ])('不把$name当查询完成', async ({ patch, started }) => {
    vi.useFakeTimers()
    const f = fixture(),
      monitor = createMonitor()
    const pending = expect(
      monitor.run(
        f.page,
        async () => {
          if (started) f.emit('onSendHeaders', patch)
          f.emit('onCompleted', patch)
        },
        async () => true,
      ),
    ).rejects.toThrow('尚未确认')
    await vi.advanceTimersByTimeAsync(8100)
    await pending
    monitor.dispose()
  })
  it.each([400, 403, 500])('失败响应 %s 不能变成同步成功，退出后取消监听', async (statusCode) => {
    vi.useFakeTimers()
    const f = fixture(),
      monitor = createMonitor()
    const pending = expect(
      monitor.run(
        f.page,
        async () => {
          f.emit('onSendHeaders')
          f.emit('onCompleted', { statusCode })
        },
        async () => true,
      ),
    ).rejects.toThrow('请求失败')
    await vi.advanceTimersByTimeAsync(250)
    await pending
    monitor.dispose()
    expect(f.callbacks.size).toBe(0)
  })
  it('验证码检查报错立即结束，取消不执行下一轮动作', async () => {
    const f = fixture(),
      monitor = createMonitor()
    await expect(
      monitor.run(
        f.page,
        async () => {},
        async () => {
          throw Error('platform_verification_required')
        },
      ),
    ).rejects.toThrow('verification')
    const controller = new AbortController()
    controller.abort()
    const action = vi.fn()
    await expect(monitor.run(f.page, action, async () => true, controller.signal)).rejects.toThrow()
    expect(action).not.toHaveBeenCalled()
    monitor.dispose()
  })
})

isolatePlatformCases()
