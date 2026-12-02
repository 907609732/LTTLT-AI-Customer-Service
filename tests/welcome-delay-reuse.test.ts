import { expect, it, vi } from 'vitest'
import type { CommandInput } from '../src/shared/contracts/backend'
import { createPinia, setActivePinia } from 'pinia'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import {
  createReceptionSetupSaver,
  readReceptionSetup,
  readReceptionSetupSource,
  type ReceptionSnapshot,
} from '../src/modules/reception/setup'

const snapshot = (): ReceptionSnapshot => ({
  welcomeByStore: {
    source: { text: '欢迎', enabled: true, version: 9, delayMinSeconds: 5, delayMaxSeconds: 9 },
    target: { text: '原文', enabled: false, version: 2 },
  },
  handoffByStore: {},
})

it('旧快照带欢迎延迟时仅复用文本和开关', () => {
  const state = snapshot()
  const target = readReceptionSetup(state, 'target')
  expect(target.welcome).toEqual({ text: '原文', enabled: false, version: 2 })
  const copied = readReceptionSetupSource(state, 'source', target)
  expect(copied.draft.welcome).toEqual({ text: '欢迎', enabled: true })
})

it('统一保存只提交欢迎文本、开关和目标版本，旧字段不参与回读校验', async () => {
  const state = snapshot()
  const execute = vi.fn(async (command: CommandInput) => {
    state.welcomeByStore.target = {
      text: String(command.values?.text ?? ''),
      enabled: command.values?.enabled === true,
      version: 3,
      delayMinSeconds: 1,
      delayMaxSeconds: 3,
    }
  })
  const saver = createReceptionSetupSaver({ execute, snapshot: () => state, assertCurrent() {} })
  const target = saver.read('target')
  const values = readReceptionSetupSource(state, 'source', target).draft
  expect(await saver.save('target', values, target, ['welcome'])).toEqual({
    saved: ['welcome'],
    failed: [],
  })
  expect(execute.mock.calls[0][0].values).toEqual({ text: '欢迎', enabled: true, version: 2 })
  expect(() => saver.precheck('target', target, ['welcome'])).toThrow('已被其他操作更新')
  expect(execute).toHaveBeenCalledTimes(1)
})

it('旧稿中的无效延迟不产生待保存标记，编辑文字后只更新文字和开关', async () => {
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.snapshot.workspaceId = 'welcome-reuse'
  runtime.snapshot.stores = [
    {
      id: 'target',
      storeName: '目标店',
      platform: 'sim-local',
      group: '',
      aiEnabled: false,
      runtime: { open: false, online: false },
    },
  ]
  Object.assign(runtime.snapshot, snapshot())
  vi.spyOn(runtime, 'run').mockResolvedValue({
    status: 'ok',
    message: '',
    data: {
      revision: 0,
      profiles: [],
      bindings: {},
      globalPrompt: '',
      globalMaxReplyChars: 200,
    },
  })
  const setup = useShopSetupStore()
  setup.open('target')
  await setup.loadRules()
  const baseline = readReceptionSetup(runtime.snapshot, 'target')
  const reception = readReceptionSetupSource(runtime.snapshot, 'source', baseline).draft
  setup.reuseApplied = {
    source: { storeId: 'source', storeName: '来源店', platform: 'sim-local' },
    sections: ['reception', 'style'],
    selectedSections: ['reception', 'style'],
    retainedReception: [],
    writeStarted: false,
    reception,
    baseline,
    before: { draft: { ...setup.draft }, reception: baseline },
    parts: { welcome: 'saved', handoff: 'saved', policy: 'pending' },
  }
  const legacyDraft = { ...reception.welcome, delayMinSeconds: 9, delayMaxSeconds: 2 }
  setup.updateReceptionPart('welcome', legacyDraft)
  expect(setup.reuseApplied.parts.welcome).toBe('saved')
  expect(setup.reuseApplied.reception.welcome).toEqual({ text: '欢迎', enabled: true })

  const edited = { ...legacyDraft, text: '本店欢迎' }
  setup.updateReceptionPart('welcome', edited)
  expect(setup.reuseApplied.parts.welcome).toBe('pending')
  expect(setup.reuseApplied.reception.welcome).toEqual({ text: '本店欢迎', enabled: true })
})
