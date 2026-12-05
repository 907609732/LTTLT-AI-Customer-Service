import { computed, reactive, ref, watch } from 'vue'
import { sameReplyPacing } from '@/shared/reply-pacing'
import { defaultReplyPacing, replyPacingSchema, type ReplyPacing } from '@/shared/contracts/backend'
import { defineStore } from 'pinia'
import { useRuntimeStore } from '@/shared/state/runtime'
import { isMerchantWebPlatform } from '@/shared/contracts/merchant-web'
import { SIM_PLATFORM_ID } from '@/shared/contracts/simulation'
import { setupStepFor, type SetupTopic } from '@/shared/knowledge/setup-questions'
import {
  createKnowledgeClient,
  createSetupFaqDrafts,
  useKnowledgeOnboarding,
} from '@/modules/knowledge'
import {
  createReceptionSetupSaver,
  copyHandoff,
  readReceptionSetup,
  readReceptionSetupSource,
  type ReceptionHandoff,
  type ReceptionSetupDraft,
  type ReceptionSetupPart,
  type ReceptionSetupTarget,
  type ReceptionWelcome,
} from '@/modules/reception'
import {
  createBlankSetupDraft,
  createSetupRules,
  topicFields,
  type SetupDraft,
} from './setup-rules'
import {
  cloneSetupDraft,
  defaultReuseSelection,
  draftHasContent,
  mergePolicyReuse,
  reuseSectionNames,
  selectedReuseSections,
  type ReuseSection,
  type ReuseSelection,
} from './setup-reuse'

type PartState = 'pending' | 'saved'
interface ReuseLoaded {
  storeId: string
  storeName: string
  platform: string
  styleOnly?: boolean
  configured: boolean
  draft: SetupDraft
}
/** 已应用到当前草稿的复用来历；before 用于“撤销复用”恢复导入前内容。 */
interface ReuseApplied {
  source: { storeId: string; storeName: string; platform: string }
  sections: ReuseSection[]
  selectedSections: ReuseSection[]
  retainedReception: ReceptionSetupPart[]
  pacing?: { value: ReplyPacing; baseline: ReplyPacing; pending: boolean }
  writeStarted: boolean
  reception: ReceptionSetupDraft
  baseline: ReceptionSetupTarget
  before: { draft: SetupDraft; reception: ReceptionSetupTarget }
  parts: { policy: PartState; welcome: PartState; handoff: PartState }
}
interface SessionDraft {
  faq: ReturnType<ReturnType<typeof createSetupFaqDrafts>['pending']>
  baseline: SetupDraft
  draft: SetupDraft
  step: number
  reuse: ReuseApplied | null
}

/** Reapply only local field edits to the current persisted shop policy. */
function mergeSessionDraft(
  base: SetupDraft,
  local: SetupDraft,
  latest: SetupDraft,
  useLatestOnConflict: boolean,
) {
  const draft = cloneSetupDraft(latest)
  const baseline = cloneSetupDraft(latest)
  let conflict = false
  function merge<K extends keyof SetupDraft>(key: K) {
    const original = JSON.stringify(base[key])
    const edited = JSON.stringify(local[key])
    const current = JSON.stringify(latest[key])
    if (original === edited || edited === current) return
    if (current !== original) {
      if (useLatestOnConflict) return
      conflict = true
      baseline[key] = base[key]
    }
    draft[key] = local[key]
  }
  for (const key of Object.keys(local) as (keyof SetupDraft)[]) merge(key)
  return { draft: cloneSetupDraft(draft), baseline: cloneSetupDraft(baseline), conflict }
}
const draftConflictMessage =
  '部分设置已在其他位置修改。当前草稿已保留，点击「重新载入」采用这些项目的最新值，其他修改会保留。'

