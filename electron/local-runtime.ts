import { answerGroupReply } from './knowledge/answer-group-reply'
import { createXianyuKnowledgePort } from './runtime/xianyu-knowledge-port'
import { createJdCollectionProvider } from './jd/provider'
import { createJdKfPlatformAdapter, type JdKfAdapter } from './jd/kf-adapter'
import { JD_KF_PLATFORM_ID } from './jd/kf-protocol'
import { createJdKfChatHost } from './jd/kf-window'
import { assistPartition } from './assist-platform-host'
import { guardedProfileValues } from './shop-profile-write'
import { bundledProjectRoot } from './bundled-project-root'
import { createKnowledgePlatformProducts } from './knowledge-platform-products'
import { selectProductSpecContext, withCurrentProductOptions } from './product-spec-context'
import { createKnowledgeCompatibilityPorts } from './knowledge-compatibility'
import { createKnowledgeRepository } from './knowledge'
import { savedShopPolicy } from '../src/modules/shops/setup-rules'
import { syncShopPolicyAnswers } from './knowledge/shop-policy-answers'
import { createKnowledgeRuntime, type KnowledgeModelPort } from './knowledge-runtime'
import { createProductReply } from './product-reply'
import { createKnowledgeModelCompletion } from './runtime/knowledge-model-completion'
import { createKnowledgeModelFetch } from './knowledge/wait-response-fetch'
import { createManagedLearningPort } from './managed-learning'
import { createProductCatalog } from './product-catalog'
import { applyStoreZoom } from './store-zoom'
import { merchantWebEntries, merchantWebPlatforms, isMerchantWebPlatform } from '../src/shared/contracts/merchant-web'
import { createStoreBackendOpener } from './store-backend'
import { createReplyMonitorWindow } from './reply-monitor-window'
import {
  createDeveloperDebugController,
  type DeveloperDebugController,
} from './developer-debug/controller'
import { createDeveloperOnboarding, type DeveloperOnboarding } from './developer-debug/onboarding'
import type { GmOnboardingPort } from './developer-debug/gm'
import { AiStateRestore, type AiRestoreStore } from './ai-state-restore'
import { StoreAiPreferences } from './store-ai-preferences'
import { StoreSendModes } from './store-send-modes'
import { CustomPhraseStore } from './custom-phrases-store'
import { SendModeAuthorizations } from './send-mode-authorizations'
import { createRequire } from 'node:module'
import { ReplyPacingStore, createUidIntervalResolver } from './reply-pacing'
import { createReplyValidityGate } from './welcome-delay'
import { normalizeWelcomeSetting } from '../src/shared/contracts/welcome'
import { describeReplyPacing } from '../src/shared/reply-pacing'
import { MANUAL_REPLY_KEYWORDS_SCREEN, normalizeManualReplyKeywords } from './manual-reply-keywords'
import { StoreReceptionKeywords } from './store-reception-keywords'
import { SHOP_RECEPTION_KEYWORDS_SCREEN } from '../src/shared/contracts/backend'
import {
  ReceptionKeywordSettingsStore,
  normalizeReceptionKeywords,
  parseReceptionKeywordSaveInput,
  resolveReceptionKeywordSafety,
} from './reception-keyword-settings'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  app,
  BrowserWindow,
  safeStorage,
  shell,
  dialog,
  session,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import {
  createManagedController,
  type ManagedSessionFactory,
  type ManagedTransport,
} from './managed-controller'
import {
  commandSchema,
  snapshotSchema,
  resultSchema,
  profilesSchema,
  emptySnapshot,
  RECEPTION_KEYWORDS_SCREEN,
  type BackendCommand,
  type BackendEvent,
  type BackendResult,
} from '../src/shared/contracts/backend'
import {
  isTrustedRenderer,
  isAppWebContents,
  createWindow,
  loadRenderer,
  appIconPath,
} from './windows'
import { localVisionCapability } from './model-capabilities'
import { listCustomModels } from './list-custom-models'
import { ReviewConsole, type SendProposal } from './review-console'
import { configureDomTextAdapter } from './dom-text-adapter'
import { createAssistedContext } from './generic-phrases'
import { createManagedContextBridge } from './managed-context'
import { createConversationThread, unobservedConversationMessages } from './conversation-context'
import type { WorkerObservation } from './message-diagnostics'
import {
  SIM_PLATFORM_ID,
  SIM_PLATFORM_LABEL,
  type SimulatorActionResult,
  type SimulatorStatus,
} from '../src/shared/contracts/simulation'
import { SimHub } from './sim-hub'
import { emptyReview } from '../src/shared/contracts/review'
import { createSimAdapter } from './sim-adapter'
import { createSimManagerFactory } from './sim-manager'
import { withXianyuInitialViewport, type PlatformViewLayout } from './xianyu/initial-viewport'
import {
  createXianyuPlatformAdapter,
  XIANYU_PLATFORM_ID,
  XIANYU_PLATFORM_NAME,
  type XianyuAdapter,
} from './xianyu'
import { createSimServer } from './sim-server'
import { registerStoreBrowserEnvironment } from './store-browser'
import { QcEvidenceArchive } from './qc-evidence'
import { turnChangeSchema } from '../src/shared/contracts/qc-turns'
import { QcTurnRepository } from './qc-turns'
import { QcSignals } from './qc-signals'
import { QcReviewed } from './qc-reviewed'
import { HandoffAlerts } from './handoff-alerts'
import { HandoffTimes } from './handoff-times'
import { FirstResponses } from './first-responses'
import { ReplySources } from './reply-sources'
import { createReportingPipeline } from './reporting-pipeline'
import { createStoreSync } from './store-sync-service'
import { createFileScheduler } from './scheduler-storage'
import { createFileReceptionAutomation } from './reception-automation-storage'
import { ReceptionOperationsService } from './reception-operation-service'
import { PlatformOrderService } from './platform-order-service'
import { createPddOrderProvider } from './pdd-order-provider'
import { createPddLearningProvider } from './pdd-learning-provider'
import { createPddOperationsProvider } from './pdd-operations-provider'
import { platformLearningOpenSourceSchema } from '../src/shared/contracts/platform-learning'
import { RuntimeResourceDisposer } from './runtime-disposal'
import {
  executeStorePurge,
  parseRemoveStoreValues,
  resumeStorePurges,
  sanitizeVendorStoreData,
  storeRegistered,
  StorePurgeJournal,
  type StorePurgePorts,
  type StorePurgeReport,
} from './store-purge'
import { PlatformWriteCoordinator } from './platform-write-coordinator'
import {
  type OpenAssistPlatformItemInput,
  type RefreshAssistPlatformInput,
} from '../src/shared/contracts/platform-items'
import { createAssistRuntime } from './runtime/assist-runtime'
import {
  createKnowledgePipelineAssembly,
  type KnowledgeImageRecognizer,
} from './runtime/knowledge-pipeline-assembly'
import { createKnowledgeLearningAssembly } from './runtime/knowledge-learning-assembly'
import { createSizeRulesService } from './size-rules/service'
import { createSizeRulesAssembly } from './size-rules/runtime-assembly'
import { createVisionModelAssembly } from './vision-model-assembly'
import { createSizeContextPreparation } from './size-rules/inject'
import { installStockReplyGuard } from './stock-reply-guard'
import { installSizeReplyGuard } from './size-rules/guard'
import { createSizeCandidateGuard } from './size-rules/candidate-guard'
import { applySizeTrainingOutput } from './size-rules/training-output'
import {
  capturedSizeCanonicalReply,
  capturedSizeEvidence,
  withSizeRequest,
} from './size-rules/request-state'
import { sizeRuleActions, type SizeRuleAction } from '../src/shared/contracts/size-rules'
import {
  defaultVisionModelSnapshot,
  visionModelCommands,
  type VisionModelCommand,
} from '../src/shared/contracts/vision'
import { readInstalledPlatformAddons } from './private-deps'

/**
 * 把按平台独立判断的加载项并入平台列表。
 *
 * 未安装加载项 -> addon-missing（缺少组件，暂时无法添加店铺）；
 * 已安装但当前版本还没接上运行时 -> not-ready（让用户知道缺的不是组件）。
 */
function platformAddonEntries(projectDir: string) {
  return readInstalledPlatformAddons(projectDir)
    .filter((item) => item.id === 'qianniu')
    .map((item) => ({
      id: item.id,
      label: item.label,
      availability: item.installed ? ('not-ready' as const) : ('addon-missing' as const),
      reason: item.installed
        ? `${item.label}已安装，平台尚未就绪；请在对应客户端完成登录后重试`
        : `缺少${item.label}，暂时无法添加店铺`,
    }))
}

interface UpstreamBackend {
  engine?: {
    worker(storeId: string): WorkerObservation | null
    aiClient?: { reply(input: unknown): Promise<unknown> }
  }
  snapshot(): unknown
  execute(command: unknown): Promise<unknown>
  stopAi(): void
  dispose(): void
}
interface PlatformHost {
  adapterFactory: (store: { platform: string }, deps: unknown) => unknown
  managerFactory: unknown
  start(): Promise<void>
  close(): Promise<void>
  setPresentation(value: {
    storeId: string
    visible: boolean
    layout?: 'default' | 'onboarding-login'
  }): void
}
/** 厂商店铺窗口管理器提供平台布局回调和当前店铺的 WebContents。 */
interface VendorShopManager {
  layoutViews?: PlatformViewLayout
  webContentsOf?(storeId: string): WebContents | null
  stateOf?(storeId: string): Record<string, unknown> | undefined
  open?(storeId: string): Promise<unknown> | unknown
  close?(storeId: string): void
  closeAll?(): void
  restartClient?(storeId: string): Promise<unknown> | unknown
}
type BackendFactory = { createBackend(options: Record<string, unknown>): UpstreamBackend }
type PlatformFactory = { createPlatformHost(options: Record<string, unknown>): PlatformHost }

/** 唯一的第三方入口；最小兼容注入点见来源记录，跨进程数据经过本工程契约校验。 */
function loadFactory<T>(relative: string, method: string): T {
  const loader = createRequire(path.join(__dirname, 'main.cjs'))
  const value: unknown = loader(path.join(bundledProjectRoot, 'vendor', 'lingtu-runtime', relative))
  if (
    !value ||
    typeof value !== 'object' ||
    !(method in value) ||
    typeof Reflect.get(value, method) !== 'function'
  )
    throw new Error('本地运行时不完整，请恢复 vendor 目录')
  return value as T
}

export function requireAppFrame(event: IpcMainInvokeEvent): BrowserWindow {
  if (
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame ||
    !isAppWebContents(event.sender.id) ||
    !isTrustedRenderer(event.senderFrame.url)
  )
    throw new Error('不允许的业务接口调用来源')
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) throw new Error('应用窗口已关闭')
  return win
}

