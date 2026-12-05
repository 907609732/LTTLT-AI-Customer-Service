import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopApi } from '../src/shared/contracts/desktop'
import type { PlatformLearningTransport } from '../src/shared/contracts/platform-learning'
import { createCustomPhrasesPreload } from './custom-phrases-preload'
import { createDeveloperDebugBridge } from './developer-debug/preload'
import { developerDebugChannels } from '../src/shared/contracts/developer-debug'
import { startupAgreementChannel } from '../src/shared/contracts/startup-agreement'

const api: DesktopApi = {
  decideStartupAgreement: (version, accept) =>
    ipcRenderer.invoke(startupAgreementChannel, version, accept),
  checkForUpdates: (manual) => ipcRenderer.invoke('app:check-updates', manual),
  isElectron: true,
  isPackaged: process.argv.includes('--lingtu-packaged'),
  onboardingPresentation: true,
  knowledge: Object.freeze<import('../src/shared/contracts/knowledge-client').KnowledgeBridge>({
    onNavigate: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        input: { workspaceId: string; target: 'library' | 'home' },
      ) => listener(input)
      ipcRenderer.on('knowledge:navigate', handler)
      return () => ipcRenderer.removeListener('knowledge:navigate', handler)
    },
    request: (input) => ipcRenderer.invoke('knowledge:request', input),
    open: (input) => ipcRenderer.invoke('knowledge:open', input),
    context: () => ipcRenderer.invoke('knowledge:context'),
    hide: (workspaceId) => ipcRenderer.invoke('knowledge:hide', workspaceId),
    onContext: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        context: import('../src/shared/contracts/knowledge-client').KnowledgeWindowContext,
      ) => listener(context)
      ipcRenderer.on('knowledge:context', handler)
      return () => ipcRenderer.removeListener('knowledge:context', handler)
    },
    onCloseRequest: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('knowledge:close-request', handler)
      return () => ipcRenderer.removeListener('knowledge:close-request', handler)
    },
  }),
  managedBusinessRequest: (input) => ipcRenderer.invoke('managed:business-request', input),
  platformLearning: Object.freeze<PlatformLearningTransport>({
    openSource: (input) => ipcRenderer.invoke('platform-learning:open-source', input),
    snapshot: (input) => ipcRenderer.invoke('platform-learning:snapshot', input),
    start: (input) => ipcRenderer.invoke('platform-learning:start', input),
    pause: (input) => ipcRenderer.invoke('platform-learning:pause', input),
    resume: (input) => ipcRenderer.invoke('platform-learning:resume', input),
    cancel: (input) => ipcRenderer.invoke('platform-learning:cancel', input),
    review: (input) => ipcRenderer.invoke('platform-learning:review', input),
  }),
  platformOrderRequest: (input) => ipcRenderer.invoke('platform-orders:request', input),
  receptionSnapshot: (workspaceId) => ipcRenderer.invoke('reception:snapshot', workspaceId),
  receptionExecute: (input) => ipcRenderer.invoke('reception:execute', input),
  openManagedCheckout: (input) => ipcRenderer.invoke('managed:open-checkout', input),
  customPhrases: createCustomPhrasesPreload((channel, ...args) =>
    ipcRenderer.invoke(channel, ...args),
  ),
  storeSyncPreview: (envelope) => ipcRenderer.invoke('store-sync:preview', envelope),
  storeSyncApply: (envelope) => ipcRenderer.invoke('store-sync:apply', envelope),
  storeSyncRollback: (envelope) => ipcRenderer.invoke('store-sync:rollback', envelope),
  storeSyncBackups: (envelope) => ipcRenderer.invoke('store-sync:backups', envelope),
  schedulerSnapshot: (workspaceId) => ipcRenderer.invoke('scheduler:snapshot', workspaceId),
  schedulerExecute: (command) => ipcRenderer.invoke('scheduler:execute', command),
  minimize: () => ipcRenderer.invoke('win:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('win:toggle-maximize'),
  close: () => ipcRenderer.invoke('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
  isAlwaysOnTop: () => ipcRenderer.invoke('win:is-always-on-top'),
  setAlwaysOnTop: (pinned) => ipcRenderer.invoke('win:set-always-on-top', pinned),
  beginMove: (point) => ipcRenderer.invoke('win:begin-move', point),
  move: (point) => ipcRenderer.send('win:move', point),
  endMove: () => ipcRenderer.send('win:end-move'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  copyGenericPhrase: (id) => ipcRenderer.invoke('app:copy-generic-phrase', id),
  backendSnapshot: () => ipcRenderer.invoke('business:snapshot'),
  backendExecute: (command) => ipcRenderer.invoke('business:execute', command),
  onBackendEvent: (listener) => {
    const receive = (
      _event: Electron.IpcRendererEvent,
      value: import('../src/shared/contracts/backend').BackendEvent,
    ) => listener(value)
    ipcRenderer.on('business:event', receive)
    return () => ipcRenderer.removeListener('business:event', receive)
  },
  setStoreZoom: (input) => ipcRenderer.invoke('business:store-zoom', input),
  presentStore: (storeId, visible, layout) =>
    ipcRenderer.invoke('business:present-store', {
      storeId,
      visible,
      ...(layout ? { layout } : {}),
    }),
  simulatorStatus: () => ipcRenderer.invoke('sim:status'),
  openSimulatorPage: () => ipcRenderer.invoke('sim:open-page'),
  openAssist: (target) => ipcRenderer.invoke('assist:open', target),
  assistState: () => ipcRenderer.invoke('assist:state'),
  updateAssistPreferences: (patch, workspaceId) =>
    ipcRenderer.invoke('assist:update-preferences', { patch, workspaceId }),
  closeAssist: () => ipcRenderer.invoke('assist:close'),
  openMainSection: (section) => ipcRenderer.invoke('assist:open-main-section', section),
  openAssistConversation: (input) => ipcRenderer.invoke('assist:open-conversation', input),
  assistPlatformSnapshot: () => ipcRenderer.invoke('assist:platform-snapshot'),
  refreshAssistPlatform: (input) => ipcRenderer.invoke('assist:platform-refresh', input),
  openAssistPlatformItem: (input) => ipcRenderer.invoke('assist:platform-open-item', input),
  onAssistState: (listener) => {
    const receive = (
      _event: Electron.IpcRendererEvent,
      state: import('../src/shared/contracts/assist').AssistWindowState,
    ) => listener(state)
    ipcRenderer.on('assist:state-changed', receive)
    return () => ipcRenderer.removeListener('assist:state-changed', receive)
  },
  onAssistNavigate: (listener) => {
    const receive = (
      _event: Electron.IpcRendererEvent,
      target: import('../src/shared/contracts/assist').AssistOpenTarget,
    ) => listener(target)
    ipcRenderer.on('assist:navigate', receive)
    return () => ipcRenderer.removeListener('assist:navigate', receive)
  },
  onAssistCloseRequest: (listener) => {
    const receive = () => listener()
    ipcRenderer.on('assist:request-close', receive)
    return () => ipcRenderer.removeListener('assist:request-close', receive)
  },
}
declare const __SOURCE_DEVELOPER_PRELOAD__: boolean
const developerDebug =
  typeof __SOURCE_DEVELOPER_PRELOAD__ !== 'undefined' && __SOURCE_DEVELOPER_PRELOAD__
    ? createDeveloperDebugBridge({
        requested: true,
        probe: () => ipcRenderer.sendSync(developerDebugChannels.capability) === true,
        invoke: (channel, input) => ipcRenderer.invoke(channel, input),
        on: (channel, listener) => {
          const receive = (_event: Electron.IpcRendererEvent, value: unknown) => listener(value)
          ipcRenderer.on(channel, receive)
          return () => ipcRenderer.removeListener(channel, receive)
        },
      })
    : undefined
if (developerDebug) api.developerDebug = developerDebug
contextBridge.exposeInMainWorld('yunduoDesktop', Object.freeze(api))
