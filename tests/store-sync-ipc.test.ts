import { isolatePlatformCases } from './helpers/platform-isolation'
import { describe, expect, it, vi, onTestFinished } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { registerStoreSyncIpc } from '../electron/store-sync-ipc'
import { createStoreSyncClient } from '../src/shared/platform/store-sync'
import type { createStoreSync } from '../electron/store-sync-service'

const first = '00000000-0000-4000-8000-000000000001'
const second = '00000000-0000-4000-8000-000000000002'
const request = {
  sourceStoreId: 'a',
  targetStoreIds: ['b'],
  sections: ['welcome'] as const,
  productIds: [],
  conflict: 'skip' as const,
}
describe('store sync IPC boundary', () => {
  function fixture() {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, raw: unknown) => unknown>()
    const service = {
      preview: vi.fn(async () => ({ planId: first, expiresAt: 1, rows: [], warnings: [] })),
      apply: vi.fn(),
      rollback: vi.fn(),
      backups: vi.fn(() => []),
    } as unknown as ReturnType<typeof createStoreSync>
    let workspaceId = first
    const authorize = vi.fn()
    const removeHandler = vi.fn()
    const off = registerStoreSyncIpc({
      ipcMain: {
        handle: (channel, listener) => {
          handlers.set(channel, listener)
        },
        removeHandler,
      },
      authorize,
      resolveCurrent: () => ({ workspaceId, service }),
    })
    const invoke = async (channel: string, raw: unknown) =>
      handlers.get(channel)!({} as IpcMainInvokeEvent, raw)
    onTestFinished(off)
    return {
      service,
      invoke,
      authorize,
      removeHandler,
      off,
      switch: () => {
        workspaceId = second
      },
    }
  }
  it.each(['preview', 'apply', 'rollback', 'backups'])(
    '%s authorizes and rejects missing, extra, or stale workspace envelopes without side effects',
    async (channel) => {
      const f = fixture()
      await expect(f.invoke(`store-sync:${channel}`, { workspaceId: second })).rejects.toThrow(
        '切换',
      )
      await expect(
        f.invoke(`store-sync:${channel}`, { workspaceId: first, extra: true }),
      ).rejects.toThrow()
      await expect(f.invoke(`store-sync:${channel}`, {})).rejects.toThrow()
      expect(f.authorize).toHaveBeenCalledTimes(3)
      for (const method of [
        f.service.preview,
        f.service.apply,
        f.service.rollback,
        f.service.backups,
      ])
        expect(method).not.toHaveBeenCalled()
      f.off()
      expect(f.removeHandler).toHaveBeenCalledTimes(4)
    },
  )
  it('discards results when account changes during a read', async () => {
    const f = fixture()
    vi.mocked(f.service.preview).mockImplementation(async () => {
      f.switch()
      return { planId: first, expiresAt: 1, rows: [], warnings: [] }
    })
    await expect(
      f.invoke('store-sync:preview', { workspaceId: first, input: request }),
    ).rejects.toThrow('丢弃')
  })
  it.each(['preview', 'apply', 'rollback', 'backups'])(
    'refuses %s from untrusted frames before touching the service',
    async (channel) => {
      const f = fixture()
      f.authorize.mockImplementation(() => {
        throw Error('untrusted')
      })
      await expect(f.invoke(`store-sync:${channel}`, { workspaceId: first })).rejects.toThrow(
        'untrusted',
      )
      for (const method of [
        f.service.preview,
        f.service.apply,
        f.service.rollback,
        f.service.backups,
      ])
        expect(method).not.toHaveBeenCalled()
    },
  )
  it('client adds workspace ID and also discards late results', async () => {
    let workspace = first
    const invoke = vi.fn(async () => {
      workspace = second
      return []
    })
    const client = createStoreSyncClient(invoke, () => workspace)
    await expect(client.backups()).rejects.toThrow('丢弃')
    expect(invoke).toHaveBeenCalledWith('store-sync:backups', { workspaceId: first })
  })
})

isolatePlatformCases()
