import { isolatePlatformCases } from './helpers/platform-isolation'
import { describe, expect, it, vi, onTestFinished } from 'vitest'
import { randomUUID } from 'node:crypto'
import { registerPlatformFeatureIpc } from '../electron/platform-feature-ipc'
import type { LocalRuntime } from '../electron/local-runtime'
const fake = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, input: unknown) => Promise<unknown>>(),
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, fn: (event: unknown, input: unknown) => Promise<unknown>) =>
      fake.handlers.set(name, fn),
    removeHandler: (name: string) => fake.handlers.delete(name),
  },
}))
function fixture() {
  fake.handlers.clear()
  let workspaceId = randomUUID()
  const original = workspaceId,
    authorize = vi.fn()
  const request = vi.fn(async () => ({
    workspaceId,
    storeId: 'store-a',
    report: null,
    task: null,
  }))
  const runtime = {
    snapshot: () => ({ workspaceId }),
    platformOrders: () => ({ execute: request }),
  } as unknown as LocalRuntime
  const dispose = registerPlatformFeatureIpc({ runtime, authorize })
  onTestFinished(dispose)
  const invoke = (id: string) =>
    fake.handlers.get('platform-orders:request')!(
      {},
      { type: 'snapshot', workspaceId: id, storeId: 'store-a' },
    )
  return {
    authorize,
    request,
    invoke,
    original,
    dispose,
    switchWorkspace: () => {
      workspaceId = randomUUID()
    },
  }
}

describe('真实平台功能IPC边界', () => {
  it('可信当前工作区读请求只执行一次，注销移除所有句柄', async () => {
    const { invoke, original, authorize, request, dispose } = fixture()
    await expect(invoke(original)).resolves.toMatchObject({ workspaceId: original })
    expect(authorize).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledOnce()
    dispose()
    expect(fake.handlers.size).toBe(0)
  })
  it('旧工作区在业务执行前拒绝，不请求平台', async () => {
    const { invoke, request } = fixture()
    await expect(invoke(randomUUID())).rejects.toThrow('工作区')
    expect(request).not.toHaveBeenCalled()
  })
  it('执行期间换工作区丢弃晚到结果，不自动重试', async () => {
    const { invoke, original, request, switchWorkspace } = fixture()
    request.mockImplementationOnce(async () => {
      switchWorkspace()
      return { workspaceId: original, storeId: 'store-a', report: null, task: null }
    })
    await expect(invoke(original)).rejects.toThrow('工作区')
    expect(request).toHaveBeenCalledOnce()
  })
  it.each([
    'platform-learning:snapshot',
    'platform-learning:start',
    'platform-learning:pause',
    'platform-learning:resume',
    'platform-learning:cancel',
    'platform-learning:review',
    'platform-learning:open-source',
    'platform-orders:request',
    'reception:snapshot',
    'reception:execute',
  ])('%s 首先拒绝不可信 frame，不解析输入或执行平台动作', (channel) => {
    const { authorize, request } = fixture()
    authorize.mockImplementation(() => {
      throw Error('untrusted-frame')
    })
    expect(fake.handlers.has(channel)).toBe(true)
    expect(() => fake.handlers.get(channel)!({}, null)).toThrow('untrusted-frame')
    expect(request).not.toHaveBeenCalled()
  })
  it.each([null, {}, { type: 'snapshot', workspaceId: 'invalid', storeId: 'store-a' }])(
    '非法订单请求 %# 不调用业务服务',
    async (input) => {
      const { request } = fixture()
      await expect(fake.handlers.get('platform-orders:request')!({}, input)).rejects.toThrow()
      expect(request).not.toHaveBeenCalled()
    },
  )
})

isolatePlatformCases()
