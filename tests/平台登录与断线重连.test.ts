// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AiStateRestore, type AiRestoreStore } from '../electron/ai-state-restore'
import { StoreAiPreferences, type StoreAiIdentity } from '../electron/store-ai-preferences'

const identity = { platform: 'pdd-web', mallId: 'mall', customerServiceId: 'agent' }
let directory: string
beforeEach(() => {
  mkdirSync('.local/test', { recursive: true })
  directory = mkdtempSync(join('.local', 'test', 'reconnect-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

function setup() {
  const preferences = new StoreAiPreferences(directory)
  const store: AiRestoreStore = {
    ...identity,
    id: 'shop',
    aiEnabled: false,
    runtime: { open: true, online: false, authenticated: false },
  }
  preferences.enable(store.id, identity)
  const verifyIdentity = vi.fn<() => Promise<StoreAiIdentity | undefined>>(async () => identity)
  const execute = vi.fn(async (command: { action: string; values?: Record<string, unknown> }) => {
    if (command.action === 'set-ai') store.aiEnabled = command.values?.enabled === true
    return { status: 'ok' }
  })
  const restore = new AiStateRestore({
    preferences,
    stores: () => [store],
    verifyIdentity,
    allowed: () => true,
    modelBlocked: () => false,
    execute,
    changed() {},
  })
  function login(online: boolean, authenticated: boolean) {
    Object.assign(store.runtime, { online, authenticated })
    return restore.event({ type: 'shop:login_state', storeId: store.id, online, authenticated })
  }
  return { store, restore, verifyIdentity, execute, login }
}

it('连接恢复后等待登录与新鲜身份校验，同一会话只恢复一次', async () => {
  const { store, restore, verifyIdentity, execute, login } = setup()
  await restore.start()
  await login(true, false)
  expect(restore.state(store.id)?.status).toBe('waiting')
  expect(verifyIdentity).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()

  await Promise.all([login(true, true), login(true, true)])
  expect(verifyIdentity).toHaveBeenCalledTimes(1)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(store.aiEnabled).toBe(true)
  expect(restore.state(store.id)?.status).toBe('restored')
})

it('断线使在途身份核验失效，换账号拒绝恢复，再次用原账号登录可恢复', async () => {
  const { store, restore, verifyIdentity, execute, login } = setup()
  let finishVerification!: (value: StoreAiIdentity) => void
  verifyIdentity.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishVerification = resolve
      }),
  )
  await restore.start()
  const pending = login(true, true)
  expect(verifyIdentity).toHaveBeenCalledTimes(1)
  await login(false, false)
  finishVerification(identity)
  await pending
  expect(execute.mock.calls.some(([cmd]) => cmd.values?.enabled === true)).toBe(false)

  verifyIdentity.mockResolvedValueOnce({ ...identity, customerServiceId: 'other-agent' })
  await login(true, true)
  expect(store.aiEnabled).toBe(false)
  expect(restore.state(store.id)?.status).toBe('failed')
  await login(false, false)
  await login(true, true)
  expect(store.aiEnabled).toBe(true)
  expect(execute.mock.calls.filter(([cmd]) => cmd.values?.enabled === true)).toHaveLength(1)
})
