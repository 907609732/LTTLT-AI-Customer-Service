// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { StoreSendModes } from '../electron/store-send-modes'
import { createWorkspaceRuntime } from '../electron/workspace-runtime'
import type { LocalRuntime } from '../electron/local-runtime'
import { emptySnapshot } from '../src/shared/contracts/backend'

it('甲店开启自动发送后，乙店和同名店在独立配置目录中仍默认审核', () => {
  mkdirSync('.local/test', { recursive: true })
  const root = mkdtempSync(join('.local', 'test', 'store-isolation-'))
  try {
    const directory = join(root, 'profile-a')
    const modes = new StoreSendModes(directory)
    modes.set('shop-a', 'auto')
    expect(modes.read('shop-b').mode).toBe('review')
    expect(new StoreSendModes(directory).read('shop-a').mode).toBe('auto')
    expect(new StoreSendModes(join(root, 'profile-b')).read('shop-a').mode).toBe('review')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('重新装配账号会话后，拒绝旧工作区指令和旧账号的迟到服务结果', async () => {
  const unused = () => {
    throw new Error('该隔离用例未装配此端口')
  }
  let finishOldRequest!: (value: { owner: number }) => void
  const oldRequest = new Promise<{ owner: number }>((resolve) => {
    finishOldRequest = resolve
  })
  const oldHostDisposed = vi.fn()
  const calls = vi.fn()
  let hostCount = 0
  const runtime = createWorkspaceRuntime({
    factory(): LocalRuntime {
      const owner = ++hostCount
      const snapshot = emptySnapshot()
      snapshot.workspaceId = randomUUID()
      snapshot.managed.active.mode = 'managed'
      snapshot.managed.configured.mode = 'managed'
      snapshot.managed.session.status = 'signed_in'
      snapshot.managed.session.account = {
        userId: owner,
        displayName: `模拟账号 ${owner}`,
        trial: { limit: 0, used: 0, reserved: 0, remaining: 0, expiresAt: 0 },
      }
      return {
        snapshot: () => snapshot,
        subscribe: () => () => true,
        start: async () => {},
        async dispose() {
          if (owner === 1) oldHostDisposed()
        },
        async execute(command) {
          calls(owner, command.action)
          if (command.action === 'managed-login') snapshot.managed.restartRequired = true
          return { status: 'ok', message: '', data: {} }
        },
        serviceRequest: async () => (owner === 1 ? oldRequest : { owner }),
        setAssistPlatformActive: () => {},
        knowledge: unused,
        dataDirectory: unused,
        storeSync: unused,
        scheduler: unused,
        platformLearning: unused,
        openPlatformLearningSource: unused,
        platformOrders: unused,
        receptionOperations: unused,
        developerDebug: () => undefined,
        setStoreZoom: unused,
        presentStore: unused,
        simulatorStatus: unused,
        assistPlatformSnapshot: unused,
        refreshAssistPlatform: unused,
        openAssistPlatformItem: unused,
        openSimulatorPage: unused,
      }
    },
  })

  try {
    const old = runtime.snapshot().workspaceId
    const stale = runtime.serviceRequest('/api/client/billing', { method: 'GET' })
    await runtime.execute({ workspaceId: old, action: 'managed-login', values: {} })
    await runtime.execute({
      workspaceId: old,
      action: 'activate-model-source',
      values: { mode: 'managed' },
    })
    expect(oldHostDisposed).toHaveBeenCalledOnce()
    expect(runtime.snapshot().managed.session.account?.userId).toBe(2)
    await expect(
      runtime.execute({ workspaceId: old, action: 'refresh', values: {} }),
    ).rejects.toThrow(/已重启/)
    expect(calls.mock.calls).toEqual([
      [1, 'managed-login'],
      [1, 'save-model-source'],
    ])
    finishOldRequest({ owner: 1 })
    await expect(stale).rejects.toThrow(/已重启/)
    await expect(runtime.serviceRequest('/api/client/billing', { method: 'GET' })).resolves.toEqual(
      {
        owner: 2,
      },
    )
  } finally {
    await runtime.dispose()
  }
})
