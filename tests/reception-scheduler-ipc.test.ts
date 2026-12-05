import { isolatePlatformCases } from './helpers/platform-isolation'
import { describe, it, expect, vi, beforeEach } from 'vitest'
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
    removeHandler: (name: string) => handlers.delete(name),
  },
}))
import { registerSchedulerIpc } from '../electron/scheduler-ipc'
import { ReceptionScheduler } from '../electron/scheduler-runtime'
describe('调度IPC来源与工作区', () => {
  beforeEach(() => handlers.clear())
  it.each(['scheduler:snapshot', 'scheduler:execute'])(
    '拒绝不可信窗口的 %s 请求，且不泄漏句柄',
    (channel) => {
      const runtime = new ReceptionScheduler({
        workspaceId: 'w',
        load: () => undefined,
        save: () => {},
      })
      const off = registerSchedulerIpc({
        requireAppFrame: () => {
          throw Error('untrusted')
        },
        resolveCurrent: () => runtime,
      })
      expect(handlers.has(channel)).toBe(true)
      expect(() => handlers.get(channel)?.({}, 'w')).toThrow('untrusted')
      off()
      expect(handlers.size).toBe(0)
    },
  )
  it('快照拒绝旧工作区并跟随当前实例', () => {
    let runtime = new ReceptionScheduler({
      workspaceId: 'old',
      load: () => undefined,
      save: () => {},
    })
    registerSchedulerIpc({ requireAppFrame: () => {}, resolveCurrent: () => runtime })
    runtime = new ReceptionScheduler({ workspaceId: 'new', load: () => undefined, save: () => {} })
    expect(() => handlers.get('scheduler:snapshot')?.({}, 'old')).toThrow(/工作区/)
    expect(handlers.get('scheduler:snapshot')?.({}, 'new')).toMatchObject({ workspaceId: 'new' })
    expect(() => handlers.get('scheduler:snapshot')?.({})).toThrow()
  })
})

isolatePlatformCases()