function cloneReceptionDraft(draft: ReceptionSetupDraft): ReceptionSetupDraft {
  return {
    welcome: { ...draft.welcome },
    handoff: copyHandoff(draft.handoff),
  }
}
function cloneTarget(target: ReceptionSetupTarget): ReceptionSetupTarget {
  return {
    welcome: { ...target.welcome },
    handoff: copyHandoff(target.handoff),
  }
}
function cloneApplied(applied: ReuseApplied): ReuseApplied {
  return {
    source: { ...applied.source },
    sections: [...applied.sections],
    selectedSections: [...applied.selectedSections],
    retainedReception: [...applied.retainedReception],
    pacing: applied.pacing && {
      value: { ...applied.pacing.value },
      baseline: { ...applied.pacing.baseline },
      pending: applied.pacing.pending,
    },
    writeStarted: applied.writeStarted,
    reception: cloneReceptionDraft(applied.reception),
    baseline: cloneTarget(applied.baseline),
    before: {
      draft: cloneSetupDraft(applied.before.draft),
      reception: cloneTarget(applied.before.reception),
    },
    parts: { ...applied.parts },
  }
}
function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** 引导仅记录当前窗口的操作位置，不将看过页面冒充已经配置。 */
export const useShopSetupStore = defineStore('shop-setup', () => {
  const runtime = useRuntimeStore()
  const storeId = ref(''),
    workspaceId = ref(''),
    visible = ref(false),
    keepKnowledgeOpen = ref(false),
    step = ref(0)
  const settingsNavigationBusy = ref(false)
  const onboardingShippingBlocked = ref(false)
  const reviewingOnboardingProducts = ref(false)
  const onboardingProductsPending = ref(false)
  const focusTopic = ref<SetupTopic>()
  const faq = createSetupFaqDrafts()
  const onboardingPhase = ref<'login' | 'import' | 'settings' | 'complete' | null>(null)
  const onboarding = useKnowledgeOnboarding({ storeId, workspaceId })
  const backgroundJobId = ref<string | null>('')
  const returnToJobRequested = ref(false)
  const hasBackgroundJob = computed(
    () => Boolean(backgroundJobId.value) && backgroundJobId.value === onboarding.jobId.value,
  )
  // Progress is a separate view so reopening a background task does not reset settings.
  const viewingOnboardingJob = computed(
    () =>
      onboardingPhase.value === 'settings' && returnToJobRequested.value && hasBackgroundJob.value,
  )
  const viewingOnboardingProducts = computed(
    () => reviewingOnboardingProducts.value || viewingOnboardingJob.value,
  )
  const onboardingIndex = computed(() =>
    onboardingPhase.value === 'login'
      ? 0
      : onboardingPhase.value === 'import' || viewingOnboardingProducts.value
        ? 1
        : onboardingPhase.value === 'complete'
          ? 8
          : Math.min(7, step.value + 2),
  )
  const onboardingCatalogReviewed = computed(() => {
    const catalog = onboarding.catalog.value
    return Boolean(
      catalog?.complete &&
        (!onboarding.canCollect.value || catalog.items.every((item) => item.imported)),
    )
  })
  const returnAvailable = ref(false),
    awaitingLogin = ref(false),
    pending = ref(false),
    error = ref('')
  const draft = ref(createBlankSetupDraft()),
    loading = ref(false),
    loaded = ref(false),
    saving = ref(false),
    saved = ref(false)
  const reuse = reactive({
    dialog: false,
    sourceId: '',
    selection: defaultReuseSelection() as ReuseSelection,
    loading: false,
    error: '',
    loaded: null as ReuseLoaded | null,
    replaceConfirm: false,
  })
  const reuseApplied = ref<ReuseApplied | null>(null)
  let rules: ReturnType<typeof createSetupRules> | undefined
  const sessionDrafts = new Map<string, SessionDraft>()
  let cacheWorkspace = runtime.snapshot.workspaceId,
    restoreDraft = false
  let policyBaseline = createBlankSetupDraft()
  let draftConflict = false
  let version = 0
  // 同一来源也可能被连续选择；店铺ID不能区分 B→C→B 的迟到响应。
  let sourceRequest = 0
  // 内部回填（保存后回读、恢复）不能被当成用户编辑而取消成功标记。
  let internalDraft = false
  const shop = computed(() => runtime.snapshot.stores.find((item) => item.id === storeId.value))
  const reuseSources = computed(() =>
    runtime.snapshot.stores.filter((item) => item.id !== storeId.value),
  )
  const reuseCrossPlatform = computed(() =>
    Boolean(reuse.loaded && shop.value && reuse.loaded.platform !== shop.value.platform),
  )
  const reuseNeedsReplace = computed(() => draftHasContent(draft.value))
  const receptionDeferred = computed(() =>
    Boolean(reuseApplied.value?.sections.includes('reception')),
  )
  /** 只有尚未写入任何部分时才允许撤销复用，避免界面与已保存数据分叉。 */
  const reuseRemovable = computed(() => {
    const applied = reuseApplied.value
    if (!applied || saving.value || applied.writeStarted || applied.parts.policy !== 'pending')
      return false
    return (
      !applied.sections.includes('reception') ||
      (applied.parts.welcome === 'pending' && applied.parts.handoff === 'pending')
    )
  })
  const reusePreview = computed(() => {
    const loaded = reuse.loaded
    if (!loaded || !valid()) return null
    const policy = mergePolicyReuse({
      target: draft.value,
      source: loaded.draft,
      sourceConfigured: loaded.configured,
      sourceStyleOnly: loaded.styleOnly,
      selection: reuse.selection,
    })
    const reception = readReceptionSetupSource(
      runtime.snapshot,
      loaded.storeId,
      reuseApplied.value?.sections.includes('reception')
        ? {
            ...cloneTarget(reuseApplied.value.baseline),
            ...cloneReceptionDraft(reuseApplied.value.reception),
            welcome: {
              ...reuseApplied.value.reception.welcome,
              version: reuseApplied.value.baseline.welcome.version,
            },
          }
        : readReceptionSetup(runtime.snapshot, storeId.value),
    )
    return { policy, reception, hints: [...policy.hints, ...reception.hints] }
  })
  const reuseSummary = computed(() =>
    reuseApplied.value
      ? {
          ...reuseApplied.value.source,
          sections: reuseApplied.value.selectedSections.map(
            (section) => reuseSectionNames[section],
          ),
          retainedReception: reuseApplied.value.retainedReception.map((part) =>
            part === 'welcome' ? '文字欢迎' : '本店接待关键词',
          ),
        }
      : null,
  )
  const reuseParts = computed(() => {
    const applied = reuseApplied.value
    if (!applied) return []
    const rows: {
      key: 'policy' | 'pacing' | ReceptionSetupPart
      label: string
      state: PartState
    }[] = [{ key: 'policy', label: '客服风格、物流与售后政策', state: applied.parts.policy }]
    if (applied.pacing)
      rows.push({
        key: 'pacing',
        label: '本店回复间隔',
        state: applied.pacing.pending ? 'pending' : 'saved',
      })
    if (applied.sections.includes('reception')) {
      rows.push({ key: 'welcome', label: '进店文字欢迎', state: applied.parts.welcome })
      rows.push({ key: 'handoff', label: '本店接待关键词', state: applied.parts.handoff })
    }
    return rows
  })
  function valid() {
    return Boolean(
      storeId.value && workspaceId.value === runtime.snapshot.workspaceId && shop.value,
    )
  }
  const loginReady = computed(() => {
    const target = shop.value
    if (!target?.runtime.online || target.runtime.identityError) return false
    // 本机模拟店铺没有平台登录态；只认本地模拟通道已打开，不伪造 authenticated。
    if (target.platform === SIM_PLATFORM_ID) return target.runtime.open
    return target.platform === 'doudian-client'
      ? target.runtime.authenticated !== false
      : target.runtime.authenticated === true
  })
  function resetReuse() {
    sourceRequest++
    reuse.dialog = false
    reuse.sourceId = ''
    reuse.selection = defaultReuseSelection()
    reuse.loading = false
    reuse.error = ''
    reuse.loaded = null
    reuse.replaceConfirm = false
    reuseApplied.value = null
  }
  function setDraft(next: SetupDraft) {
    internalDraft = true
    try {
      draft.value = next
    } finally {
      internalDraft = false
    }
  }
  function resetSession() {
    version++
    focusTopic.value = undefined
    faq.reset()
    storeId.value = ''
    workspaceId.value = ''
    visible.value = false
    keepKnowledgeOpen.value = false
    returnAvailable.value = false
    awaitingLogin.value = false
    onboardingPhase.value = null
    settingsNavigationBusy.value = false
    onboardingShippingBlocked.value = false
    reviewingOnboardingProducts.value = false
    onboardingProductsPending.value = false
    backgroundJobId.value = ''
    returnToJobRequested.value = false
    pending.value = false
    error.value = ''
    loading.value = false
    loaded.value = false
    saving.value = false
    rules = undefined
    policyBaseline = createBlankSetupDraft()
    draftConflict = false
    resetReuse()
  }
  function finish() {
    sessionDrafts.delete(storeId.value)
    resetSession()
  }
  function cacheCurrentDraft() {
    if (!focusTopic.value && valid() && !saved.value && (loaded.value || !runtime.available)) {
      sessionDrafts.set(storeId.value, {
        faq: faq.pending(),
        baseline: cloneSetupDraft(policyBaseline),
        draft: cloneSetupDraft(draft.value),
        step: Math.min(step.value, 4),
        reuse: reuseApplied.value ? cloneApplied(reuseApplied.value) : null,
      })
    }
  }
  function dismiss() {
    if (onboardingPhase.value && valid()) {
      visible.value = false
      awaitingLogin.value = false
      returnAvailable.value = true
      return
    }
    cacheCurrentDraft()
    resetSession()
  }
  function open(id: string, options: { keepKnowledgeOpen?: boolean; topic?: SetupTopic } = {}) {
    cacheCurrentDraft()
    // Hiding the same onboarding keeps its task; opening a target always starts a new lease.
    resetSession()
    if (!runtime.snapshot.workspaceId || !runtime.snapshot.stores.some((item) => item.id === id))
      return
    workspaceId.value = runtime.snapshot.workspaceId
    storeId.value = id
    const previous = options.topic ? undefined : sessionDrafts.get(id)
    focusTopic.value = options.topic
    faq.reset(previous?.faq)
    step.value = options.topic ? setupStepFor(options.topic) : (previous?.step ?? 0)
    draft.value = previous ? cloneSetupDraft(previous.draft) : createBlankSetupDraft()
    reuseApplied.value = previous?.reuse ? cloneApplied(previous.reuse) : null
    policyBaseline = previous ? cloneSetupDraft(previous.baseline) : createBlankSetupDraft()
    restoreDraft = Boolean(previous)
    saved.value = false
    keepKnowledgeOpen.value = Boolean(options.keepKnowledgeOpen)
    visible.value = true
  }
  const legacyJobPrefix = 'shop-onboarding:'
  const legacyProgressPrefix = 'shop-onboarding-progress:'
  const checkpointPhases = ['login', 'import', 'settings', 'complete'] as const
  const progressRevision = ref(0)
  function taskScope(id: string) {
    const { active, session } = runtime.snapshot.managed
    return [active.mode, active.apiOrigin, session.account?.userId ?? null, id]
  }
  // 本机 Chromium 用户资料隔离各客户端，店铺 ID 随本机店铺记录持久化。
  // workspaceId 每次服务启动都会重建，只用于校验当前操作，不能作为恢复引导的键。
  function progressKey(id: string) {
    return 'shop-onboarding-progress:v2:' + JSON.stringify(id)
  }
  function checkpointKey(id: string) {
    // 学习任务包含账号/模型用量上下文，保持与仅用于界面导航的店铺进度独立。
    return 'shop-onboarding-task:v2:' + JSON.stringify(taskScope(id))
  }
  function readCheckpoint(key: string) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null')
      const phase = checkpointPhases.find((entry) => entry === value?.phase)
      if (phase) {
        const position = Number.isInteger(value.position)
          ? Math.max(0, Math.min(5, value.position))
          : 0
        return {
          phase,
          position,
          productsPending: value.productsPending === true,
          jobId: typeof value.jobId === 'string' ? value.jobId : '',
          backgroundJobId: typeof value.backgroundJobId === 'string' ? value.backgroundJobId : null,
          unknown: value.unknown === true,
        }
      }
    } catch {
      // A malformed or unavailable checkpoint cannot resume a wizard.
    }
  }
  function readLegacyCheckpoints(id: string) {
    const rows: {
      key: string
      scope: unknown[]
      value: NonNullable<ReturnType<typeof readCheckpoint>>
    }[] = []
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (!key) continue
        const prefix = key.startsWith(legacyJobPrefix)
          ? legacyJobPrefix
          : key.startsWith(legacyProgressPrefix + '[')
            ? legacyProgressPrefix
            : ''
        if (!prefix) continue
        try {
          const scope = JSON.parse(key.slice(prefix.length))
          if (!Array.isArray(scope) || (scope.length === 5 ? scope[4] : scope[1]) !== id) continue
          const value = readCheckpoint(key)
          if (value) rows.push({ key, scope, value })
        } catch {
          // A malformed legacy entry cannot hide other valid checkpoints.
        }
      }
    } catch {
      // Storage can be unavailable in a restricted profile.
    }
    return rows
  }
  function readProgress(id: string, legacy?: ReturnType<typeof readLegacyCheckpoints>) {
    const saved = readCheckpoint(progressKey(id))
    if (saved) return saved
    // Upgrade older records even when their runtime ID is no longer active.
    return (legacy ?? readLegacyCheckpoints(id))
      .map(({ value }) => value)
      .sort(
        (a, b) =>
          checkpointPhases.indexOf(b.phase) - checkpointPhases.indexOf(a.phase) ||
          b.position - a.position,
      )[0]
  }
  function registerOnboarding(id: string) {
    if (!runtime.onboardingSupported || readProgress(id)) return
    try {
      // 成功取得店铺 ID 后立刻写入，即使尚未打开平台窗口也能在下次启动继续。
      localStorage.setItem(progressKey(id), JSON.stringify({ phase: 'login', position: 0 }))
      progressRevision.value++
    } catch {
      // Storage can be unavailable in a restricted profile.
    }
  }
  watch(
    [
      onboardingPhase,
      step,
      onboarding.jobId,
      onboarding.submissionUnknown,
      backgroundJobId,
      onboardingProductsPending,
    ],
    ([phase, position, jobId, unknown, backgroundJobId, productsPending]) => {
      if (!phase || !storeId.value) return
      try {
        const key = checkpointKey(storeId.value)
        // 重新打开已完成店铺的基础设置时，保留首次引导完成记录。
        if (readCheckpoint(progressKey(storeId.value))?.phase !== 'complete')
          localStorage.setItem(
            progressKey(storeId.value),
            JSON.stringify({ phase, position, productsPending }),
          )
        // 完成也留存阶段，避免重启后从旧版检查点或未登录状态重新出现提醒。
        if (phase === 'complete') localStorage.removeItem(key)
        else
          localStorage.setItem(
            key,
            JSON.stringify({ phase, position, jobId, unknown, backgroundJobId }),
          )
      } catch {
        // Storage can be unavailable in a restricted profile.
      }
    },
    { flush: 'sync' },
  )
  function hasPendingOnboarding(id: string) {
    if (!runtime.onboardingSupported) return false
    const target = runtime.snapshot.stores.find((item) => item.id === id)
    if (!target) return false
    // Depend on explicit registration, even when platform authentication has not changed yet.
    void progressRevision.value
    // 基础设置复用引导步骤，但浏览步骤不能撤销已保存的首次完成状态。
    const progress = readProgress(id)
    if (progress?.phase === 'complete') return false
    const phase =
      storeId.value === id && onboardingPhase.value ? onboardingPhase.value : progress?.phase
    if (phase) return phase !== 'complete'
    // 旧版本在打开平台失败时可能漏记检查点，仅为尚无平台身份的旧店补上入口。
    const name = (target.platformStoreName ?? target.storeName).trim()
    return (
      !isMerchantWebPlatform(target.platform) &&
      target.runtime.authenticated !== true &&
      (!name || (target.platform === 'xianyu' && name === '闲鱼店铺'))
    )
  }
  function openBasicSettings(id: string) {
    if (!runtime.onboardingSupported) return open(id)
    if (hasPendingOnboarding(id)) return resumeOnboarding(id)
    open(id)
    if (!valid()) return
    const verified =
      loginReady.value &&
      Boolean((shop.value?.platformStoreName ?? shop.value?.storeName)?.trim()) &&
      !(
        shop.value?.platform === 'xianyu' &&
        (shop.value.platformStoreName ?? shop.value.storeName) === '闲鱼店铺'
      )
    onboardingPhase.value = verified ? 'import' : 'login'
    resume()
  }
  function resumeOnboarding(id: string) {
    if (id !== storeId.value || !onboardingPhase.value || onboardingPhase.value === 'complete')
      queueAfterLogin(id)
    returnToJobRequested.value = onboardingPhase.value === 'settings'
    resume()
  }
  watch(
    () => [returnToJobRequested.value, onboarding.job.value] as const,
    ([requested, job]) => {
      // 旧版没有标记是否转过后台，首次恢复时允许查看这个学习任务的最后状态。
      if (
        requested &&
        job?.kind === 'learn' &&
        backgroundJobId.value === null &&
        job.id === onboarding.jobId.value &&
        job.storeId === storeId.value
      )
        backgroundJobId.value = job.id
    },
  )
  function queueAfterLogin(id: string) {
    const saved = readCheckpoint(progressKey(id))
    const savedTask = readCheckpoint(checkpointKey(id))
    const legacy = saved && savedTask ? [] : readLegacyCheckpoints(id)
    const progress = saved ?? readProgress(id, legacy)
    const scope = JSON.stringify(taskScope(id))
    const compatible = new Map(
      legacy
        .filter(
          (row) =>
            row.key.startsWith(legacyJobPrefix) &&
            JSON.stringify(row.scope.slice(1)) === scope &&
            row.value.phase === progress?.phase &&
            (row.value.jobId || row.value.unknown),
        )
        .map(({ value }) => [JSON.stringify([value.jobId, value.unknown]), value]),
    )
    // Multiple legacy runs may disagree. Recover only an unambiguous matching task.
    const checkpoint =
      savedTask ?? (compatible.size === 1 ? compatible.values().next().value : undefined)
    open(id)
    if (!valid()) return
    // Establishing a platform window does not confirm a new store's login.
    visible.value = false
    awaitingLogin.value = true
    // Old main/preload builds cannot reserve native view space. Keep their original flow.
    if (runtime.onboardingSupported) {
      if (progress && progress.phase !== 'complete') {
        step.value = progress.position
        onboardingProductsPending.value = progress.productsPending
        if (checkpoint?.phase === progress.phase) {
          onboarding.jobId.value = checkpoint.jobId
          onboarding.submissionUnknown.value = checkpoint.unknown
          backgroundJobId.value = checkpoint.backgroundJobId
        }
        onboardingPhase.value = progress.phase
        resume()
        if (onboarding.jobId.value) void onboarding.refreshJob()
      } else onboardingPhase.value = 'login'
    }
    returnAvailable.value = false
    if (!runtime.onboardingSupported && loginReady.value && runtime.selectedStoreId === id) resume()
  }
  async function confirmLogin() {
    if (!valid() || pending.value || onboardingPhase.value !== 'login') return
    const lease = version,
      id = storeId.value
    const current = () => lease === version && valid() && runtime.selectedStoreId === id
    pending.value = true
    error.value = ''
    try {
      if (isMerchantWebPlatform(shop.value?.platform ?? '')) {
        // Standalone backends have no login probe. Opening the window and operator
        // confirmation are separate actions. Neither changes platform authentication.
        await runtime.refresh()
        if (!current()) return
        if (runtime.error) throw Error('暂时无法确认商家后台状态，请重试')
        if (!shop.value?.runtime.open) {
          await runtime.run({ action: 'open-store', storeId: id })
          return
        }
      } else {
        await runtime.run({ action: 'open-store', storeId: id })
        if (!current()) return
        const platformName = shop.value?.platformStoreName ?? shop.value?.storeName
        if (
          !loginReady.value ||
          !platformName?.trim() ||
          (shop.value?.platform === 'xianyu' && platformName === '闲鱼店铺')
        )
          throw Error('尚未确认登录和店铺身份，请在下方完成登录后重试')
      }
      awaitingLogin.value = false
      onboardingPhase.value = 'import'
      visible.value = true
    } catch (cause) {
      if (current()) error.value = message(cause)
    } finally {
      if (current()) pending.value = false
    }
  }
  function onboardingProductsReady() {
    const job = onboarding.job.value
    return (
      onboardingCatalogReviewed.value ||
      onboarding.canStartLearning.value ||
      (job?.storeId === storeId.value && job.kind === 'learn' && job.status === 'succeeded')
    )
  }
  async function hasSavedOnboardingProducts(id: string) {
    const result = await createKnowledgeClient(workspaceId.value).query({
      type: 'products',
      page: { storeId: id, offset: 0, limit: 1 },
    })
    return result.items.some((item) => item.binding?.storeId === id)
  }
  async function startOnboardingSettings(verifySavedProducts = false) {
    const id = storeId.value
    const lease = version
    const current = () =>
      version === lease && storeId.value === id && valid() && onboardingPhase.value === 'import'
    if (
      !current() ||
      pending.value ||
      onboarding.busy.value ||
      onboarding.activeJob.value ||
      onboarding.submissionUnknown.value
    )
      return
    if (!onboardingProductsReady()) {
      if (!verifySavedProducts) return
      pending.value = true
      error.value = ''
      try {
        const savedProducts = await hasSavedOnboardingProducts(id)
        if (!current()) return
        if (!savedProducts) throw Error('本店暂无已入库的商品资料，请先完成读取或导入')
      } catch (cause) {
        if (current()) error.value = message(cause)
        return
      } finally {
        if (current()) pending.value = false
      }
    }
    if (!onboardingProductsPending.value) step.value = 0
    onboardingProductsPending.value = false
    onboardingPhase.value = 'settings'
    visible.value = true
  }
  function shippingValidationMessage() {
    const shipping = draft.value
    if (!shipping.origins.length) return '请至少选择一个发货地'
    if (!shipping.carriers.length) return '请至少选择一家快递公司'
    if (shipping.designatedCourier === null) return '请选择是否支持客户指定快递'
    if (!shipping.dispatchTime.trim()) return '请选择或填写通常的发货时间'
    if (shipping.freightInsurance === null) return '请选择是否提供运费险'
    if (shipping.freightInsurance && !shipping.insuranceExcessPayer)
      return '请选择运费险超额部分承担方'
    return ''
  }
  function canNavigateOnboardingSettings() {
    return (
      valid() &&
      (onboardingPhase.value === 'settings' ||
        (onboardingPhase.value === 'import' &&
          !onboarding.activeJob.value &&
          !onboarding.submissionUnknown.value)) &&
      visible.value &&
      !pending.value &&
      !loading.value &&
      !saving.value &&
      !settingsNavigationBusy.value &&
      !reuse.dialog &&
      !onboarding.busy.value
    )
  }
  function canSelectOnboardingStep(index: number) {
    return (
      canNavigateOnboardingSettings() && index >= 1 && index <= 7 && index !== onboardingIndex.value
    )
  }
  function selectOnboardingStep(index: number) {
    if (!canSelectOnboardingStep(index)) return
    if (index === 1) {
      if (onboardingProductsPending.value) onboardingPhase.value = 'import'
      else reviewingOnboardingProducts.value = true
      return
    }
    if (onboardingPhase.value === 'import') {
      // Configuration can open before collection finishes. Keep the import page editable
      // and recheck its prerequisite before marking the guide complete.
      onboardingProductsPending.value =
        !onboardingProductsReady() && readProgress(storeId.value)?.phase !== 'complete'
      error.value = ''
      onboardingPhase.value = 'settings'
    }
    returnToOnboardingSettings()
    onboardingShippingBlocked.value = false
    step.value = index - 2
  }
  function returnToOnboardingSettings() {
    reviewingOnboardingProducts.value = false
    returnToJobRequested.value = false
    if (!onboarding.activeJob.value) backgroundJobId.value = ''
  }
  async function completeOnboarding() {
    if (
      onboardingPhase.value !== 'settings' ||
      !canNavigateOnboardingSettings() ||
      step.value !== 5
    )
      return
    if (!rules) {
      error.value = '请先载入店铺设置后再保存'
      return
    }
    if (shippingValidationMessage()) {
      onboardingShippingBlocked.value = true
      step.value = 2
      return
    }
    if (onboardingProductsPending.value && !onboardingProductsReady()) {
      const id = storeId.value
      const lease = version
      const current = () =>
        version === lease &&
        valid() &&
        visible.value &&
        onboardingPhase.value === 'settings' &&
        step.value === 5
      pending.value = true
      error.value = ''
      try {
        const savedProducts = await hasSavedOnboardingProducts(id)
        if (!current()) return
        if (!savedProducts) {
          error.value = '请先完成商品读取或导入，再确认保存'
          onboardingPhase.value = 'import'
          return
        }
      } catch (cause) {
        if (current()) error.value = message(cause)
        return
      } finally {
        if (version === lease) pending.value = false
      }
    }
    onboardingProductsPending.value = false
    if (await saveRules()) onboardingPhase.value = 'complete'
  }
  async function loadRules() {
    if (!valid() || loading.value || saving.value) return
    const lease = version,
      id = storeId.value
    const current = () => lease === version && valid() && storeId.value === id
    const assertCurrent = () => {
      if (!current()) throw Error('店铺工作区已改变，请重新打开引导')
    }
    const service = createSetupRules({ execute: (command) => runtime.run(command), assertCurrent })
    // 复用草稿是一次性导入内容，“重新载入”只刷新保存基线，不能静默丢回导入内容。
    const keepDraft = loaded.value || restoreDraft || draftConflict || Boolean(reuseApplied.value)
    const resolveConflict = draftConflict
    loading.value = true
    loaded.value = false
    error.value = ''
    rules = undefined
    try {
      const next = await service.load(id)
      if (!current()) return
      if (keepDraft) {
        const merged = mergeSessionDraft(policyBaseline, draft.value, next, resolveConflict)
        if (reuseApplied.value)
          reuseApplied.value.before.draft = mergeSessionDraft(
            policyBaseline,
            reuseApplied.value.before.draft,
            next,
            true,
          ).draft
        policyBaseline = merged.baseline
        draftConflict = merged.conflict
        if (draftConflict) error.value = draftConflictMessage
        setDraft(merged.draft)
      } else {
        setDraft(next)
        policyBaseline = cloneSetupDraft(next)
      }
      restoreDraft = false
      rules = service
      loaded.value = true
    } catch (cause) {
      if (current()) error.value = message(cause)
    } finally {
      if (current()) loading.value = false
    }
  }

  function openReuse() {
    if (!valid() || saving.value || loading.value || !reuseSources.value.length) return
    sourceRequest++
    reuse.dialog = true
    reuse.sourceId = ''
    reuse.selection = defaultReuseSelection()
    reuse.loading = false
    reuse.error = ''
    reuse.loaded = null
    reuse.replaceConfirm = false
  }
  function closeReuse() {
    sourceRequest++
    reuse.dialog = false
    reuse.loading = false
    reuse.error = ''
    reuse.loaded = null
    reuse.sourceId = ''
    reuse.replaceConfirm = false
  }
  /**
   * 读取来源店铺规则。使用独立 createSetupRules 实例，来源读取不会改写
   * 目标店铺的保存基线；租约同时校验工作区、目标店、来源店和对话框状态。
   */
  async function selectReuseSource(sourceId: string) {
    const request = ++sourceRequest
    reuse.sourceId = sourceId
    reuse.loading = false
    reuse.loaded = null
    reuse.error = ''
    reuse.replaceConfirm = false
    if (!sourceId) return
    if (
      !valid() ||
      sourceId === storeId.value ||
      !runtime.snapshot.stores.some((item) => item.id === sourceId)
    ) {
      reuse.error = '请选择当前工作区的其他店铺'
      return
    }
    const lease = version,
      workspace = runtime.snapshot.workspaceId,
      target = storeId.value,
      selected = sourceId
    const current = () =>
      request === sourceRequest &&
      lease === version &&
      workspace === runtime.snapshot.workspaceId &&
      runtime.snapshot.workspaceId === workspace &&
      valid() &&
      storeId.value === target &&
      reuse.dialog &&
      reuse.sourceId === selected
    reuse.loading = true
    reuse.error = ''
    try {
      const service = createSetupRules({
        execute: (command) => runtime.run(command),
        assertCurrent: () => {
          if (!current()) throw Error('来源店铺读取已取消')
        },
      })
      const source = await service.readSource(selected)
      if (!current()) return
      const store = runtime.snapshot.stores.find((item) => item.id === selected)
      if (!store) throw Error('来源店铺已不在当前工作区')
      reuse.loaded = {
        storeId: selected,
        storeName: store.storeName,
        platform: store.platform,
        configured: source.configured,
        styleOnly: source.styleOnly,
        draft: source.draft,
      }
    } catch (cause) {
      if (current()) reuse.error = message(cause)
    } finally {
      if (current()) reuse.loading = false
    }
  }
  function applyReuse(): boolean {
    if (!valid() || !reuse.loaded || reuse.loading || saving.value) return false
    const preview = reusePreview.value
    if (!preview) return false
    const sections = selectedReuseSections(reuse.selection)
    if (!sections.length) {
      reuse.error = '请至少选择一类要复用的配置'
      return false
    }
    if (draftHasContent(draft.value) && !reuse.replaceConfirm) {
      reuse.error = '当前店铺已有填写内容，请确认替换所选类别后继续'
      return false
    }
    const target = readReceptionSetup(runtime.snapshot, storeId.value)
    const previous = reuseApplied.value
    const hadReception = Boolean(previous?.sections.includes('reception'))
    const importsReception = sections.includes('reception')
    const retainedReception: ReceptionSetupPart[] = hadReception
      ? (['welcome', 'handoff'] as ReceptionSetupPart[]).filter(
          (part) => !importsReception || preview.reception.missing.includes(part),
        )
      : []
    const reception =
      hadReception && previous
        ? cloneReceptionDraft(previous.reception)
        : cloneReceptionDraft(preview.reception.draft)
    if (importsReception) {
      if (!retainedReception.includes('welcome'))
        reception.welcome = { ...preview.reception.draft.welcome }
      if (!retainedReception.includes('handoff'))
        reception.handoff = copyHandoff(preview.reception.draft.handoff)
    }
    const applied: ReuseApplied = {
      source: {
        storeId: reuse.loaded.storeId,
        storeName: reuse.loaded.storeName,
        platform: reuse.loaded.platform,
      },
      sections: hadReception && !importsReception ? [...sections, 'reception'] : sections,
      selectedSections: [...sections],
      retainedReception,
      pacing: sections.includes('style')
        ? {
            value: {
              ...(runtime.snapshot.pacingByStore[reuse.loaded.storeId] ?? defaultReplyPacing),
            },
            baseline: {
              ...(previous?.pacing?.baseline ??
                runtime.snapshot.pacingByStore[storeId.value] ??
                defaultReplyPacing),
            },
            pending: true,
          }
        : previous?.pacing,
      writeStarted: previous?.writeStarted ?? false,
      reception,
      baseline: hadReception && previous ? cloneTarget(previous.baseline) : cloneTarget(target),
      before: { draft: cloneSetupDraft(draft.value), reception: cloneTarget(target) },
      parts: {
        policy: 'pending',
        welcome:
          retainedReception.includes('welcome') && previous
            ? previous.parts.welcome
            : importsReception
              ? 'pending'
              : 'saved',
        handoff:
          retainedReception.includes('handoff') && previous
            ? previous.parts.handoff
            : importsReception
              ? 'pending'
              : 'saved',
      },
    }
    setDraft(preview.policy.draft)
    reuseApplied.value = applied
    saved.value = false
    reuse.dialog = false
    reuse.loaded = null
    reuse.sourceId = ''
    reuse.replaceConfirm = false
    step.value = 1
    return true
  }
  /** 撤销本次复用，恢复导入前的本店草稿；一次性复制不留下持续关联。 */
  function removeReuse() {
    const applied = reuseApplied.value
    if (!applied || !reuseRemovable.value) return
    setDraft(cloneSetupDraft(applied.before.draft))
    reuseApplied.value = null
    saved.value = false
    if (step.value === 5) step.value = 1
  }
  /**
   * 目标接待配置被其他入口修改后，用户显式确认以最新目标为基线再保存。
   * 不自动更新：冲突提示必须由用户确认，避免静默覆盖他人修改。
   */
  function adoptReceptionBaseline(confirmed?: ReceptionSetupTarget): boolean {
    const applied = reuseApplied.value
    if (!applied || !valid() || saving.value || !applied.sections.includes('reception'))
      return false
    const current = readReceptionSetup(runtime.snapshot, storeId.value)
    if (confirmed && JSON.stringify(current) !== JSON.stringify(confirmed)) {
      error.value = '本店接待配置再次更新，请重新查看并确认'
      return false
    }
    if (applied.parts.welcome === 'pending') applied.baseline.welcome = { ...current.welcome }
    if (applied.parts.handoff === 'pending') applied.baseline.handoff = copyHandoff(current.handoff)
    error.value = ''
    return true
  }
  function updateReceptionPart(part: 'welcome', value: ReceptionWelcome): void
  function updateReceptionPart(part: 'handoff', value: ReceptionHandoff): void
  function updateReceptionPart(
    part: ReceptionSetupPart,
    value: ReceptionWelcome | ReceptionHandoff,
  ) {
    const applied = reuseApplied.value
    if (!applied || !applied.sections.includes('reception')) return
    if (part === 'welcome') {
      const next = value as ReceptionWelcome
      const current = applied.reception.welcome
      if (current.text === next.text && current.enabled === next.enabled) return
      applied.reception.welcome = { text: next.text, enabled: next.enabled }
      if (applied.parts.welcome === 'saved') {
        applied.parts.welcome = 'pending'
        saved.value = false
      }
      return
    }
    const next = value as ReceptionHandoff
    const current = applied.reception.handoff
    if (
      JSON.stringify(current.local) === JSON.stringify(next.local) &&
      current.inherited === next.inherited &&
      current.keywords.length === next.keywords.length &&
      current.keywords.every((word, index) => word === next.keywords[index])
    )
      return
    applied.reception.handoff = copyHandoff(next)
    if (applied.parts.handoff === 'saved') {
      applied.parts.handoff = 'pending'
      saved.value = false
    }
  }
  function adoptPacingBaseline(confirmed: ReplyPacing): boolean {
    const pacing = reuseApplied.value?.pacing
    if (!valid() || saving.value || !pacing?.pending) return false
    const actual = runtime.snapshot.pacingByStore[storeId.value] ?? defaultReplyPacing
    if (!sameReplyPacing(actual, confirmed)) {
      error.value = '本店回复间隔再次更新，请核对本店最新间隔'
      return false
    }
    pacing.baseline = { ...confirmed }
    return true
  }
  function confirmManualPacing(confirmed: ReplyPacing, written: boolean) {
    const applied = reuseApplied.value
    if (!valid() || !applied?.pacing) return
    applied.pacing.value = { ...confirmed }
    applied.pacing.baseline = { ...confirmed }
    applied.pacing.pending = false
    if (written) applied.writeStarted = true
  }
  function saveFailure(cause: unknown) {
    return message(cause)
  }
  async function saveReplyStyle(): Promise<boolean> {
    if (!valid() || loading.value || saving.value || !rules) return false
    if (draftConflict) {
      error.value = draftConflictMessage
      return false
    }
    const lease = version
    const id = storeId.value
    const current = () => lease === version && valid() && storeId.value === id
    saving.value = true
    error.value = ''
    try {
      await rules.saveReplyStyle(id, draft.value.style, draft.value.customPrompt)
      if (!current()) return false
      if (reuseApplied.value) reuseApplied.value.writeStarted = true
      return true
    } catch (cause) {
      if (current()) error.value = saveFailure(cause)
      return false
    } finally {
      if (current()) saving.value = false
    }
  }
  async function saveFocusedTopic() {
    const topic = focusTopic.value
    if (!topic || !rules || !valid() || saving.value || loading.value || !loaded.value) return
    if (draftConflict) {
      error.value = draftConflictMessage
      return
    }
    const id = storeId.value,
      lease = version
    const current = () => lease === version && valid() && storeId.value === id
    saving.value = true
    error.value = ''
    let policyWritten = false
    try {
      faq.validate(topic)
      const fields = topicFields[topic]
      if (
        fields.some(
          (key) => JSON.stringify(draft.value[key]) !== JSON.stringify(policyBaseline[key]),
        )
      ) {
        await rules.saveTopic(id, topic, draft.value)
        if (!current()) return
        policyWritten = true
        const confirmed = await rules.load(id)
        if (!current()) return
        for (const key of fields) {
          Object.assign(policyBaseline, { [key]: confirmed[key] })
          Object.assign(draft.value, { [key]: confirmed[key] })
        }
      }
      if (topic === 'warranty' && !draft.value.warrantyPolicy.trim()) faq.clearWarranty()
      await faq.save(
        workspaceId.value,
        id,
        () => {
          if (!current()) throw Error('店铺已切换，请重新打开基础设置')
        },
        topic,
      )
      if (current()) dismiss()
    } catch (e) {
      if (current()) error.value = (policyWritten ? '政策已保存。' : '') + message(e)
    } finally {
      if (current()) saving.value = false
    }
  }
  async function saveRules(): Promise<boolean> {
    if (!valid() || loading.value || saving.value) return false
    if (draftConflict) {
      error.value = draftConflictMessage
      return false
    }
    if (!rules) {
      error.value = '请先载入店铺设置后再保存'
      return false
    }
    const lease = version,
      id = storeId.value
    const current = () => lease === version && valid() && storeId.value === id
    const applied = reuseApplied.value
    const saveFaq = async () => {
      if (!draft.value.warrantyPolicy.trim()) faq.clearWarranty()
      try {
        await faq.save(workspaceId.value, id, () => {
          if (!current()) throw Error('店铺已切换，请重新打开基础设置')
        })
      } catch (cause) {
        throw Error('政策已保存，问答设置尚未全部保存。' + message(cause))
      }
    }
    saving.value = true
    error.value = ''
    try {
      // 非复用路径保持原有独立保存：政策保存成功后回读并完成。
      if (!applied) {
        await rules.save(id, { ...draft.value, maxReplyChars: 2000 })
        if (!current()) return false
        const confirmed = await rules.load(id)
        if (!current()) return false
        setDraft(confirmed)
        policyBaseline = cloneSetupDraft(confirmed)
        await saveFaq()
        if (!current()) return false
        saved.value = true
        sessionDrafts.delete(id)
        return true
      }
      const pendingReception: ReceptionSetupPart[] = (
        ['welcome', 'handoff'] as ReceptionSetupPart[]
      ).filter((part) => applied.parts[part] === 'pending')
      const saver = createReceptionSetupSaver({
        execute: (command) => runtime.run(command),
        snapshot: () => runtime.snapshot,
        assertCurrent: () => {
          if (!current()) throw Error('店铺工作区已改变，请重新打开引导')
        },
      })
      // 保存前预检目标接待配置：目标被其他入口改动时，政策也不写入。
      if (pendingReception.length) {
        try {
          saver.precheck(id, applied.baseline, pendingReception)
        } catch (cause) {
          error.value = saveFailure(cause)
          return false
        }
      }
      const failures: string[] = []
      const pacing = applied.pacing
      if (pacing?.pending) {
        const actual = runtime.snapshot.pacingByStore[id] ?? defaultReplyPacing
        if (!sameReplyPacing(actual, pacing.value)) {
          if (!sameReplyPacing(actual, pacing.baseline)) {
            error.value = '本店回复间隔已更新，请核对本店最新间隔'
            return false
          }
          applied.writeStarted = true
          const result = await runtime.run({
            action: 'save-config',
            screenId: 'REPLY_PACING',
            storeId: id,
            values: { ...pacing.value, expected: { ...pacing.baseline } },
          })
          if (!current()) return false
          const written = replyPacingSchema.safeParse(result.data.pacing)
          const stored = runtime.snapshot.pacingByStore[id]
          if (
            !written.success ||
            !stored ||
            !sameReplyPacing(written.data, pacing.value) ||
            !sameReplyPacing(stored, pacing.value)
          ) {
            error.value = '本店回复间隔保存后未能核实，请核对本店最新间隔'
            return false
          }
        }
        pacing.baseline = { ...pacing.value }
        pacing.pending = false
      }
      if (applied.parts.policy === 'pending') {
        try {
          // 写入结果可能因后续回读失败而不确定；不得再把本次复用当成纯草稿撤销。
          applied.writeStarted = true
          await rules.save(id, { ...draft.value, maxReplyChars: 2000 })
          if (!current()) return false
          const confirmed = await rules.load(id)
          if (!current()) return false
          setDraft(confirmed)
          policyBaseline = cloneSetupDraft(confirmed)
          applied.parts.policy = 'saved'
        } catch (cause) {
          failures.push(saveFailure(cause))
        }
      }
      if (pendingReception.length && current()) {
        try {
          applied.writeStarted = true
          const report = await saver.save(id, applied.reception, applied.baseline, pendingReception)
          if (!current()) return false
          for (const part of report.saved) {
            applied.parts[part] = 'saved'
            const latest = saver.read(id)
            if (part === 'welcome') applied.baseline.welcome = { ...latest.welcome }
            else applied.baseline.handoff = copyHandoff(latest.handoff)
          }
          for (const item of report.failed) failures.push(item.message)
        } catch (cause) {
          failures.push(saveFailure(cause))
        }
      }
      if (!current()) return false
      const complete =
        applied.parts.policy === 'saved' &&
        (!applied.sections.includes('reception') ||
          (applied.parts.welcome === 'saved' && applied.parts.handoff === 'saved'))
      if (complete) {
        await saveFaq()
        if (!current()) return false
        saved.value = true
        sessionDrafts.delete(id)
        return true
      }
      error.value = failures.join('；') || '部分设置尚未保存，请重试未完成项'
      return false
    } catch (cause) {
      if (current()) error.value = saveFailure(cause)
      return false
    } finally {
      if (current()) saving.value = false
    }
  }
  function resume() {
    if (!valid()) return finish()
    awaitingLogin.value = false
    visible.value = onboardingPhase.value !== 'login'
    awaitingLogin.value = onboardingPhase.value === 'login'
    returnAvailable.value = false
  }
  function pauseForConfiguration() {
    if (!valid()) return finish()
    runtime.selectedStoreId = storeId.value
    visible.value = false
    awaitingLogin.value = false
    returnAvailable.value = true
  }
  async function connect(navigate: () => Promise<void>) {
    if (!valid() || pending.value) return
    const lease = version,
      id = storeId.value
    const current = () =>
      lease === version && valid() && storeId.value === id && runtime.selectedStoreId === id
    pending.value = true
    error.value = ''
    visible.value = false
    awaitingLogin.value = true
    returnAvailable.value = true
    try {
      runtime.selectedStoreId = id
      await runtime.run({ action: 'open-store', storeId: id })
      if (!current()) return
      await navigate()
      if (!current()) return
      runtime.platformStoreId = id
      if (loginReady.value) {
        step.value = 0
        resume()
      }
    } catch (cause) {
      if (current()) {
        error.value = message(cause)
        resume()
      }
    } finally {
      if (current()) pending.value = false
    }
  }
  watch(
    draft,
    () => {
      if (internalDraft) return
      const applied = reuseApplied.value
      if (applied && applied.parts.policy === 'saved') {
        applied.parts.policy = 'pending'
        saved.value = false
      }
    },
    { deep: true, flush: 'sync' },
  )
  watch(
    () => [runtime.snapshot.workspaceId, shop.value?.id],
    () => {
      if (cacheWorkspace !== runtime.snapshot.workspaceId) {
        sessionDrafts.clear()
        cacheWorkspace = runtime.snapshot.workspaceId
        resetReuse()
      }
      if (storeId.value && !valid()) finish()
    },
    { flush: 'sync' },
  )
  watch(
    [
      () => runtime.snapshot.managed.active.mode,
      () => runtime.snapshot.managed.active.apiOrigin,
      () => runtime.snapshot.managed.session.account?.userId,
      () => runtime.snapshot.managed.restartRequired,
    ],
    () => {
      // Accounts share local-runtime; workspaceId alone cannot invalidate a paid-learning lease.
      sessionDrafts.clear()
      resetSession()
    },
    { flush: 'sync' },
  )
  watch(
    () => runtime.snapshot.stores.map((item) => item.id).join(','),
    () => {
      const loadedSource = reuse.loaded
      if (
        loadedSource &&
        !runtime.snapshot.stores.some((item) => item.id === loadedSource.storeId)
      ) {
        reuse.loaded = null
        reuse.loading = false
        reuse.error = '来源店铺已不在当前工作区，请重新选择'
      }
    },
    { flush: 'sync' },
  )
  watch(
    () => runtime.selectedStoreId,
    (selected) => {
      // 登录只是当前店铺的引导租约；用户切店后，迟到登录不得抢回原生页面。
      if (awaitingLogin.value && selected !== storeId.value) finish()
    },
    { flush: 'sync' },
  )
  watch(loginReady, (ready) => {
    if (
      !onboardingPhase.value &&
      ready &&
      awaitingLogin.value &&
      valid() &&
      runtime.selectedStoreId === storeId.value
    ) {
      step.value = 0
      resume()
    }
  })
  return {
    focusTopic,
    faq,
    onboardingPhase,
    onboardingIndex,
    onboardingCatalogReviewed,
    viewingOnboardingJob,
    viewingOnboardingProducts,
    onboardingProductsPending,
    settingsNavigationBusy,
    onboardingShippingBlocked,
    shippingValidationMessage,
    canSelectOnboardingStep,
    selectOnboardingStep,
    returnToOnboardingSettings,
    onboarding,
    confirmLogin,
    startOnboardingSettings,
    completeOnboarding,
    storeId,
    visible,
    keepKnowledgeOpen,
    step,
    returnAvailable,
    awaitingLogin,
    pending,
    error,
    draft,
    loading,
    loaded,
    saving,
    saved,
    reuse,
    reuseApplied,
    reuseSources,
    reuseCrossPlatform,
    reuseNeedsReplace,
    reusePreview,
    reuseSummary,
    reuseParts,
    reuseRemovable,
    receptionDeferred,
    loadRules,
    saveRules,
    saveFocusedTopic,
    saveReplyStyle,
    shop,
    open,
    registerOnboarding,
    hasPendingOnboarding,
    openBasicSettings,
    resumeOnboarding,
    queueAfterLogin,
    resume,
    pauseForConfiguration,
    connect,
    finish,
    dismiss,
    openReuse,
    closeReuse,
    selectReuseSource,
    applyReuse,
    removeReuse,
    adoptReceptionBaseline,
    updateReceptionPart,
    confirmManualPacing,
    adoptPacingBaseline,
  }
})