export function createLocalRuntime(options: {
  dataDir: string
  getWindow: () => BrowserWindow | undefined
  /** Test-only dependency injection; production has no environment or renderer override. */
  managedTransport?: ManagedTransport
  /** Native acceptance can supply a recognizer without requiring OS language packs. */
  recognizeKnowledgeImage?: KnowledgeImageRecognizer
}) {
  const workspaceId = randomUUID()
  const listeners = new Set<(event: BackendEvent) => void>()
  let closed = false
  let scheduleReporting = () => {}
  let runtimeStarted = false
  const aiRestoreRef: { current?: AiStateRestore } = {}
  let syncScheduler = () => {}
  let suspendKnowledge = () => {}
  // 上游工厂可能在装配期间产生回调，引用就绪前不读取其快照。
  const backendRef: { current?: UpstreamBackend } = {}
  // 尺码服务需要真实商品目录，而目录又依赖后端；请求到达时再读取当前组合根实例。
  const sizeRulesRef: { current?: ReturnType<typeof createSizeRulesService> } = {}
  let sizeRulesUnavailable = ''
  const visionAssemblyRef: { current?: ReturnType<typeof createVisionModelAssembly> } = {}
  // 免费摘要绑定只属于当前托管身份；身份变化时由 changed 回调清空。
  const managedContextRef: { current?: ReturnType<typeof createManagedContextBridge> } = {}
  let managedContextIdentity = ''
  // 工厂可能在装配期间就回调 onChange，此时控制器尚未赋值，先返回空标识。
  let managedIdentity: () => string = () => ''
  const managed = createManagedController({
    rootDir: options.dataDir,
    factory: loadFactory<ManagedSessionFactory>(
      'electron/managed-session.cjs',
      'createManagedSession',
    ),
    safeStorage,
    openExternal: (url) => shell.openExternal(url),
    stopAi: () => {
      aiRestoreRef.current?.suspend()
      backendRef.current?.stopAi()
    },
    changed: () => {
      const identity = managedIdentity()
      if (identity !== managedContextIdentity) {
        managedContextIdentity = identity
        managedContextRef.current?.clear()
      }
      aiRestoreRef.current?.accessChanged()
      if (runtimeStarted) void aiRestoreRef.current?.start()
      suspendKnowledge()
      syncScheduler()
      scheduleReporting()
      if (!closed) for (const listener of listeners) listener({ type: 'managed:changed' })
    },
    submitted: (traceId) => review.trace({ type: 'submitted', traceId }),
    transport: options.managedTransport,
  })
  managedIdentity = () => {
    const snapshot = managed.snapshot()
    return `${snapshot.active.mode}\n${snapshot.active.apiOrigin}\n${
      snapshot.session.status === 'signed_in' ? String(snapshot.session.account?.userId ?? '') : ''
    }`
  }
  managedContextIdentity = managedIdentity()
  const managedContext = createManagedContextBridge((payload, traceId, signal) =>
    managed.summarize(payload, traceId, signal),
  )
  managedContextRef.current = managedContext
  const dataDir = managed.dataDir
  // A store purge is a durable tombstone: completed journals are harmless metadata,
  // failed journals are retried before the next workspace operation. Sanitize mixed
  // vendor JSON before those modules load so stale per-store rows never re-enter memory.
  const purgedStoreIds = new Set<string>()
  let purgeSanitizeTimer: ReturnType<typeof setTimeout> | undefined
  const initialPurgeJournals = StorePurgeJournal.all(dataDir)
  for (const journal of initialPurgeJournals) {
    try {
      // A restored/re-imported store may reuse the old id. The live registry wins:
      // never strip a store that is present, even if an old completed journal exists.
      if (storeRegistered(dataDir, journal.storeId)) {
        journal.abort()
        continue
      }
    } catch {
      continue
    }
    try {
      sanitizeVendorStoreData(dataDir, journal.storeId)
    } catch {
      // Retry is recorded in the journal; the app must still be able to open.
    }
    if (journal.state !== 'completed') purgedStoreIds.add(journal.storeId)
  }
  const schedulePurgedFileSweep = () => {
    if (!purgedStoreIds.size || purgeSanitizeTimer) return
    purgeSanitizeTimer = setTimeout(() => {
      purgeSanitizeTimer = undefined
      for (const storeId of purgedStoreIds) {
        try {
          sanitizeVendorStoreData(dataDir, storeId)
        } catch {
          // The next backend change retries; no other store is blocked.
        }
      }
    }, 0)
    purgeSanitizeTimer.unref?.()
  }
  const { Config } = loadFactory<{
    Config: new (options: { file: string }) => {
      all(): { reply: { perUidMinIntervalMs: number } }
    }
  }>('desk-v1/src/main/config.js', 'Config')
  const pacingConfig = new Config({ file: path.join(dataDir, 'config.json') })
  // 旧版固定间隔（含 60 秒）不再改写：原值留在 config.json 供审计/回退，
  // 新的随机节奏单独保存在 reply-pacing.json，首次缺失时迁移为 1～3 秒随机。
  const replyPacing = new ReplyPacingStore(dataDir, pacingConfig.all().reply.perUidMinIntervalMs)
  // 开关与关键词原文分开保存：关闭匹配不触碰 ConfigStore 中的关键词数组。
  const shopKeywords = new StoreReceptionKeywords(dataDir)
  const keywordSettings = new ReceptionKeywordSettingsStore(dataDir)
  const knowledgeRepository = createKnowledgeRepository({ directory: dataDir, workspaceId })
  const productSku = (storeId: string, productId: string, question: string) => {
    const detail = platformProducts.get(storeId, productId)
    if (!detail) return ''
    const context = selectProductSpecContext({
      storeId,
      productId,
      question,
      details: [detail],
      products: [
        {
          id: productId,
          storeId,
          productId,
          title: detail.title,
          description: '',
          specifications: '',
          price: '',
          enabled: true,
          version: 1,
          updatedAt: 0,
        },
      ],
    })
    return context.status === 'selected'
      ? context.products[0]?.skus[0]?.skuId || '__unresolved__'
      : '__unresolved__'
  }
  // 正式商品知识包只在本机拼多多通道开放；托管服务独立声明可用工具。
  const productReceptionEnabled = (storeId: string) =>
    managed.active.mode === 'local' &&
    read().stores.some((store) => store.id === storeId && store.platform === 'pdd-web')
  const liveStock: {
    current?: ReturnType<typeof createPddLearningProvider>['readProductStock']
  } = {}
  const productGuards = new Map<string, { stock?: () => string; material?: () => string }>()
  function captureProductGuard(traceId: string, kind: 'stock' | 'material', guard: () => string) {
    const previous = productGuards.get(traceId)
    productGuards.delete(traceId)
    productGuards.set(traceId, { ...previous, [kind]: guard })
    if (productGuards.size > 256) productGuards.delete(productGuards.keys().next().value!)
  }
  let policyBackfill: Promise<void> | undefined
  async function ensureShopPolicyBackfill() {
    if (!managed.canAccessWorkspace() || managed.snapshot().restartRequired) return
    await profileWriteTail
    // Listing profiles emits a backend update; querying on every render would restart the list refresh.
    policyBackfill ??= syncSavedPolicies().catch((error) => {
      policyBackfill = undefined
      throw error
    })
    await policyBackfill
  }
  const knowledge = createKnowledgeRuntime({
    repository: knowledgeRepository,
    syncShopPolicy: ensureShopPolicyBackfill,
    workspaceId,
    assertActive: () => {
      if (closed || !managed.canAccessWorkspace() || managed.snapshot().restartRequired)
        throw Error('当前账号知识库不可用，请切换工作区后重试')
    },
    stores: () => read().stores,
    modelMode: () => managed.active.mode,
    packageReceptionEnabled: productReceptionEnabled,
    chooseRestore: async () => {
      const selection = await dialog.showOpenDialog({
        title: '选择知识库备份目录（含manifest.json）',
        properties: ['openDirectory'],
      })
      return selection.canceled ? undefined : selection.filePaths[0]
    },
    changed: () => {
      if (!closed) for (const listener of listeners) listener({ type: 'knowledge:changed' })
    },
    // Only a signed-in managed session returns a projection; local mode, logout
    // and config failures resolve null so the reviewed legacy path stays intact.
    managedContextPolicy: () =>
      managed.active.mode === 'managed' ? managed.contextPolicy() : Promise.resolve(null),
    sizeContext: {
      resolve: (storeId, productId, question, thread) =>
        sizeRulesRef.current?.resolve(storeId, productId, question, thread) ??
        Promise.resolve(null),
      unavailable: () =>
        sizeRulesUnavailable
          ? `尺码规则不可用：${sizeRulesUnavailable}；未使用未经核对的尺码表，请恢复备份后重试。`
          : '',
    },
    resolveSku: productSku,
  })
  suspendKnowledge = () => {
    if (!managed.canAccessWorkspace() || managed.snapshot().restartRequired)
      knowledge.cancelCompletions()
  }
  let updateStoreNote: ((id: string, note: string) => void) | undefined
  let adoptJdStoreName: ((id: string, name: string) => void) | undefined
  const sendModes = new StoreSendModes(dataDir)
  const sendAuthorizations = new SendModeAuthorizations((id) => sendModes.read(id))
  let developerDebug: DeveloperDebugController | undefined
  let developerOnboarding: DeveloperOnboarding | undefined
  // GM 新建的模拟验收店标记只读投影给渲染层，用于点击后进入正常新店引导。
  const developerOnboardingProjection = (storeId: string) => {
    try {
      return developerOnboarding?.describe(storeId)
    } catch {
      // 服务关闭或店铺刚移除时，快照只省略模拟标记，不影响正常快照读取。
      return undefined
    }
  }
  const developerOnboardingPort: GmOnboardingPort = {
    list: () => {
      if (!developerOnboarding) throw new Error('模拟验收尚未就绪')
      return developerOnboarding.list()
    },
    create: (platform, fixture) => {
      if (!developerOnboarding) throw new Error('模拟验收尚未就绪')
      return developerOnboarding.create(platform, fixture)
    },
    seed: (storeId) => {
      if (!developerOnboarding) throw new Error('模拟验收尚未就绪')
      return developerOnboarding.seed(storeId)
    },
    verify: (storeId) => {
      if (!developerOnboarding) throw new Error('模拟验收尚未就绪')
      return developerOnboarding.verify(storeId)
    },
    export: (storeId, format) => {
      if (!developerOnboarding) throw new Error('模拟验收尚未就绪')
      return developerOnboarding.export(storeId, format)
    },
  }
  const replyMonitor = createReplyMonitorWindow({
    getParent: options.getWindow,
    create: (parent) => createWindow({ compact: true, parent }),
    load: (win) => loadRenderer(win, '/reply-monitor'),
  })
  const qcEvidence = new QcEvidenceArchive(dataDir)
  const qcTurns = new QcTurnRepository(knowledgeRepository)
  const qcSignals = new QcSignals(dataDir)
  function firstMessages(conversations: ReturnType<typeof read>['conversations']) {
    return new Map(
      conversations.map((c) => [
        JSON.stringify([c.storeId, c.uid]),
        c.messages.reduce<(typeof c.messages)[number] | undefined>(
          (first, m) => (!first || m.ts < first.ts ? m : first),
          undefined,
        ),
      ]),
    )
  }
  const qcReviewed = new QcReviewed(dataDir)
  const handoffTimes = new HandoffTimes(dataDir)
  const handoffAlerts = new HandoffAlerts(dataDir)
  const firstResponses = new FirstResponses(dataDir)
  const replySources = new ReplySources(dataDir)
  const reporting = createReportingPipeline(dataDir)
  const disposeBrowserEnvironment = registerStoreBrowserEnvironment({
    app,
    namespace: managed.partitionNamespace,
    chromiumVersion: process.versions.chrome,
    userDataDir: app.getPath('userData'),
  })
  let logWindow: BrowserWindow | undefined
  const notifyReview = () => {
    scheduleReporting()
    if (!closed) for (const listener of listeners) listener({ type: 'review:changed' })
  }
  const read = () => {
    const masked = emptySnapshot()
    masked.capabilities.modelMode = managed.active.mode
    // 本机与托管账号共用同一工作区；仅在本地后端尚未装配时使用空快照。
    const source = (backendRef.current ? backendRef.current.snapshot() : masked) as {
      config?: { reply?: Record<string, unknown> } & Record<string, unknown>
    } & Record<string, unknown>
    const snapshot = snapshotSchema.parse({
      ...source,
      // 随机回复节奏属于本工程配置，由主进程叠加到厂商快照上。
      config: {
        ...(source.config ?? masked.config),
        reply: {
          ...(source.config?.reply ?? masked.config.reply),
          pacing: replyPacing.snapshot(),
        },
        safety: {
          ...(source.config?.safety ?? masked.config.safety),
          handoffKeywordsEnabled: keywordSettings.snapshot().handoffEnabled,
          manualReplyKeywordsEnabled: keywordSettings.snapshot().manualReplyEnabled,
        },
      },
      workspaceId,
      managed: managed.snapshot(),
    })
    if (backendRef.current) shopKeywords.migrate(snapshot)
    const visibleStore = (storeId: string) => !purgedStoreIds.has(storeId)
    const pacingIds = snapshot.stores
      .filter((store) => visibleStore(store.id))
      .map((store) => store.id)
    if (backendRef.current) replyPacing.initializeStores(pacingIds)
    const visibleRows = <T extends { storeId: string }>(rows: T[]) =>
      rows.filter((row) => visibleStore(row.storeId))
    const visibleRecord = <T>(record: Record<string, T>) =>
      Object.fromEntries(Object.entries(record).filter(([storeId]) => visibleStore(storeId)))
    return {
      ...snapshot,
      pacingByStore: Object.fromEntries(pacingIds.map((id) => [id, replyPacing.snapshot(id)])),
      receptionKeywordsByStore: Object.fromEntries(
        snapshot.stores
          .filter((store) => visibleStore(store.id))
          .map((store) => [store.id, shopKeywords.read(store.id)]),
      ),
      capabilities: {
        ...snapshot.capabilities,
        sourcePlatformDevelopment: !app.isPackaged,
        // 按平台独立判断：缺某个加载项时该平台显示"缺少加载项"，其余平台不受影响。
        platforms: [
          ...snapshot.capabilities.platforms.filter((item) => item.id !== 'doudian-client'),
          ...platformAddonEntries(app.getAppPath()),
        ],
        visionModel: visionAssemblyRef.current?.snapshot() ?? defaultVisionModelSnapshot(),
      },
      stores: snapshot.stores
        .filter((store) => visibleStore(store.id))
        .map((store) => ({
          ...store,
          sendMode: sendModes.read(store.id).mode,
          aiRestore: aiRestoreRef.current?.state(store.id),
        })),
      ...(purgedStoreIds.size
        ? {
            conversations: visibleRows(snapshot.conversations),
            quality: visibleRows(snapshot.quality),
            workOrders: visibleRows(snapshot.workOrders),
            welcomeByStore: visibleRecord(snapshot.welcomeByStore),
            visionByStore: visibleRecord(snapshot.visionByStore),
            handoffByStore: visibleRecord(snapshot.handoffByStore),
            engine: visibleRecord(snapshot.engine),
            products: {
              ...snapshot.products,
              byStore: visibleRecord(snapshot.products.byStore),
            },
            auxiliary: {
              ...snapshot.auxiliary,
              drafts: visibleRows(snapshot.auxiliary.drafts),
            },
          }
        : {}),
    }
  }
  const assistStores = () => {
    if (closed) return []
    const raw = backendRef.current?.snapshot() as
      | { stores?: { id: string; storeName: string; platform: string; mallId?: string }[] }
      | undefined
    return (raw?.stores ?? []).map((store) => ({
      id: store.id,
      storeName: store.storeName,
      platform: store.platform,
      identityId: store.mallId || undefined,
    }))
  }
  const assist = createAssistRuntime({
    workspaceId,
    namespace: managed.partitionNamespace,
    getParent: options.getWindow,
    stores: assistStores,
    isActive: () => !closed && managed.canAccessWorkspace(),
    changed: () => {
      if (!closed) for (const listener of listeners) listener({ type: 'assist-platform:changed' })
    },
    createWindow: (partition) =>
      new BrowserWindow({
        width: 1200,
        height: 850,
        icon: appIconPath,
        show: false,
        autoHideMenuBar: true,
        webPreferences: {
          partition,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      }),
    identityScript: () =>
      loadFactory<{
        buildIdentityScript(options: { timeoutMs: number; refresh?: boolean }): string
      }>('desk-v1/src/adapters/pdd-identity.js', 'buildIdentityScript').buildIdentityScript({
        timeoutMs: 5000,
        refresh: true,
      }),
  })
  const review = new ReviewConsole(
    read,
    notifyReview,
    (id) => backendRef.current?.engine?.worker(id) ?? undefined,
    {
      readMode: (id) => sendModes.read(id),
      // 只按同店精确编号读取现有商品知识/平台详情，作为监控摘要的可靠来源。
      resolveProduct: (storeId, productId) => {
        let detail: ReturnType<typeof platformProducts.get> = null
        try {
          detail = platformProducts.get(storeId, productId)
        } catch {
          // 商品详情未采集或编号越界不影响回复监控的其余状态。
        }
        const binding = knowledgeRepository
          .listBindings()
          .find((row) => row.storeId === storeId && row.productId === productId)
        const canonical = binding
          ? knowledgeRepository.getCanonical(binding.canonicalId)
          : undefined
        return {
          title: detail?.title || binding?.title || canonical?.title || '',
          imageUrl: detail?.images[0],
        }
      },
    },
  )
  // 关闭本地服务时取消已批准但尚未发送的候选。
  const replyGuardAbort = new AbortController()
  // Share one full snapshot only within a synchronous guard check, never across checks.
  let welcomeCheckSnapshot: ReturnType<typeof read> | undefined
  const readWelcomeCheck = () => welcomeCheckSnapshot ?? read()
  const sizeCandidates = createSizeCandidateGuard({
    currentReason: (evidence) =>
      sizeRulesRef.current?.candidateCurrent(evidence) ??
      '尺码规则服务不可用，旧候选已失效；请重新生成。',
  })
  const replyValidityGate = createReplyValidityGate({
    beginRead: () => {
      welcomeCheckSnapshot = read()
    },
    readWelcome: (storeId) => {
      const setting = readWelcomeCheck().welcomeByStore[storeId]
      return setting ? normalizeWelcomeSetting(setting) : undefined
    },
    readStore: (storeId) => {
      const store = readWelcomeCheck().stores.find((row) => row.id === storeId)
      return store
        ? { online: store.runtime.online === true, aiEnabled: store.aiEnabled }
        : undefined
    },
    conversation: (storeId, uid) => {
      const messages =
        readWelcomeCheck().conversations.find((row) => row.storeId === storeId && row.uid === uid)
          ?.messages ?? []
      return {
        // 与复核窗口相同的正文口径；只比较这位买家的归档消息，不混用其他会话。
        fingerprint: JSON.stringify(
          messages.map((message) => ({
            from: message.from,
            type: message.type,
            content: message.content.replace(/\r\n?/g, '\n').normalize('NFC'),
          })),
        ),
        lastFrom: messages.at(-1)?.from ?? '',
      }
    },
    cancel: (proposal, reason) => review.cancelSending(proposal.storeId, proposal.uid, reason),
    releaseSendAuthorization: (storeId, uid) => sendAuthorizations.release(storeId, uid),
    signal: replyGuardAbort.signal,
  })
  const traceWithKnowledge = (event: unknown) => {
    const id = review.trace(event)
    if (id && event && typeof event === 'object') {
      const type = Reflect.get(event, 'type')
      if (type === 'request' || type === 'prepared') {
        knowledge.captureTrace(id, Reflect.get(event, 'knowledge'))
        const context = Reflect.get(event, 'reviewContext')
        if (context && typeof context === 'object' && Reflect.get(context, 'purpose') === 'reply')
          sizeCandidates.capture(id, Reflect.get(event, 'messages'))
      }
    }
    return id
  }
  const traceModel = (event: unknown) => {
    if (managed.active.mode === 'managed' && event && typeof event === 'object')
      return traceWithKnowledge({
        ...event,
        model: managed.snapshot().session.account?.capabilities?.model || '托管模型（待授权）',
      })
    return traceWithKnowledge(event)
  }
  const visionAssembly = createVisionModelAssembly({
    dataDir,
    safeStorage,
    assertActive: () => {
      if (closed || !managed.canAccessWorkspace() || managed.snapshot().restartRequired)
        throw Error('当前账号图片模型不可用，请切换工作区后重试')
    },
    modelSource: () => managed.active.mode,
  })
  visionAssemblyRef.current = visionAssembly
  // 压缩/改写器只构造一次，摘要与通用话术注入都经同一条 trace 记录。
  const assistedContext = createAssistedContext(traceModel)
  const sizeContext = createSizeContextPreparation(
    {
      assertActive: () => {
        if (closed) throw Error('本地服务已关闭，请重启软件')
      },
      unavailable: () =>
        sizeRulesUnavailable
          ? `尺码规则不可用：${sizeRulesUnavailable}；未使用未经核对的尺码表，请恢复备份后重试。`
          : '',
      resolve: (storeId, productId, question, thread) =>
        sizeRulesRef.current?.resolve(storeId, productId, question, thread) ??
        Promise.resolve(null),
    },
    assistedContext,
  )
  async function openLogs() {
    if (logWindow && !logWindow.isDestroyed()) {
      logWindow.show()
      logWindow.focus()
      return
    }
    const win = createWindow({ native: true, developerDebug: !app.isPackaged })
    logWindow = win
    developerDebug?.attach(win)
    win.setAlwaysOnTop(true)
    const parent = options.getWindow()
    const closeLog = () => {
      if (!win.isDestroyed()) win.destroy()
    }
    parent?.once('closed', closeLog)
    win.once('closed', () => {
      logWindow = undefined
      parent?.removeListener('closed', closeLog)
    })
    try {
      await loadRenderer(win, '/logs')
      // 首次绘制事件可能晚于页面加载；显式打开日志不能无限等待隐藏窗口绘制。
      if (!win.isDestroyed()) {
        win.show()
        win.focus()
      }
    } catch (error) {
      closeLog()
      throw error
    }
  }
  // 本机模拟店铺的数据只落在本地数据目录：主进程独占读写，渲染层只经业务快照看到结果。
  const simHub = new SimHub({ file: path.join(dataDir, 'simulator-stores.json') })
  const simStores = () => {
    if (closed) return []
    return read()
      .stores.filter((store) => store.platform === SIM_PLATFORM_ID)
      .map((store) => ({ storeId: store.id, storeName: store.note?.trim() || store.storeName }))
  }
  // 顾客模拟页只监听回环地址、只服务本机模拟店铺，地址里带本次运行的一次性口令。
  const simServer = createSimServer({
    hub: simHub,
    listStores: simStores,
    ensureStore(storeId: string) {
      const store = simStores().find((item) => item.storeId === storeId)
      if (!store) return false
      // 页面能在店铺关闭后继续加载，但消息只有在店铺打开（采集启动）后才会进入业务会话。
      if (!simHub.isOpen(storeId)) simHub.attach(storeId, store.storeName)
      return true
    },
    log: (message: string) => console.log(`[模拟顾客页] ${message}`),
  })
  const host = loadFactory<PlatformFactory>(
    'electron/platform-host.cjs',
    'createPlatformHost',
  ).createPlatformHost({
    dataDir,
    partitionNamespace: managed.partitionNamespace,
    allowExternalClient: false,
    getWindow: options.getWindow,
  })
  const platformAdapters = new Map<string, unknown>()
  const xianyuAdapters = new Map<string, XianyuAdapter>()
  let vendorManager: VendorShopManager | undefined
  let platformLayout: 'default' | 'onboarding-login' = 'default'
  const createVendorManager = host.managerFactory as (
    deps: Record<string, unknown>,
  ) => VendorShopManager
  const operationAdapters = new Map<string, unknown>()
  const platformWrites = new PlatformWriteCoordinator()
  if (!app.isPackaged) {
    developerDebug = createDeveloperDebugController({
      workspaceId,
      appVersion: app.getVersion(),
      getLogWindow: () => logWindow,
      isWorkspaceActive: () => !closed && managed.canAccessWorkspace(),
      stores: () =>
        read().stores.map((store) => ({
          id: store.id,
          storeName: store.storeName,
          platform: store.platform,
          open: store.runtime.open,
          online: store.runtime.online,
          authenticated: store.runtime.authenticated ?? null,
          aiEnabled: store.aiEnabled,
          sendMode: store.sendMode ?? 'review',
        })),
      logs: () => review.snapshot().logs,
      onboarding: developerOnboardingPort,
      getStoreWebContents: (storeId) => vendorManager?.webContentsOf?.(storeId) ?? null,
      openExternal: (url) => shell.openExternal(url),
      // Bundled main lives in dist-electron; the debug CMD starts at the source project root.
      ptyCwd: () => bundledProjectRoot,
    })
  }
  const platformProducts = createKnowledgePlatformProducts({
    repository: knowledgeRepository,
    assertActive: () => assertActive(),
    assertStore: (storeId) => {
      if (!providerStore(storeId)) throw Error('店铺已移除')
    },
  })
  const productReply = createProductReply({
    repository: knowledgeRepository,
    assertStore: knowledge.assertStore,
    resolveSku: productSku,
    packageReceptionEnabled: productReceptionEnabled,
    mode: () => managed.active.mode,
    managedSupported: () => managed.snapshot().session.account?.capabilities?.productTools === true,
    managed: managed.productReply,
    bindManagedId: (messages, client_request_id) =>
      managedContext.bind({ messages, client_request_id }).client_request_id,
    stockSupported: (storeId) =>
      providerStore(storeId)?.platform === 'pdd-web' &&
      !!liveStock.current &&
      (managed.active.mode === 'local' ||
        managed.snapshot().session.account?.capabilities?.productStock === true),
    readLiveStock: (input) => {
      if (!liveStock.current) throw Error('拼多多库存读取尚未就绪')
      return liveStock.current(input)
    },
    captureStockGuard: (traceId, guard) => captureProductGuard(traceId, 'stock', guard),
    captureDeterministicSpec: (traceId) => sizeCandidates.capture(traceId, []),
    captureMaterialGuard: (traceId, guard) => captureProductGuard(traceId, 'material', guard),
    storeLabel: (storeId) =>
      read().stores.find((store) => store.id === storeId)?.storeName ?? storeId,
    fingerprint: (storeId, uid, captured) => {
      const archive =
        read().conversations.find((row) => row.storeId === storeId && row.uid === uid)?.messages ??
        []
      return JSON.stringify(unobservedConversationMessages(archive, captured))
    },
    capture: knowledge.captureProductTrace,
    trace: traceModel,
    changed: notifyReview,
  })
  /** 京东客服：同一登录分区的隐藏咚咚页负责收消息与信封发送（见 electron/jd/kf-*.ts）。 */
  const jdChat = createJdKfChatHost({
    partitionFor: (storeId) => assistPartition(managed.partitionNamespace, storeId, 'jd'),
    getParent: options.getWindow,
    // 客服页是原生视图，界面层看不到它的状态；只记页面加载与展示切换，便于排查。
    logger: {
      debug() {},
      info: (message) => console.log(`[京麦客服] ${message}`),
      warn: (message) => console.warn(`[京麦客服] ${message}`),
      error: (message) => console.error(`[京麦客服] ${message}`),
    },
  })
  const jdAdapters = new Map<string, JdKfAdapter>()
  const jdOpenRetry = new Map<string, number>()
  const closeJdChat = (storeId: string) => {
    const adapter = jdAdapters.get(storeId)
    if (adapter) {
      adapter.dispose()
      jdAdapters.delete(storeId)
    }
    jdChat.close(storeId)
  }
  const jdAdapterFor = (store: { id: string; storeName?: string; platform: string }) => {
    const existing = jdAdapters.get(store.id)
    if (existing) return existing
    const adapter = createJdKfPlatformAdapter({
      store,
      getWebContents: () => jdChat.page(store.id) ?? null,
      ensurePage: () => jdChat.ensure(store),
      // 发送失败的具体原因只看界面看不到；主进程日志留一条便于排查。
      logger: {
        debug() {},
        info: (message) => console.log(`[京麦客服] ${message}`),
        warn: (message) => console.warn(`[京麦客服] ${message}`),
        error: (message) => console.error(`[京麦客服] ${message}`),
      },
      // 登录态从无到有时补跑一次打开流程，消息监控才会按新状态启动。
      onAuthenticated: () => {
        const now = Date.now()
        if (now - (jdOpenRetry.get(store.id) ?? 0) < 60_000) return
        jdOpenRetry.set(store.id, now)
        const current = backendRef.current
        if (!current || closed) return
        void current.execute({ action: 'open-store', storeId: store.id }).catch(() => undefined)
      },
    })
    jdAdapters.set(store.id, adapter)
    return adapter
  }

  const backend = loadFactory<BackendFactory>(
    'electron/backend.cjs',
    'createBackend',
  ).createBackend({
    dataDir,
    fetchImpl: createKnowledgeModelFetch(),
    // 项目自有平台 id 由这里注入，拼多多/抖店等真实平台的默认清单不受影响。
    extraPlatforms: [
      ...merchantWebEntries,
      { id: SIM_PLATFORM_ID, label: SIM_PLATFORM_LABEL },
      { id: XIANYU_PLATFORM_ID, label: XIANYU_PLATFORM_NAME },
    ],
    adapterFactory: (
      store: { id: string; storeName?: string; platform: string },
      deps: unknown,
    ) => {
      let adapter: unknown
      if (store.platform === SIM_PLATFORM_ID) {
        adapter = createSimAdapter(store, simHub)
      } else if (store.platform === XIANYU_PLATFORM_ID) {
        // 闲鱼页面由厂商 ShopWindowManager 按 desk-v1 的 entryUrl 建好；
        // 适配器只拿同一店铺的 WebContents 注入桥，不另开窗口。
        const xianyu = createXianyuPlatformAdapter({
          store,
          getWebContents: () => vendorManager?.webContentsOf?.(store.id) ?? null,
          logger: (deps as { logger?: unknown } | undefined)?.logger,
          // 扫码后走完整打开流程，包含店名/卖家身份回填和登录状态通知；
          // 直接调用厂商 manager 会绕过外层身份同步，留下临时店名。
          onAuthenticated: () => {
            const current = backendRef.current
            if (!current || closed) return
            void current.execute({ action: 'open-store', storeId: store.id }).catch(() => undefined)
          },
        })
        xianyuAdapters.set(store.id, xianyu)
        adapter = xianyu
      } else if (store.platform === JD_KF_PLATFORM_ID) {
        // 京麦客服走咚咚网页版的信封发送，不使用厂商适配器表（那里没有 jd）。
        adapter = jdAdapterFor(store)
      } else {
        // 必须先做文案改写再交给厂商工厂：厂商适配器表里没有 sim-local，未知平台会直接抛错。
        adapter = configureDomTextAdapter(
          store.platform,
          host.adapterFactory(store, deps),
          undefined,
          (uid, text) => sendAuthorizations.consume(store.id, uid, text),
        )
      }
      platformAdapters.set(store.id, adapter)
      if (store.platform === 'pdd-web') {
        const coordinated = platformWrites.bind(store.id, adapter)
        operationAdapters.set(store.id, coordinated.operations)
        return coordinated.backend
      }
      return adapter
    },
    managerFactory: createSimManagerFactory(
      (deps) => {
        vendorManager = createVendorManager(deps)
        const delegate = vendorManager
        if (delegate.layoutViews) {
          delegate.layoutViews = withXianyuInitialViewport(
            delegate.layoutViews,
            options.getWindow,
            () => platformLayout,
          )
        }
        const registry = deps.registry as {
          get(id: string): { id: string; platform: string; note?: string } | null
          list(): { id: string; platform: string }[]
          update(
            id: string,
            patch: { platform: string; aiEnabled: boolean } | { note: string },
          ): unknown
        }
        updateStoreNote = (id, note) => {
          const previous = registry.get(id)?.note || ''
          if (previous === note) return
          try {
            registry.update(id, { note })
          } catch (error) {
            // The registry sets memory before its atomic file write. Restore the old value on failure.
            try {
              registry.update(id, { note: previous })
            } catch {
              /* memory is already restored */
            }
            throw error
          }
        }
        // 京麦登录核验后只补默认店名；商家自己改过的备注保持不动。
        adoptJdStoreName = (id, name) => {
          const store = registry.get(id)
          if (!store || store.platform !== 'jd' || !updateStoreNote) return
          const note = (store.note ?? '').trim()
          if (note && note !== merchantWebPlatforms.jd.label) return
          if (note === name) return
          updateStoreNote(id, name)
          notifyReview()
        }
        const legacy: Record<string, string> = {
          'doudian-client': 'doudian-web',
          'pdd-client': 'pdd-web',
          jingmai: 'jd',
        }
        for (const store of registry.list()) {
          const platform = legacy[store.platform]
          if (platform) registry.update(store.id, { platform, aiEnabled: false })
        }
        const manual = (id: string) => isMerchantWebPlatform(registry.get(id)?.platform ?? '')
        return {
          async open(id: string) {
            if (!manual(id)) return delegate.open?.(id)
            const store = registry.get(id)
            if (!store) throw Error('店铺不存在')
            await assist.openBackend(store)
            if (store.platform !== JD_KF_PLATFORM_ID) return
            // 隐藏的咚咚页先准备，但不等它把网络跑完：登录态由适配器轮询回写，
            // 就绪后 onAuthenticated 会补跑一次打开流程。
            const preparing = jdAdapterFor(store)
              .ensure()
              .catch(() => undefined)
            await Promise.race([
              preparing,
              new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, 7_000)
                timer.unref?.()
              }),
            ])
          },
          stateOf(id: string) {
            if (!manual(id)) return delegate.stateOf?.(id)
            const platform = registry.get(id)?.platform
            const jd = platform === JD_KF_PLATFORM_ID ? jdAdapters.get(id) : undefined
            const authenticated = jd ? jd.authenticated() : null
            return {
              open: assist.isBackendOpen(id),
              online: authenticated === true,
              authenticated,
              awaitingClient: false,
              lastError: jd?.lastFailure?.detail ?? '',
            }
          },
          close(id: string) {
            if (!manual(id)) return delegate.close?.(id)
            closeJdChat(id)
            assist.closeStore(id)
          },
          closeAll() {
            for (const store of registry.list()) {
              if (!manual(store.id)) continue
              closeJdChat(store.id)
              assist.closeStore(store.id)
            }
            delegate.closeAll?.()
          },
        }
      },
      simHub,
      {
        // 闲鱼适配器的 readiness 结果是登录态的唯一来源；未检查过时保持 null。
        authenticatedFor: (storeId) => xianyuAdapters.get(storeId)?.authenticated() ?? null,
        // 打开店铺后从 cookie 读登录名回填店名；页面聊天区昵称可能被打码。
        identityFor: async (storeId) => (await xianyuAdapters.get(storeId)?.identity()) ?? null,
      },
    ),
    safeStorage,
    // 每次等待按买家当前模式抽取一次间隔；厂商侧缓存同一次等待的值。
    resolveUidIntervalMs: createUidIntervalResolver((storeId) => replyPacing.snapshot(storeId)),
    modelMode: managed.active.mode,
    managedChat: (
      payload: { client_request_id: string; messages: unknown },
      requestOptions: { signal?: AbortSignal; traceId?: string },
    ) => managed.chat(payload, requestOptions),
    // 在后端记录诊断前确定请求号，使摘要父ID、HTTP正文与失败提示保持一致。
    resolveManagedRequestId: (messages: unknown, requestId: string) =>
      managedContext.bind({ client_request_id: requestId, messages }).client_request_id,
    managedReady: () => managed.ready(),
    managedCapabilities: () => managed.capabilities(),
    localVisionSupport: localVisionCapability,
    knowledgePorts: createKnowledgeCompatibilityPorts(knowledgeRepository),
    knowledgeContext: knowledge.context,
    resolveProductContext: knowledge.resolveProductContext,
    productReply: (input: Parameters<typeof productReply>[0]) =>
      answerGroupReply(input, knowledge, (id) => providerStore(id)?.platform === 'pdd-web') ??
      productReply(input),
    onKnowledgeModel: (port: KnowledgeModelPort) => {
      const basePort: KnowledgeModelPort = {
        complete: createKnowledgeModelCompletion({
          complete: port.complete,
          mode: () => managed.active.mode,
          snapshot: () => backendRef.current?.snapshot(),
        }),
        receptionBusy: () =>
          review
            .snapshot()
            .traces.some(
              (trace) =>
                trace.purpose === 'reply' && !trace.completedAt && !trace.error && !trace.reply,
            ),
        // Keep bulk learning below the managed service's standard five-per-minute ceiling.
        minimumIntervalMs: () => (managed.active.mode === 'managed' ? 13000 : 0),
        identity: () =>
          JSON.stringify(
            managed.active.mode === 'managed'
              ? [
                  'managed',
                  managed.active.apiOrigin,
                  managed.snapshot().session.account?.capabilities?.model ?? 'unavailable',
                ]
              : ['local', read().config.ai.baseUrl, read().config.ai.model],
          ),
        vision: () =>
          managed.active.mode === 'managed'
            ? {
                supported: managed.snapshot().session.account?.capabilities?.vision === true,
                maxImages: Math.max(
                  0,
                  Math.min(4, managed.snapshot().session.account?.capabilities?.maxImages ?? 0),
                ),
                reason: '当前托管账号未提供图片学习能力',
              }
            : port.vision(),
      }
      const visionPort = visionAssembly.wrap(basePort)
      knowledge.setModel(
        managed.active.mode === 'managed'
          ? createManagedLearningPort({
              // Managed learning bypasses the local vision wrapper so its
              // pre-base isCurrent check cannot create a submitted checkpoint
              // before the vendor managed queue runs.
              base: basePort,
              repository: knowledgeRepository,
              platformForStore: (storeId) =>
                read().stores.find((store) => store.id === storeId)?.platform,
              policy: (input) => managed.learningPolicy(input),
              assertReady: () => {
                if (closed || !managed.canAccessWorkspace() || managed.snapshot().restartRequired)
                  throw Error('当前账号知识库不可用，请切换工作区后重试；学习请求未发送')
                if ((localBackend.snapshot() as { modelIssue?: unknown }).modelIssue)
                  throw Error(
                    '当前托管 AI 存在持久暂停提示，学习请求未发送；请先按现有流程核对原请求，不会自动清除或重试',
                  )
                managed.ready()
              },
            })
          : visionPort,
      )
    },
    // 每次引擎读取配置时叠加开关；自定义本店关键词仍由厂商 handoff 记录优先。
    resolveKeywordSafety: (
      safety: { handoffKeywords: string[]; manualReplyKeywords: string[] },
      customKeywords: string[] | undefined,
      storeId?: string,
    ) =>
      storeId
        ? shopKeywords.effective(storeId)
        : resolveReceptionKeywordSafety(safety, customKeywords, keywordSettings.snapshot()),
    prepareModelContext: (input: Parameters<typeof assistedContext>[0]) => {
      // 托管模式把摘要交给服务端免费内部接口；本机 Key 模式仍走当前模型完成器。
      const prepared = withCurrentProductOptions(
        knowledge.preparePackageContext(input),
        (storeId, productId) =>
          knowledgeRepository.replyBinding(storeId, productId, '')
            ? platformProducts.get(storeId, productId)
            : null,
      )
      return managed.active.mode === 'managed'
        ? managedContext.prepare(sizeContext, prepared)
        : sizeContext(prepared)
    },
    resolveConversationThread: createConversationThread(() => read().conversations),
    beforeSend: (proposal: SendProposal) => {
      const answerGroupReason = proposal.invalidReason
      knowledge.guardProposal(proposal)
      if (answerGroupReason) {
        const knowledgeReason = proposal.invalidReason
        proposal.invalidReason = () => answerGroupReason() || knowledgeReason?.() || ''
      }
      sizeCandidates.attach(proposal)
      const guards = proposal.traceId ? productGuards.get(proposal.traceId) : undefined
      if (guards) {
        const previous = proposal.invalidReason
        proposal.invalidReason = () => previous?.() || guards.stock?.() || guards.material?.() || ''
      }
      const current = read()
      const welcome = current.welcomeByStore[proposal.storeId]
      const greeting =
        proposal.welcome &&
        welcome &&
        welcome.version === proposal.welcome.version &&
        welcome.version > 0
          ? welcome.text.trim()
          : ''
      const sizeTextReason = sizeCandidates.finalTextReason(proposal, greeting)
      if (sizeTextReason) {
        review.rejectFinalText(proposal.storeId, proposal.uid, sizeTextReason)
        return false
      }
      // 统一确认门放行后，将会话与欢迎配置的有效性检查绑定到实际发送。
      const decide = async () => {
        const approved = await review.propose(proposal)
        return approved ? replyValidityGate(proposal, true) : false
      }
      const decision =
        read().stores.find((store) => store.id === proposal.storeId)?.platform === 'pdd-web'
          ? sendAuthorizations.authorize(proposal, decide)
          : decide()
      // 新候选只显示不抢焦点的小监控窗，批准及自动模式均由统一发送门复核。
      void replyMonitor.open().catch(() => notifyReview())
      return Promise.resolve(decision).then((approved) => {
        if (approved && proposal.traceId) {
          try {
            const product = review.snapshot().traces.find((t) => t.id === proposal.traceId)?.product
            qcEvidence.approve(proposal, knowledge.traceCitations(proposal.traceId), product)
          } catch {
            console.warn('质检引用记录暂不可用')
          }
        }
        return approved
      })
    },
    onModelTrace: traceModel,
    onRuntimeEvent: (event: unknown) => {
      try {
        qcEvidence.observe(event)
      } catch {
        console.warn('质检引用记录失败')
      }
      try {
        qcSignals.observe(event)
      } catch {
        console.warn('质检风险记录失败')
      }
      try {
        replySources.observe(event)
      } catch {
        console.warn('回复来源保存失败')
      }
      try {
        firstResponses.observe(event)
      } catch {
        console.warn('首响记录保存失败')
      }
      try {
        handoffTimes.observe(event)
        if (
          backendRef.current &&
          managed.canAccessWorkspace() &&
          event &&
          typeof event === 'object' &&
          'uid' in event &&
          ['reply:transfer', 'reply:needs-manual', 'reply:sent', 'message:in'].includes(
            String(Reflect.get(event, 'type')),
          )
        ) {
          const row = read().conversations.find(
            (c) => c.uid === event.uid && c.storeId === Reflect.get(event, 'storeId'),
          )
          if (row) handoffAlerts.sync([row], event)
        }
      } catch {
        console.warn('人工处理时效记录失败')
      }
      review.event(event)
      void aiRestoreRef.current?.event(event)
      if (event && typeof event === 'object') {
        const type = Reflect.get(event, 'type')
        if (type === 'reply:review-result') {
          const storeId = Reflect.get(event, 'storeId'),
            uid = Reflect.get(event, 'uid')
          if (typeof storeId === 'string' && typeof uid === 'string')
            sendAuthorizations.release(storeId, uid)
        }
        if (type === 'reply:error') void replyMonitor.open().catch(() => notifyReview())
      }
    },
    allowExternalClient: false,
    onEvent(event: unknown) {
      if (closed || !event || typeof event !== 'object') return
      const type = Reflect.get(event, 'type')
      if (typeof type !== 'string') return
      if (type.startsWith('shop:')) developerDebug?.syncAllPopupPolicies()
      const revision: unknown = Reflect.get(event, 'revision')
      const safeEvent: BackendEvent = {
        type,
        ...(typeof revision === 'number' ? { revision } : {}),
      }
      if (backendRef.current) review.sync()
      scheduleReporting()
      schedulePurgedFileSweep()
      for (const listener of listeners) listener(safeEvent)
    },
  })
  backendRef.current = backend
  const initialPacingStores = snapshotSchema.pick({ stores: true }).parse(backend.snapshot()).stores
  replyPacing.initializeStores(
    initialPacingStores.filter((store) => !purgedStoreIds.has(store.id)).map((store) => store.id),
  )
  async function syncSavedPolicies(storeId?: string) {
    if (
      closed ||
      !managed.canAccessWorkspace() ||
      managed.snapshot().restartRequired ||
      knowledgeRepository.readOnly
    )
      return
    const state = profilesSchema.parse(
      resultSchema.parse(await localBackend.execute({ action: 'list-model-profiles' })).data,
    )
    if (closed || !managed.canAccessWorkspace() || managed.snapshot().restartRequired) return
    const shops = read().stores.filter((s) => !storeId || s.id === storeId)
    let changed = false
    for (const shop of shops) {
      if (syncShopPolicyAnswers(knowledgeRepository, shop.id, savedShopPolicy(state, shop.id)))
        changed = true
    }
    if (changed) for (const listener of listeners) listener({ type: 'knowledge:changed' })
  }
  let profileWriteTail = Promise.resolve()
  const localBackend = backend
  read() // Freeze existing shops before a legacy global setting can change.
  // 主进程串行化关键词读改写，避免两个失焦保存交错时用同一旧 expected 覆盖。
  let keywordSaveQueue: Promise<unknown> = Promise.resolve()
  function serialKeywordSave<T>(job: () => Promise<T>): Promise<T> {
    const next = keywordSaveQueue.then(job, job)
    keywordSaveQueue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
  function saveScopedKeywords(
    storeId: string | undefined,
    values: Record<string, unknown>,
  ): BackendResult {
    assertActive()
    const snap = read()
    if (!storeId || !snap.stores.some((store) => store.id === storeId))
      throw Error('请选择当前工作区的店铺')
    const data = shopKeywords.save(storeId, values)
    notifyKeywordSettingsChanged()
    return { status: 'ok', message: '本店关键词已保存', data }
  }
  // Older sync backups refer only to buyer handoff. Restore that part as an independent copy.
  function saveLegacyShopHandoff(storeId: string | undefined, values: Record<string, unknown>) {
    const snap = read()
    if (!storeId || !snap.stores.some((store) => store.id === storeId))
      throw Error('请选择当前工作区的店铺')
    const current = shopKeywords.read(storeId)
    if (values.mode !== 'custom' && values.mode !== 'inherit') throw Error('本店关键词模式无效')
    const keywords =
      values.mode === 'custom'
        ? normalizeReceptionKeywords(values.keywords, 'handoff')
        : snap.config.safety.handoffKeywords
    const handoffEnabled =
      values.mode === 'custom'
        ? values.enabled !== false
        : snap.config.safety.handoffKeywordsEnabled
    const rest = { ...current }
    delete rest.keywordGroups
    const groups =
      values.mode === 'custom' && values.keywordGroups !== undefined
        ? { keywordGroups: values.keywordGroups }
        : {}
    return saveScopedKeywords(storeId, {
      expected: current,
      next: { ...rest, ...groups, keywords, handoffEnabled },
    })
  }
  function notifyKeywordSettingsChanged() {
    if (!closed) for (const listener of listeners) listener({ type: 'backend:changed' })
  }
  async function saveReceptionKeywordCommand(
    rawValues: Record<string, unknown>,
  ): Promise<BackendResult> {
    const input = parseReceptionKeywordSaveInput(rawValues)
    return serialKeywordSave(async () => {
      if (closed) throw new Error('本地服务已关闭')
      if (input.mode === 'enabled') {
        const saved = keywordSettings.saveEnabled(input.kind, input.enabled, input.expectedEnabled)
        if (saved.changed) notifyKeywordSettingsChanged()
        return {
          status: 'ok' as const,
          message: '保存成功',
          data: {
            kind: input.kind,
            enabled:
              input.kind === 'handoff'
                ? saved.settings.handoffEnabled
                : saved.settings.manualReplyEnabled,
            changed: saved.changed,
          },
        }
      }
      const keywords = normalizeReceptionKeywords(input.keywords, input.kind)
      // CAS compares the exact loaded record, including legacy spaces/duplicates.
      // Normalize only the replacement; otherwise valid older lists can never be edited.
      const expected = input.expectedKeywords
      const source = localBackend.snapshot() as {
        config?: { safety?: { handoffKeywords?: string[]; manualReplyKeywords?: string[] } }
      }
      const current =
        input.kind === 'handoff'
          ? (source.config?.safety?.handoffKeywords ?? [])
          : (source.config?.safety?.manualReplyKeywords ?? [])
      if (
        current.length !== expected.length ||
        current.some((word, index) => word !== expected[index])
      )
        throw new Error(
          `${input.kind === 'handoff' ? '全局人工关键词' : '客服接管关键词'}已更新，请载入已保存关键词后再修改`,
        )
      const unchanged =
        current.length === keywords.length &&
        current.every((word, index) => word === keywords[index])
      if (!unchanged) {
        if (input.kind === 'handoff')
          await localBackend.execute({
            action: 'save-config',
            screenId: 'UX08',
            values: { handoffKeywords: keywords },
          })
        else
          await localBackend.execute({
            action: 'save-config',
            screenId: MANUAL_REPLY_KEYWORDS_SCREEN,
            values: { keywords, expectedKeywords: expected },
          })
      }
      return {
        status: 'ok' as const,
        message: '保存成功',
        data: { kind: input.kind, keywords, changed: !unchanged },
      }
    })
  }
  const aiPreferences = new StoreAiPreferences(dataDir)
  const aiRestore = new AiStateRestore({
    preferences: aiPreferences,
    stores: () => {
      const raw = localBackend.snapshot() as { stores?: AiRestoreStore[] }
      return raw.stores ?? []
    },
    allowed: () =>
      !closed &&
      managed.canAccessWorkspace() &&
      !managed.snapshot().restartRequired &&
      (managed.active.mode === 'local' || managed.snapshot().session.status === 'signed_in'),
    verifyIdentity: async (id) => {
      const adapter = platformAdapters.get(id)
      if (!adapter || typeof adapter !== 'object') return undefined
      const reader: unknown = Reflect.get(adapter, 'readIdentity')
      if (typeof reader !== 'function') return undefined
      const fresh: unknown = await Reflect.apply(reader, adapter, [{ refresh: true }])
      if (
        !fresh ||
        typeof fresh !== 'object' ||
        Reflect.get(fresh, 'authenticated') !== true ||
        Reflect.get(fresh, 'identityError')
      )
        return undefined
      const mallId: unknown = Reflect.get(fresh, 'mallId'),
        customerServiceId: unknown = Reflect.get(fresh, 'customerServiceId')
      const store = (localBackend.snapshot() as { stores?: AiRestoreStore[] }).stores?.find(
        (row) => row.id === id,
      )
      if (
        !store ||
        typeof mallId !== 'string' ||
        !mallId.trim() ||
        typeof customerServiceId !== 'string' ||
        !customerServiceId.trim()
      )
        return undefined
      return { platform: store.platform, mallId, customerServiceId }
    },
    modelBlocked: () => Boolean((localBackend.snapshot() as { modelIssue?: unknown }).modelIssue),
    execute: (command) => localBackend.execute(command),
    changed: () => {
      if (!closed) for (const listener of listeners) listener({ type: 'backend:changed' })
    },
  })
  aiRestoreRef.current = aiRestore
  const productCatalog = createProductCatalog({
    directory: dataDir,
    getPlatformProduct: platformProducts.get,
    execute: (command) => localBackend.execute(command),
    assertActive: () => {
      if (closed || !managed.canAccessWorkspace()) throw Error('商品知识工作区已关闭或不可访问')
    },
    assertStore: (storeId) => {
      const snapshot = snapshotSchema.parse({
        ...(localBackend.snapshot() as Record<string, unknown>),
        workspaceId,
      })
      if (!snapshot.stores.some((store) => store.id === storeId)) throw Error('店铺不存在')
    },
  })
  const sizeRulesAssembly = createSizeRulesAssembly(() =>
    createSizeRulesService({
      directory: dataDir,
      assertActive: () => {
        if (closed || !managed.canAccessWorkspace()) throw Error('尺码规则工作区已关闭或不可访问')
      },
      // Uses the current real product directory; tests inject a synthetic port instead.
      checkBinding: async (binding) => {
        try {
          for (let offset = 0; offset <= 10000; offset += 200) {
            const page = await productCatalog.list(binding.storeId, {
              offset,
              limit: 200,
              query: binding.productId,
            })
            if (page.items.some((row) => row.productId === binding.productId)) return 'valid'
            if (!page.items.length || offset + 200 >= page.total) return 'missing'
          }
          return 'missing'
        } catch {
          return 'error'
        }
      },
    }),
  )
  sizeRulesRef.current = sizeRulesAssembly.service
  sizeRulesUnavailable = sizeRulesAssembly.error
  const replyClient = backend.engine?.aiClient
  if (replyClient) {
    installStockReplyGuard(replyClient, (traceId) => productGuards.get(traceId)?.stock?.() === '')
    installSizeReplyGuard(
      replyClient,
      {
        resolve: (storeId, productId, question, thread) =>
          sizeRulesAssembly.resolve(storeId, productId, question, thread),
      },
      {
        onGuardedReply: (traceId, reply) => sizeCandidates.captureReply(traceId, reply),
      },
    )
  }
  let reportingQueued = false
  scheduleReporting = () => {
    if (reportingQueued || closed || !managed.canAccessWorkspace()) return
    reportingQueued = true
    queueMicrotask(() => {
      reportingQueued = false
      if (closed || !managed.canAccessWorkspace()) return
      reporting.observe(snapshotSchema.parse({ ...read(), review: review.snapshot() }))
    })
  }
  const assertActive = () => {
    if (closed) throw new Error('本地服务已关闭，请重启软件')
  }
  const providerStore = (id: string) => {
    assertActive()
    const raw = localBackend.snapshot() as {
      stores?: {
        id: string
        storeName: string
        platform: string
        mallId?: string
        aiEnabled: boolean
      }[]
    }
    return raw.stores?.find((store) => store.id === id)
  }
  // 源码 GM 的模拟验收：真实平台仍是 sim-local，元数据只用于标记用户选择的模拟平台/样例。
  if (!app.isPackaged) {
    developerOnboarding = createDeveloperOnboarding({
      directory: dataDir,
      repository: knowledgeRepository,
      assertActive,
      getStore: (storeId) => {
        const store = providerStore(storeId)
        return store
          ? { id: store.id, platform: store.platform, storeName: store.storeName }
          : undefined
      },
      createStore: async (storeName) => {
        const result = resultSchema.parse(
          await localBackend.execute({
            action: 'add-store',
            values: { platform: SIM_PLATFORM_ID, storeName },
          }),
        )
        const id = (result.data as { id?: unknown }).id
        if (typeof id !== 'string' || !id) throw new Error('添加模拟店铺未返回有效编号')
        if (providerStore(id)?.platform !== SIM_PLATFORM_ID) throw new Error('模拟店铺平台校验失败')
        return id
      },
      changed: () => {
        if (!closed) for (const listener of listeners) listener({ type: 'knowledge:changed' })
      },
    })
  }
  /**
   * 普通知识管线里的模拟样例入口：打包版、未登记店铺和真实平台都在主进程拒绝。
   * 只有源码 GM 创建并登记为 sim-local 的店铺才会返回固定样例文件。
   */
  const developerSimulationSources = (storeId: string) => {
    if (app.isPackaged) throw new Error('模拟样例读取仅在源码调试模式可用')
    if (!developerOnboarding) throw new Error('模拟验收尚未就绪')
    return developerOnboarding.sources(storeId)
  }
  // 平台事实归属于店铺本身；软件账号不再参与来源键，避免登录前后同一店铺被拆成两套数据。
  const accountId = () => 'local'
  const openStoreBackend = createStoreBackendOpener({
    assertActive,
    getStore: providerStore,
    open: (store) => assist.openBackend(store),
    close: assist.closeStore,
  })
  const providerOptions = {
    namespace: managed.partitionNamespace,
    getStore: providerStore,
    getAdapter: (id: string) => platformAdapters.get(id),
    accountId,
    assertActive,
    identityScript: () =>
      loadFactory<{ buildIdentityScript(input: { timeoutMs: number; refresh: boolean }): string }>(
        'desk-v1/src/adapters/pdd-identity.js',
        'buildIdentityScript',
      ).buildIdentityScript({ timeoutMs: 5000, refresh: true }),
  }
  const learningProvider = createPddLearningProvider(providerOptions)
  liveStock.current = learningProvider.readProductStock
  const { daily: knowledgeDaily } = createKnowledgePipelineAssembly({
    workspaceId,
    repository: knowledgeRepository,
    knowledge,
    provider: learningProvider,
    jdProvider: createJdCollectionProvider({
      getPage: (id) => (providerStore(id)?.platform === 'jd' ? assist.backendPage(id) : undefined),
      createReadWindow: (session) =>
        new BrowserWindow({
          show: false,
          width: 1440,
          height: 900,
          webPreferences: {
            session,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
          },
        }),
      diagnose: (storeId, text) => review.event({ type: 'collection:jd-login', storeId, text }),
      onStoreName: (storeId, name) => adoptJdStoreName?.(storeId, name),
    }),
    xianyuCatalog: createXianyuKnowledgePort(
      (id) => xianyuAdapters.get(id),
      (id) => providerStore(id)?.mallId,
    ),
    assertActive,
    getStore: providerStore,
    conversations: () => read().conversations,
    dailyAvailable: () => runtimeStarted && !closed && managed.canAccessWorkspace(),
    dailyStores: () =>
      read()
        .stores.filter(
          (store) =>
            store.platform === 'pdd-web' &&
            store.runtime.authenticated === true &&
            store.runtime.open,
        )
        .map((store) => store.id),
    changed: () => {
      if (!closed) for (const listener of listeners) listener({ type: 'knowledge:changed' })
    },
    onJdCollectionLog: (storeId, text) =>
      review.event({ type: 'collection:jd-import', storeId, text }),
    recognizeImage: options.recognizeKnowledgeImage,
    simulationSources: developerSimulationSources,
  })
  const { learning } = createKnowledgeLearningAssembly({
    directory: dataDir,
    workspaceId,
    repository: knowledgeRepository,
    platformProducts,
    provider: learningProvider,
    backend: { execute: (command) => localBackend.execute(command) },
    getStore: providerStore,
    hasAdapter: (storeId) => platformAdapters.has(storeId),
    assertActive,
  })
  const orderProvider = createPddOrderProvider(providerOptions)
  const orders = new PlatformOrderService({ directory: dataDir, workspaceId, port: orderProvider })
  const featureParent = options.getWindow()
  const closeFeatureWindows = () => {
    learningProvider.dispose()
    orderProvider.dispose()
  }
  featureParent?.once('closed', closeFeatureWindows)
  const storeSync = createStoreSync({
    directory: path.join(dataDir, 'store-sync-backups'),
    port: {
      snapshot: read,
      assertActive,
      execute: async (command) => {
        assertActive()
        if (command.workspaceId !== workspaceId) throw new Error('工作区已改变，请刷新')
        if (['save-product', 'remove-product', 'import-products'].includes(command.action))
          throw Error('商品跨店同步请在知识库明确关联目标商品；旧复制及回滚不再改写共享知识')
        if (command.action === 'save-store-handoff')
          return saveLegacyShopHandoff(command.storeId, command.values)
        const { workspaceId: _workspaceId, ...raw } = command
        void _workspaceId
        const result = resultSchema.parse(await localBackend.execute(raw))
        assertActive()
        return result
      },
    },
  })
  const scheduler = createFileScheduler({
    timedTasksEnabled: false,
    workspaceId,
    directory: dataDir,
    validateTask: (task) => {
      assertActive()
      const snapshot = read()
      if (!snapshot.stores.some((store) => store.id === task.storeId))
        throw new Error('店铺不存在或已移除')
    },
    capability: (task) => {
      if (closed || !managed.canAccessWorkspace()) return '当前账号工作区不可用'
      const snapshot = read()
      const store = snapshot.stores.find((store) => store.id === task.storeId)
      if (!store) return '店铺不存在或已移除'
      if (store.platform !== 'pdd-web') return '当前平台原生接待操作尚未接通；任务未发送'
      return ''
    },
  })
  const automation = createFileReceptionAutomation({
    directory: dataDir,
    scheduler,
    encryption: safeStorage,
  })
  const operationsProvider = createPddOperationsProvider({
    ...providerOptions,
    workspaceId,
    getAdapter: (id: string) => operationAdapters.get(id),
    withExclusive: (storeId, operation) => platformWrites.exclusive(storeId, operation),
    transferKeywords: (storeId) => shopKeywords.effective(storeId).handoffKeywords,
  })
  const operations = new ReceptionOperationsService({
    workspaceId,
    stores: () =>
      read()
        .stores.filter((store) => store.platform === 'pdd-web')
        .map((store) => store.id),
    scheduler,
    automation,
    port: operationsProvider,
    isCurrent: () => !closed && managed.canAccessWorkspace(),
  })
  const purgePorts: StorePurgePorts = {
    dataDir,
    knowledge,
    platformLearning: learning,
    scheduler,
    automation,
    operations,
    orders,
    sizeRules: sizeRulesAssembly,
    aiPreferences,
    sendModes,
    customPhrases: new CustomPhraseStore(path.join(dataDir, 'custom-phrases')),
    clearBrowserSession: async (storeId) => {
      qcEvidence.removeStore(storeId)
      qcTurns.clear(storeId)
      qcSignals.removeStore(storeId)
      qcReviewed.mark(storeId, [])
      replyPacing.removeStore(storeId)
      shopKeywords.remove(storeId)
      handoffTimes.removeStore(storeId)
      handoffAlerts.removeStore(storeId)
      firstResponses.removeStore(storeId)
      replySources.removeStore(storeId)
      // PDD assist reuses the main store partition; non-PDD assist uses its own prefix.
      for (const partition of new Set([
        `persist:lingtu-${managed.partitionNamespace}-${storeId}`,
        `persist:lingtu-assist-${managed.partitionNamespace}-${storeId}`,
      ]))
        await session.fromPartition(partition).clearStorageData()
    },
  }
  syncScheduler = () => {
    if (!runtimeStarted || closed) return
    try {
      if (managed.canAccessWorkspace()) operations.start()
      else {
        operations.pause()
        orders.pause()
      }
    } catch {
      scheduler.lastError = '调度服务未能恢复，请检查磁盘或重启后刷新核对'
    }
  }
  review.sync()
  scheduleReporting()
  const disposer = new RuntimeResourceDisposer([
    () => {
      if (purgeSanitizeTimer) clearTimeout(purgeSanitizeTimer)
      purgeSanitizeTimer = undefined
    },
    () => managedContext.clear(),
    () => knowledgeDaily.dispose(),
    () => storeSync.dispose(),
    () => operations.dispose(),
    () => platformWrites.dispose(),
    () => featureParent?.removeListener('closed', closeFeatureWindows),
    () => learning.dispose(),
    () => learningProvider.dispose(),
    () => orders.dispose(),
    () => orderProvider.dispose(),
    () => platformAdapters.clear(),
    () => operationAdapters.clear(),
    () => scheduler.dispose(),
    () => assist.disposeCollection(),
    () => disposeBrowserEnvironment(),
    () => assist.clearDetails(),
    () => assist.disposeHost(),
    () => jdChat.closeAll(),
    () => managed.dispose(),
    () => review.dispose(),
    () => developerDebug?.dispose(),
    () => sendAuthorizations.dispose(),
    () => replyMonitor.dispose(),
    () => {
      if (logWindow && !logWindow.isDestroyed()) logWindow.destroy()
    },
    () => listeners.clear(),
    () => simServer.dispose(),
    () => knowledge.dispose(),
    () => localBackend.dispose(),
    () => knowledgeRepository.dispose(),
    () => host.close(),
  ])
  return {
    start: async (
      startOptions: { restoreAi?: boolean; clearPreviousDailyLimit?: boolean } = {},
    ) => {
      // Only a new desktop process may discard this cached refusal. Workspace rebuilds
      // keep the current pause, and requests with unknown outcomes still require review.
      if (startOptions.clearPreviousDailyLimit) {
        const { modelIssue: issue } = snapshotSchema
          .pick({ modelIssue: true })
          .parse(localBackend.snapshot())
        if (issue?.code === 'daily_limit') {
          await localBackend.execute({
            action: 'acknowledge-model-issue',
            values: { confirmed: true, code: issue.code, at: issue.at },
          })
        }
      }
      await managed.init()
      if (closed) return
      await resumeStorePurges(purgePorts)
      for (const journal of StorePurgeJournal.all(dataDir))
        if (journal.state !== 'completed') {
          purgedStoreIds.add(journal.storeId)
          sendAuthorizations.removeStore(journal.storeId)
        }
      scheduleReporting()
      await host.start()
      if (closed) return
      try {
        await ensureShopPolicyBackfill()
      } catch {
        console.warn('基础设置问答同步失败')
      }
      if (closed) return
      runtimeStarted = true
      // 不阻塞主窗口加载；每个记住的店铺独立打开，只在平台确认登录后恢复。
      void aiRestoreRef.current?.start(startOptions)
      knowledgeDaily.start()
      syncScheduler()
    },
    snapshot: () => {
      const current = read()
      if (managed.canAccessWorkspace() && backendRef.current) {
        try {
          handoffTimes.reconcile(current.conversations)
          const lastTransfer = handoffTimes.entryLookup()
          const qualityTimes = new Map(
            current.quality
              .filter((q) => q.events.length)
              .map((q) => [JSON.stringify([q.storeId, q.uid]), q.events.at(-1)?.at ?? 0] as const),
          )
          handoffAlerts.sync(
            current.conversations,
            undefined,
            (c) =>
              Math.max(
                lastTransfer(c.storeId, c.uid) ?? 0,
                qualityTimes.get(JSON.stringify([c.storeId, c.uid])) ?? 0,
              ) || undefined,
          )
        } catch {
          console.warn('人工队列时效同步失败')
        }
      }
      const signals = qcSignals.snapshot()
      const turnStates = new Map(
        [...new Set(current.quality.map((q) => q.storeId))].map((id) => [
          id,
          qcTurns.summaries(id),
        ]),
      )
      const first = firstMessages(current.conversations)
      return snapshotSchema.parse({
        ...current,
        stores: current.stores.map((store) => {
          const meta = developerOnboardingProjection(store.id)
          return meta ? { ...store, developerSimulation: meta } : store
        }),
        quality: current.quality.map((row) => ({
          ...row,
          turnState: turnStates.get(row.storeId)?.get(row.id) || undefined,
          riskSignals: signals.get(JSON.stringify([row.storeId, row.uid])) || [],
          markedReviewed: qcReviewed.seen(row, first.get(JSON.stringify([row.storeId, row.uid]))),
        })),
        handoffTimes: managed.canAccessWorkspace() ? handoffTimes.snapshot() : [],
        firstResponses: managed.canAccessWorkspace() ? firstResponses.snapshot() : [],
        conversations: qcEvidence.attach(replySources.attach(current.conversations)).map((c) => ({
          ...c,
          handoffAlert: handoffAlerts.status(c),
          handoffAcceptedAt:
            c.status === 'handoff'
              ? (handoffTimes.accepted(c.storeId, c.uid) ?? undefined)
              : undefined,
        })),
        review: managed.canAccessWorkspace() ? review.snapshot() : emptyReview(),
        reporting: managed.canAccessWorkspace()
          ? reporting.snapshot(assist.collectorSnapshot())
          : null,
      })
    },
    dataDirectory() {
      assertActive()
      return dataDir
    },
    knowledge() {
      assertActive()
      return knowledge
    },
    storeSync() {
      assertActive()
      return storeSync
    },
    scheduler() {
      assertActive()
      return scheduler
    },
    platformLearning() {
      assertActive()
      return learning
    },
    async openPlatformLearningSource(input: unknown) {
      const value = platformLearningOpenSourceSchema.parse(input)
      assertActive()
      if (value.workspaceId !== workspaceId) throw Error('工作区已变化')
      await learningProvider.reveal(value.storeId, value.source)
      assertActive()
    },
    platformOrders() {
      assertActive()
      return orders
    },
    receptionOperations() {
      assertActive()
      return operations
    },
    developerDebug() {
      return closed ? undefined : developerDebug
    },
    serviceRequest(
      endpoint: string,
      input?: { method?: string; body?: unknown; signal?: AbortSignal },
    ) {
      assertActive()
      return managed.serviceRequest(endpoint, input)
    },
    async execute(input: BackendCommand): Promise<BackendResult> {
      if (closed) throw new Error('本地服务已关闭')
      if (storeSync.isBusy()) throw new Error('正在跨店同步或回滚，请等待完成后再修改工作区')
      const command = commandSchema.parse(input)
      if (command.action === 'save-config' && command.screenId === MANUAL_REPLY_KEYWORDS_SCREEN) {
        // 只采纳这两个字段，其他 safety 配置由 ConfigStore 的深合并保留。
        command.values = {
          keywords: normalizeManualReplyKeywords(command.values.keywords),
          expectedKeywords: normalizeManualReplyKeywords(command.values.expectedKeywords),
        }
      }
      if (command.workspaceId !== workspaceId) throw new Error('本地服务已重启，请刷新后重试')
      if (
        command.action === 'add-store' &&
        ['pdd-client', 'doudian-client', 'jingmai'].includes(String(command.values.platform))
      )
        throw Error('请选择该平台的网页店铺')
      if (command.action === 'qc-turn-details' || command.action === 'qc-change-turn') {
        assertActive()
        const current = read()
        const store = command.storeId
        if (!managed.canAccessWorkspace() || !store || !current.stores.some((s) => s.id === store))
          throw Error('请选择当前店铺')
        const record = current.quality.find(
          (q) =>
            q.storeId === store && q.uid === command.conversationId && q.id === command.values.id,
        )
        if (!record) throw Error('对话已变化，请刷新')
        if (command.action === 'qc-change-turn') {
          const change = turnChangeSchema.parse(command.values.change)
          const catalog = new Map<string, string>()
          if (
            change.operation.kind === 'save' &&
            change.operation.scope === 'products' &&
            change.operation.catalogProductIds?.length
          ) {
            const page = await productCatalog.allProducts(store)
            for (const row of page.rows) catalog.set(row.productId, row.title || row.productId)
          }
          assertActive()
          if (!managed.canAccessWorkspace() || storeSync.isBusy())
            throw Error('工作区已变化，请刷新')
          const latest = read()
          const currentRecord = latest.quality.find(
            (q) => q.storeId === store && q.uid === record.uid && q.id === record.id,
          )
          if (!currentRecord || currentRecord.version !== command.values.version)
            throw Error('质检记录已变化，请刷新')
          const conversation = latest.conversations.find(
            (c) => c.storeId === store && c.uid === record.uid,
          )
          if (!conversation) throw Error('原对话不存在')
          qcTurns.change(store, record.id, conversation.messages, change, catalog)
          notifyReview()
        }
        return {
          status: 'ok',
          message: '已读取质检记录',
          data: { ...qcTurns.details(store, record.id) },
        }
      }
      if (command.action === 'accept-handoff') {
        assertActive()
        const row = read().conversations.find(
          (c) => c.storeId === command.storeId && c.uid === command.conversationId,
        )
        if (!managed.canAccessWorkspace() || row?.status !== 'handoff')
          throw Error('该会话已离开人工队列，请刷新')
        handoffTimes.take(row.storeId, row.uid)
        notifyReview()
        return { status: 'ok', message: '已接手', data: {} }
      }
      if (command.action === 'mark-shop-reviewed' || command.action === 'mark-one-reviewed') {
        assertActive()
        const current = read()
        const id = command.storeId
        if (!managed.canAccessWorkspace() || !id || !current.stores.some((s) => s.id === id))
          throw Error('请选择当前工作区的店铺')
        const first = firstMessages(current.conversations)
        const rows = current.quality.filter((row) => row.storeId === id)
        if (command.action === 'mark-one-reviewed') {
          const row = rows.find(
            (r) => r.uid === command.conversationId && r.id === command.values.id,
          )
          if (!row) throw Error('对话已变化，请刷新')
          qcReviewed.markOne(row, first.get(JSON.stringify([row.storeId, row.uid])))
        } else qcReviewed.mark(id, rows, (row) => first.get(JSON.stringify([row.storeId, row.uid])))
        notifyReview()
        return {
          status: 'ok',
          message:
            command.action === 'mark-one-reviewed' ? '对话已标记为已检' : '本店对话已标记为已检',
          data: {},
        }
      }
      if (command.action === 'save-store-handoff')
        return saveLegacyShopHandoff(command.storeId, command.values)
      if (command.action === 'save-config' && command.screenId === SHOP_RECEPTION_KEYWORDS_SCREEN) {
        return saveScopedKeywords(command.storeId, command.values)
      }
      if (command.action === 'save-config' && command.screenId === RECEPTION_KEYWORDS_SCREEN)
        return saveReceptionKeywordCommand(command.values)
      if (command.action === 'save-config' && command.screenId === 'REPLY_PACING') {
        // 只写本机随机节奏文件：不碰店铺、账号、Key、AI 开关、发送审批或旧固定间隔。
        if (!command.storeId || !read().stores.some((store) => store.id === command.storeId))
          throw Error('当前工作区不存在该店铺')
        const saved = replyPacing.save(
          {
            mode: command.values.mode,
            customMinSeconds: command.values.customMinSeconds,
            customMaxSeconds: command.values.customMaxSeconds,
            expected: command.values.expected,
          },
          command.storeId,
        )
        notifyReview()
        return {
          status: 'ok' as const,
          message: `回复间隔已保存：${describeReplyPacing(saved)}（同一买家）；这是排队节奏，模型生成和审核耗时另计。`,
          data: { pacing: saved },
        }
      }
      if (
        [
          'save-model-source',
          'managed-login',
          'managed-cancel-login',
          'managed-refresh',
          'managed-logout',
          'open-managed-admin',
        ].includes(command.action)
      )
        return managed.execute(command.action, command.values)
      const startsAi =
        ['resume-ai', 'resume-conversation', 'start-training'].includes(command.action) ||
        (command.action === 'set-ai' && command.values.enabled !== false) ||
        (command.action === 'batch' && command.values.operation !== 'disable') ||
        (command.action === 'review-reply' && command.values.approve === true)
      if (managed.snapshot().restartRequired && startsAi)
        throw new Error('模型来源或账号已改变，请重启软件；旧候选不能继续发送')
      if (startsAi && managed.snapshot().active.mode === 'managed') {
        const session = managed.snapshot().session
        if (!session.account || !['signed_in', 'offline'].includes(session.status))
          throw new Error('请先登录托管账号再使用 AI；本机店铺数据仍可查看和编辑')
      }
      if (command.action === 'clear-runtime-logs') {
        const cleared = review.clearLogs()
        return {
          status: 'ok',
          message: `已清除 ${cleared.logs} 条日志、${cleared.traces} 条调试记录及 ${cleared.replies} 条历史确认；待确认、发送中和运行中的请求已保留。`,
          data: cleared,
        }
      }
      if (command.action === 'open-runtime-logs') {
        await openLogs()
        return { status: 'ok' as const, message: '日志窗口已打开', data: {} }
      }
      if (command.action === 'open-reply-monitor') {
        await replyMonitor.open()
        return { status: 'ok', message: '回复监控已打开', data: {} }
      }
      if (command.action === 'set-store-note') {
        const id = command.storeId
        if (
          !managed.canAccessWorkspace() ||
          !id ||
          !read().stores.some((shop) => shop.id === id) ||
          !updateStoreNote
        )
          throw new Error('店铺不可用，请刷新后重试')
        const value = command.values.note
        if (typeof value !== 'string' || value.trim().length > 200)
          throw new Error('店铺备注最多 200 个字符')
        updateStoreNote(id, value.trim())
        notifyReview()
        return {
          status: 'ok',
          message: value.trim() ? '店铺备注已保存' : '店铺备注已清除',
          data: {},
        }
      }
      if (command.action === 'set-store-send-mode') {
        const storeId = command.values.storeId
        const mode = command.values.mode
        if (typeof storeId !== 'string' || !read().stores.some((store) => store.id === storeId))
          throw new Error('店铺不存在，请刷新后重试')
        if (mode !== 'review' && mode !== 'auto') throw new Error('无效的发送模式')
        sendModes.set(storeId, mode)
        notifyReview()
        return {
          status: 'ok',
          message:
            mode === 'auto'
              ? '该店铺新回复将自动复核并发送；已有待审核回复仍需确认'
              : '该店铺已切换为审核发送',
          data: {},
        }
      }
      if (command.action === 'open-store-backend') return openStoreBackend(command.storeId)
      if (command.action === 'list-custom-models') {
        const models = await listCustomModels(command.values)
        return { status: 'ok', message: '模型列表已获取', data: { models } }
      }
      if (command.action === 'review-reply') {
        await review.decide(command.values)
        return { status: 'ok' as const, message: '确认操作已处理；以平台发送结果为准。', data: {} }
      }
      if (sizeRuleActions.includes(command.action as SizeRuleAction)) {
        const sizeAction = command.action as SizeRuleAction
        const result = await sizeRulesAssembly.execute(sizeAction, command.values)
        return { status: 'ok' as const, message: result.message, data: result.data }
      }
      if (visionModelCommands.includes(command.action as VisionModelCommand)) {
        const action = command.action as VisionModelCommand
        const data = await visionAssembly.execute(action, command.values)
        return { status: 'ok' as const, message: '', data }
      }
      // 不允许厂商底层 SecretStore 的历史明文降级进入本工程业务入口。
      if (
        command.action === 'save-model-settings' &&
        command.values.apiKey &&
        !safeStorage.isEncryptionAvailable()
      )
        throw new Error('系统加密不可用，密钥未保存')
      if (command.action === 'list-products') {
        return {
          status: 'ok' as const,
          message: '',
          data: { ...(await productCatalog.list(command.storeId ?? '', command.values)) },
        }
      }
      if (command.action === 'set-product-codes') {
        return {
          status: 'ok' as const,
          message: '商家编码已保存，平台商品未修改。',
          data: { ...(await productCatalog.setCodes(command.storeId ?? '', command.values)) },
        }
      }
      const { workspaceId: _workspaceId, ...raw } = command
      void _workspaceId
      const removeValues =
        command.action === 'remove-store' ? parseRemoveStoreValues(command.values) : undefined
      let purgeJournal: StorePurgeJournal | undefined
      if (removeValues?.purge && command.storeId) {
        if (!read().stores.some((store) => store.id === command.storeId))
          throw new Error('店铺不存在，请刷新后重试')
        purgeJournal = StorePurgeJournal.begin(dataDir, command.storeId)
      }
      let result: BackendResult
      try {
        if (command.action === 'start-training') {
          let evidence: ReturnType<typeof capturedSizeEvidence>
          let canonical: string | undefined
          result = resultSchema.parse(
            await withSizeRequest(async () => {
              const value = await aiRestore.userExecute(raw)
              evidence = capturedSizeEvidence()
              canonical = capturedSizeCanonicalReply()
              return value
            }),
          )
          if (evidence) {
            const reason =
              sizeRulesRef.current?.candidateCurrent(evidence) ||
              (sizeRulesRef.current ? '' : '尺码规则服务不可用，旧结论已失效。')
            result = {
              ...result,
              data: applySizeTrainingOutput(evidence, result.data, reason, {
                canonical,
              }),
            }
          }
        } else if (
          ['save-model-profile', 'bind-model-profile', 'remove-model-profile'].includes(raw.action)
        ) {
          const write = profileWriteTail.then(async () => {
            assertActive()
            if (storeSync.isBusy()) throw Error('正在跨店同步，请稍后重试')
            if (raw.action === 'save-model-profile' && 'bindingRevision' in raw.values) {
              const response = resultSchema.parse(
                await localBackend.execute({ action: 'list-model-profiles' }),
              )
              assertActive()
              const owner = raw.storeId
              if (
                !owner ||
                !managed.canAccessWorkspace() ||
                !read().stores.some((s) => s.id === owner)
              )
                throw Error('请选择当前店铺')
              const values = guardedProfileValues(
                profilesSchema.parse(response.data),
                owner,
                raw.values,
              )
              return aiRestore.userExecute({ ...raw, values })
            }
            return aiRestore.userExecute(raw)
          })
          const synchronized = write.then(async (value) => {
            if (resultSchema.parse(value).status === 'ok') {
              try {
                await syncSavedPolicies(raw.storeId)
              } catch {
                policyBackfill = undefined
                throw Error('规则已保存，知识库问答同步失败，请刷新知识库重试')
              }
            }
            return value
          })
          profileWriteTail = synchronized.then(
            () => undefined,
            () => undefined,
          )
          result = resultSchema.parse(await synchronized)
        } else result = resultSchema.parse(await aiRestore.userExecute(raw))
      } catch (error) {
        // Abort a planned purge only when the store still exists. If the vendor removed
        // the store but its result was malformed, the journal remains for startup retry.
        if (
          purgeJournal &&
          command.storeId &&
          read().stores.some((store) => store.id === command.storeId)
        )
          purgeJournal.abort()
        throw error
      }
      if (
        command.action === 'resume-conversation' &&
        command.storeId &&
        command.conversationId &&
        result.status === 'ok'
      ) {
        handoffTimes.resume(command.storeId, command.conversationId)
        handoffAlerts.resume(command.storeId, command.conversationId)
      }
      if (command.action === 'open-store' && command.storeId)
        developerDebug?.syncPopupPolicy(command.storeId)
      // 删除店铺时同步清空本机模拟数据，避免残留顾客被下一次同名店铺复用。
      if (command.action === 'remove-store' && command.storeId) {
        if (removeValues?.purge && purgeJournal) {
          purgeJournal.confirmRemoval()
          purgedStoreIds.add(command.storeId)
          sendAuthorizations.removeStore(command.storeId)
          const storeId = command.storeId
          let report: StorePurgeReport
          try {
            report = await executeStorePurge(purgeJournal, purgePorts)
          } catch (error) {
            // The store is already absent. Keep the failed journal and report the
            // incomplete cleanup instead of showing a successful destructive action.
            simHub.forget(storeId)
            developerOnboarding?.forget(storeId)
            closeJdChat(storeId)
            assist.closeStore(storeId)
            review.removeStore(storeId)
            throw error
          }
          simHub.forget(storeId)
          developerOnboarding?.forget(storeId)
          assist.closeStore(storeId)
          review.removeStore(storeId)
          result = {
            ...result,
            message:
              '店铺已从本机移除，勾选的本店专属数据已删除。共享商品、其他店铺、全局规则、账号计费数据及历史备份保留。',
            data: { ...result.data, purge: report },
          }
        } else {
          knowledge.removeStore(command.storeId)
          simHub.forget(command.storeId)
          developerOnboarding?.forget(command.storeId)
          closeJdChat(command.storeId)
          assist.closeStore(command.storeId)
        }
      }
      return result
    },
    assistPlatformSnapshot() {
      return assist.snapshot()
    },
    setAssistPlatformActive(active: boolean) {
      assist.setActive(active)
    },
    refreshAssistPlatform(input: RefreshAssistPlatformInput) {
      return assist.refresh(input)
    },
    openAssistPlatformItem(input: OpenAssistPlatformItemInput) {
      return assist.openItem(input)
    },
    simulatorStatus(): SimulatorStatus {
      const status = simServer.status()
      return status.running ? status : { ...status, error: status.error || simHub.persistError }
    },
    async openSimulatorPage(): Promise<SimulatorActionResult> {
      if (closed) return { ok: false, message: '本地服务已关闭，请重启桌面端' }
      const stores = simStores()
      if (!stores.length)
        return {
          ok: false,
          message: '还没有本机模拟店铺。',
        }
      const target = stores.find((store) => simHub.isOpen(store.storeId)) ?? stores[0]!
      if (!simHub.isOpen(target.storeId)) {
        // 走正常业务命令打开店铺，采集链路才会随之启动，模拟顾客消息才能进入真实会话。
        try {
          await localBackend.execute({ action: 'open-store', storeId: target.storeId })
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          return { ok: false, message: `模拟店铺打开失败：${reason}` }
        }
      }
      const status = await simServer.start()
      if (!status.running)
        return { ok: false, message: status.error || '模拟顾客页启动失败，请稍后重试' }
      return {
        ok: true,
        message: `模拟顾客页已就绪（${target.storeName}）：${status.url}`,
      }
    },
    subscribe(listener: (event: BackendEvent) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setStoreZoom(input: { workspaceId: string; storeId: string; percent: number }) {
      if (closed || input.workspaceId !== workspaceId || !managed.canAccessWorkspace())
        throw Error('工作区已变化')
      if (
        !snapshotSchema
          .parse({ ...(localBackend.snapshot() as Record<string, unknown>), workspaceId })
          .stores.some((s) => s.id === input.storeId)
      )
        throw Error('店铺不存在')
      return applyStoreZoom(platformAdapters.get(input.storeId), input.percent)
    },
    presentStore(storeId: string, visible: boolean, layout?: 'default' | 'onboarding-login') {
      if (
        visible &&
        !snapshotSchema
          .parse({ ...(localBackend.snapshot() as Record<string, unknown>), workspaceId })
          .stores.some((s) => s.id === storeId)
      )
        throw new Error('店铺不存在')
      platformLayout = layout ?? 'default'
      host.setPresentation({ storeId, visible, layout: platformLayout })
      const presented = storeId ? providerStore(storeId) : undefined
      jdChat.present({
        storeId: presented?.platform === JD_KF_PLATFORM_ID ? storeId : '',
        visible,
        layout: platformLayout,
      })
    },
    async dispose() {
      closed = true
      replyGuardAbort.abort()
      aiRestoreRef.current?.dispose()
      await disposer.dispose()
    },
  }
}
export type LocalRuntime = ReturnType<typeof createLocalRuntime>
