import { useKnowledgeTraining } from './training-controller'
import { isRecoverableKnowledgeJob } from '@/shared/knowledge-progress'
import { publishKnowledgeBatch, type BatchReviewResult } from './batch-review'
import { useKnowledgeIngestion } from './ingestion-controller'
import { useKnowledgeCatalog } from './catalog-controller'
import { useKnowledgeMaintenance } from './maintenance-controller'
import { useKnowledgeProductLearning } from './product-learning-controller'
import { useKnowledgeMiss } from './miss-controller'
import { useKnowledgeProductFamily } from './product-family-controller'
import { useKnowledgeProductProfile } from './product-profile-controller'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import { getDesktop } from '@/shared/platform/desktop'
import { knowledgeDraftSchema, knowledgeScopeSchema } from '@/shared/contracts/knowledge'
import { isKnowledgeProductProfileSource } from '@/shared/contracts/knowledge-product-profile'
import type { KnowledgeProductProfilePanel } from '@/shared/contracts/knowledge-product-profile'
import type {
  KnowledgeDraftInput,
  KnowledgeEntry,
  KnowledgeJob,
  KnowledgeMiss,
  KnowledgeProductCard,
  KnowledgeScope,
  KnowledgeSettings,
  KnowledgeSource,
  KnowledgeVersion,
  ProductBinding,
} from '@/shared/contracts/knowledge'
import type {
  KnowledgeDetail,
  KnowledgeSummary,
  KnowledgeTrial,
  KnowledgeWindowContext,
  KnowledgeQuery,
  KnowledgeManagerTab,
} from '@/shared/contracts/knowledge-client'
import type {
  KnowledgePipelineCapabilities,
  KnowledgePipelineInput,
} from '@/shared/contracts/knowledge-pipeline'
import { createKnowledgeClient } from './manager-service'

const collectionNotice = '正在采集商品资料，完成后可在商品条目开始学习。'

/** Local manager state is independent from reception selection; async results retain account/store leases. */
export function useKnowledgeManager(initialProblems = false) {
  const runtime = useRuntimeStore(),
    desktop = getDesktop()
  const workspace = ref(''),
    storeId = ref(''),
    search = ref(''),
    page = ref(0),
    tab = ref<KnowledgeManagerTab>('products')
  const view = ref<'library' | 'review' | 'misses' | 'settings'>(
      initialProblems ? 'misses' : 'library',
    ),
    error = ref(''),
    notice = ref(''),
    loading = ref(false),
    busy = ref(false)
  const reason = (cause: unknown) =>
    (cause instanceof Error ? cause.message : String(cause)).replace(
      /^Error invoking remote method 'knowledge:request': (?:Error: )?/,
      '',
    )
  const training = useKnowledgeTraining({ workspace, storeId, client, reason })
  const {
    trainingProducts,
    trainingProductId,
    trainingSession,
    trainingLoading,
    trainingError,
    loadTrainingProducts,
  } = training
  const products = ref<KnowledgeProductCard[]>([]),
    entries = ref<KnowledgeEntry[]>([]),
    total = ref(0),
    summary = ref<KnowledgeSummary>(),
    jobs = ref<KnowledgeJob[]>([]),
    settings = ref<KnowledgeSettings>()
  const capabilities = ref<KnowledgePipelineCapabilities>(),
    selection = ref<string[]>([]),
    allScope = ref(false)
  const detail = ref<KnowledgeDetail>(),
    detailBinding = ref<ProductBinding>(),
    detailTab = ref<'profile' | 'qa' | 'sources' | 'package' | 'trial' | 'context'>('qa')
  let packageSaveGuard: (() => Promise<void>) | undefined
  function setPackageSaveGuard(guard?: () => Promise<void>) {
    packageSaveGuard = guard
  }
  const editableBindings = computed(
    () =>
      detail.value?.bindings.filter(
        (b) =>
          b.storeId === storeId.value && b.productId === detailBinding.value?.productId && b.active,
      ) || [],
  )
  function canEditScope(scope: KnowledgeScope) {
    if (!detail.value) return true
    return scope.kind === 'canonical'
      ? scope.canonicalId === detail.value.canonical?.id
      : scope.kind === 'binding' && editableBindings.value.some((b) => b.id === scope.bindingId)
  }
  const editableEntries = computed(
    () => detail.value?.entries.filter((e) => canEditScope(e.draft.scope)) || [],
  )
  function projectedSources(value: KnowledgeDetail) {
    const bindings = value.bindings.filter(
      (b) => b.storeId === storeId.value && b.productId === detailBinding.value?.productId,
    )
    const dependencies = new Set(
      value.entries
        .filter((e) => canEditScope(e.draft.scope))
        .flatMap((e) => [e.draft, ...(e.approved ? [e.approved] : [])])
        .flatMap((v) => v.sourceRefs.map((r) => r.sourceId)),
    )
    return value.sources.filter(
      (s) =>
        !isKnowledgeProductProfileSource(s) &&
        (bindings.some((b) => b.id === s.bindingId) || dependencies.has(s.id)),
    )
  }
  const sourceOriginLabel = (source: KnowledgeSource) =>
    `来源店铺：${stores.value.find((s) => s.id === source.storeId)?.storeName || source.storeId}${source.storeId !== storeId.value ? '（共享知识引用）' : '（本店）'}`
  const draft = ref<KnowledgeDraftInput>(),
    dirty = ref(false),
    saved = ref<KnowledgeVersion>(),
    autosave = ref('')
  const reviewEntries = ref<KnowledgeEntry[]>([]),
    excluded = ref<string[]>([]),
    affected = ref<string[]>([])
  const question = ref(''),
    trial = ref<KnowledgeTrial>(),
    trialSku = ref(''),
    sources = ref<KnowledgeSource[]>([])
  const {
    catalog,
    catalogIds,
    catalogAll,
    catalogOpen,
    catalogSearch,
    load: loadCatalog,
    thumbnail: loadCatalogThumbnail,
    collect: collectCatalogSelection,
    reset: resetCatalog,
  } = useKnowledgeCatalog({ client, storeId, search })
  const batchResults = ref<BatchReviewResult[]>([])
  /** 商品卡「通过审核」超过该条数时先二次确认，避免误点一次发布大量草稿。 */
  const approveConfirmThreshold = 20
  const approveConfirm = ref<{ row: KnowledgeProductCard; count: number }>(),
    approvingId = ref('')
  const {
    preparingLearning,
    estimate,
    ocrPreview,
    learnProduct,
    learnProducts,
    recognizeProduct,
    startLearn,
    learnStore,
    saveImageDescriptions,
    reset: resetLearning,
  } = useKnowledgeProductLearning({
    client,
    storeId,
    notice,
    refresh,
    // 打开详情的编辑器状态仍由本 controller 唯一持有。
    selectBinding: (binding, nextSources) => {
      detailBinding.value = binding
      sources.value = nextSources
    },
  })
  const ingestion = useKnowledgeIngestion({
    client,
    storeId,
    binding: detailBinding,
    refresh,
    notice,
  })
  const importPreview = ingestion.preview
  const stores = computed(() => runtime.snapshot.stores),
    currentStore = computed(() => stores.value.find((s) => s.id === storeId.value))
  const {
    deleteReview,
    removing,
    addingProduct,
    newTitle,
    newProductId,
    canonicalId,
    canonicals,
    loadCanonicals,
    previewDeleteFamily,
    confirmDeleteFamily,
    createProduct,
    removeBinding,
  } = useKnowledgeProductFamily({
    client,
    storeId,
    detailBinding,
    saveDraft,
    closeEditor,
    refresh,
    notice,
  })
  const leaseRevision = ref(0)
  let editGeneration = 0,
    draftSession = 0,
    contextRevision = -1
  let activeRun: symbol | undefined
  const draftMiss = ref<KnowledgeMiss>()
  const draftMissBinding = ref<ProductBinding>()
  const { misses, missStatus, missUpdating, changeMissStatus, updateMissDisposition } =
    useKnowledgeMiss({
      client,
      workspace,
      storeId,
      page,
      total,
      notice,
      error,
      refresh,
      leaseRevision: () => leaseRevision.value,
      isDisposed: () => disposed,
      runtimeWorkspaceId: () => runtime.snapshot.workspaceId,
    })
  const replacementWaiters = new Set<() => void>()
  const maintenance = useKnowledgeMaintenance({
    client,
    workspace,
    storeId,
    currentStoreName: () => currentStore.value?.storeName,
    captureLease: () => ({
      revision: leaseRevision.value,
      workspaceId: workspace.value,
      storeId: storeId.value,
    }),
    leaseRevision: () => leaseRevision.value,
    contextRevision: () => contextRevision,
    runtimeWorkspaceId: () => runtime.snapshot.workspaceId,
    isDisposed: () => disposed,
    assertCaptured: assertCapturedLease,
    closeEditor,
    applyReplacementContext,
    notice,
  })
  const {
    restorePreview,
    clearScope,
    clearPreview,
    clearConfirmation,
    backup,
    backupStore,
    chooseRestore,
    chooseStoreRestore,
    restoreBackup,
    previewClear,
    clearKnowledge,
  } = maintenance
  const productProfileFocus = ref<HTMLElement>()
  const productProfile = useKnowledgeProductProfile({
    client,
    storeId,
    refresh,
    notice,
    error,
  })
  watch(storeId, () => {
    maintenance.reset()
    clearTimeout(progressTimer)
    jobs.value = []
    misses.value = []
    missStatus.value = 'open'
    missUpdating.value = ''
    total.value = 0
    training.reset()
    resetLearning()
    productProfile.reset()
    ingestion.reset()
    batchResults.value = []
    approveConfirm.value = undefined
  })
  function client() {
    const service = createKnowledgeClient(workspace.value),
      revision = leaseRevision.value,
      w = workspace.value,
      shop = storeId.value
    const guard = async <T>(promise: Promise<T>): Promise<T> => {
      try {
        const result = await promise
        assertCapturedLease(revision, w, shop)
        return result
      } catch (cause) {
        assertCapturedLease(revision, w, shop)
        throw cause
      }
    }
    return {
      ...service,
      productPackage: (input: Parameters<typeof service.productPackage>[0]) =>
        guard(service.productPackage(input)),
      productPackageImages: (shop: string, bindingId: string) =>
        guard(service.productPackageImages(shop, bindingId)),
      query: <T extends KnowledgeQuery>(query: T) => guard(service.query(query)),
      general: (...args: Parameters<typeof service.general>) => guard(service.general(...args)),
      command: (input: Parameters<typeof service.command>[0]) => guard(service.command(input)),
      saveDraft: (input: KnowledgeDraftInput, missId?: string) =>
        guard(missId ? service.saveDraft(input, missId) : service.saveDraft(input)),
      publish: (input: KnowledgeVersion) => guard(service.publish(input)),
      productReplyRequests: (bindingId: string) => guard(service.productReplyRequests(bindingId)),
      trial: (input: Parameters<typeof service.trial>[0]) => guard(service.trial(input)),
      asset: (id: string) => guard(service.asset(id)),
      deleteFamily: (input: Parameters<typeof service.deleteFamily>[0]) =>
        guard(service.deleteFamily(input)),
      pipeline: <T extends KnowledgePipelineInput>(input: T) => guard(service.pipeline(input)),
      backup: (canonicalId?: string, shop?: string, bindingId?: string) =>
        guard(service.backup(canonicalId, shop, bindingId)),
      restorePreview: (shop?: string) => guard(service.restorePreview(shop)),
      clearPreview: (scope: Parameters<typeof service.clearPreview>[0]) =>
        guard(service.clearPreview(scope)),
      associateTitlePairs: (...args: Parameters<typeof service.associateTitlePairs>) =>
        guard(service.associateTitlePairs(...args)),
      reassociate: (input: Parameters<typeof service.reassociate>[0]) =>
        guard(service.reassociate(input)),
      productProfile: (storeId: string, bindingId: string) =>
        guard(service.productProfile(storeId, bindingId)),
      // The profile controller discards any tokens returned after its editor lease ends.
      // The main process validates the workspace and product on every staging request.
      saveProductProfile: (input: Parameters<typeof service.saveProductProfile>[0]) =>
        guard(service.saveProductProfile(input)),
      context: () => guard(Promise.resolve(service.context())),
      hide: () => guard(Promise.resolve(service.hide())),
    }
  }
  let ticket = 0,
    disposed = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    saveTail: Promise<void> = Promise.resolve(),
    deletingEntryId: string | undefined,
    offContext: (() => void) | undefined,
    offClose: (() => void) | undefined
  let catalogRetry:
    | { revision: number; message: string; cursor: string; filter: string }
    | undefined

  function readCatalog(cursor = '', filter = search.value) {
    const revision = leaseRevision.value
    return run(async () => {
      if (cursor && catalog.value) catalogOpen.value = true
      try {
        await loadCatalog(cursor, filter)
        while (catalogOpen.value && catalog.value?.nextCursor) {
          cursor = catalog.value.nextCursor
          await new Promise<void>((resolve) =>
            setTimeout(resolve, 1000 + Math.floor(Math.random() * 2001)),
          )
          if (disposed || revision !== leaseRevision.value || !catalogOpen.value) return
          await loadCatalog(cursor, filter)
        }
      } catch (cause) {
        if (revision === leaseRevision.value)
          catalogRetry = { revision, message: reason(cause), cursor, filter }
        throw cause
      }
    })
  }

  function retryRead() {
    const retry = catalogRetry
    if (retry && retry.revision === leaseRevision.value && retry.message === error.value)
      return readCatalog(retry.cursor, retry.filter)
    return run(refresh)
  }

  async function run(action: () => Promise<void>) {
    if (busy.value) return
    const token = Symbol()
    activeRun = token
    catalogRetry = undefined
    busy.value = true
    error.value = ''
    try {
      await action()
    } catch (cause) {
      if (activeRun === token) error.value = reason(cause)
    } finally {
      if (activeRun === token) {
        busy.value = false
        activeRun = undefined
      }
    }
  }
  function assertCapturedLease(revision: number, w: string, shop: string) {
    assertLease(w, shop)
    if (revision !== leaseRevision.value) throw Error('知识库显示范围已改变，已丢弃旧结果')
  }
  function assertLease(w: string, s: string) {
    if (
      disposed ||
      workspace.value !== w ||
      storeId.value !== s ||
      runtime.snapshot.workspaceId !== w
    )
      throw Error('店铺或账号已改变，已丢弃旧结果')
  }
  let progressTimer: ReturnType<typeof setTimeout> | undefined
  const backgroundJobs = computed(() =>
    jobs.value.filter(
      (job) =>
        job.storeId === storeId.value &&
        !['succeeded', 'cancelled'].includes(job.status) &&
        (job.kind !== 'learn' ||
          !Array.isArray(job.payload?.bindingIds) ||
          !job.payload.bindingIds.length),
    ),
  )
  async function jobAction(input: KnowledgePipelineInput) {
    await client().pipeline(input)
    await refresh()
  }
  async function progressJobs(service: ReturnType<typeof client>, shop: string) {
    const first = await service.query({ type: 'jobs', page: { storeId: shop, limit: 100 } })
    let last = first.items,
      offset = last.length
    const items = new Map(first.items.map((job) => [job.id, job]))
    // The repository puts unfinished work first; fetch further pages only while recovery work continues.
    while (offset < first.total && last.length && last.every(isRecoverableKnowledgeJob)) {
      const next = await service.query({
        type: 'jobs',
        page: { storeId: shop, offset, limit: 100 },
      })
      last = next.items
      offset += last.length
      for (const job of last) items.set(job.id, job)
    }
    return { ...first, items: [...items.values()] }
  }
  let displayedGeneralPage = ''
  let displayedReviewScope = ''
  async function refresh() {
    if (!storeId.value || !workspace.value) return
    const id = ++ticket,
      w = workspace.value,
      s = storeId.value,
      service = client()
    clearTimeout(progressTimer)
    const generalPage =
      view.value === 'library' && tab.value === 'general'
        ? JSON.stringify([w, s, search.value, page.value])
        : ''
    if (!generalPage) displayedGeneralPage = ''
    const reviewScope = view.value === 'review' ? JSON.stringify([w, s, search.value]) : ''
    if (!reviewScope) displayedReviewScope = ''
    loading.value =
      !(generalPage && displayedGeneralPage === generalPage) &&
      // 保留同一店铺/筛选已读取的审核列表，删除及末页回退时后台更新，不卸载列表。
      !(reviewScope && displayedReviewScope === reviewScope) &&
      !(
        view.value === 'library' &&
        tab.value === 'products' &&
        products.value.length &&
        products.value.every((p) => p.binding.storeId === s)
      )
    try {
      const [nextSummary, nextCapabilities, nextJobs] = await Promise.all([
        service.query({ type: 'summary', storeId: s }),
        service.pipeline({ action: 'capabilities', storeId: s }),
        progressJobs(service, s),
      ])
      assertLease(w, s)
      if (id !== ticket) return
      summary.value = nextSummary
      capabilities.value = nextCapabilities
      const completed = nextJobs.items.find(
        (job) =>
          job.status === 'succeeded' &&
          jobs.value.some((old) => old.id === job.id && old.status !== 'succeeded'),
      )
      if (completed?.kind === 'collect') notice.value = ''
      else if (
        completed?.kind === 'learn' &&
        (!Array.isArray(completed.payload.bindingIds) || !completed.payload.bindingIds.length)
      )
        notice.value = '通用资料学习已结束，请到“待审核”核对草稿。'
      jobs.value = nextJobs.items
      // The initial action banner must follow durable job state, including pause/cancel.
      if (
        notice.value === collectionNotice &&
        !jobs.value.some(
          (job) => job.kind === 'collect' && ['queued', 'running'].includes(job.status),
        )
      ) {
        notice.value = jobs.value.some(
          (job) =>
            job.kind === 'collect' &&
            ['paused', 'needs-confirmation', 'failed'].includes(job.status),
        )
          ? '商品采集已暂停或范围不完整，请查看任务原因；已取得的资料已保留。'
          : '商品采集已结束，已取得的资料已保留。'
      }
      if (view.value === 'misses') {
        const result = await service.query({
          type: 'misses',
          page: {
            storeId: s,
            search: search.value,
            offset: page.value * 20,
            limit: 20,
            status: missStatus.value,
          },
        })
        assertLease(w, s)
        if (id !== ticket) return
        misses.value = result.items
        total.value = result.total
      } else if (view.value === 'settings') {
        const result = await service.query({ type: 'settings' })
        assertLease(w, s)
        if (id !== ticket) return
        settings.value = result
      } else if (view.value === 'review') {
        const result = await pendingPage(service, s, search.value, page.value * 20, 20)
        assertLease(w, s)
        if (id !== ticket) return
        displayedReviewScope = reviewScope
        entries.value = result.items
        total.value = result.total
      } else if (tab.value === 'products') {
        const result = await service.query({
          type: 'products',
          page: { storeId: s, search: search.value, offset: page.value * 20, limit: 20 },
        })
        assertLease(w, s)
        if (id !== ticket) return
        products.value = result.items
        total.value = result.total
      } else if (tab.value === 'general') {
        const result = await service.general(
          { storeId: s, search: search.value, offset: page.value * 20, limit: 20 },
          'setup',
        )
        assertLease(w, s)
        if (id !== ticket) return
        displayedGeneralPage = generalPage
        entries.value = result.items
        total.value = result.total
      }
      if (detail.value && detailBinding.value && detailTab.value === 'sources') {
        const bindingId = detailBinding.value.id
        const latest = await service.query({
          type: 'detail',
          canonicalId: detail.value.canonical!.id,
        })
        assertLease(w, s)
        if (
          id === ticket &&
          detailBinding.value?.id === bindingId &&
          detailTab.value === 'sources'
        ) {
          detail.value = latest
          sources.value = projectedSources(latest)
        }
      }
    } catch (cause) {
      if (id === ticket && !disposed) error.value = reason(cause)
    } finally {
      if (id === ticket) {
        loading.value = false
        if (!disposed && jobs.value.some((job) => ['queued', 'running'].includes(job.status)))
          progressTimer = setTimeout(() => {
            void refresh()
          }, 1500)
      }
    }
  }
  function editable(version: KnowledgeVersion): KnowledgeDraftInput {
    return {
      id: version.id,
      expectedRevision: version.revision,
      scope: knowledgeScopeSchema.parse(version.scope),
      question: version.question,
      answer: version.answer,
      keywords: [...version.keywords],
      field: version.field,
      conflictKey: version.conflictKey,
      origin: version.origin,
      modelEvidence: version.modelEvidence,
      sourceRefs: version.sourceRefs.map((r) => ({ sourceId: r.sourceId, revision: r.revision })),
      expiresAt: version.expiresAt,
    }
  }
  function currentEntry(entry: KnowledgeEntry): KnowledgeEntry {
    const candidates = [
      detail.value?.entries.find((value) => value.id === entry.id),
      entries.value.find((value) => value.id === entry.id),
      entry,
    ].filter((value): value is KnowledgeEntry => Boolean(value))
    return candidates.reduce((latest, value) => (value.revision > latest.revision ? value : latest))
  }
  function reconcileVersion(version: KnowledgeVersion) {
    const update = (entry: KnowledgeEntry): KnowledgeEntry =>
      entry.id === version.id
        ? { ...entry, revision: version.revision, status: 'draft', draft: version }
        : entry
    if (detail.value) detail.value.entries = detail.value.entries.map(update)
    entries.value = entries.value.map(update)
  }
  function saveOnce() {
    clearTimeout(timer)
    const revision = leaseRevision.value,
      w = workspace.value,
      shop = storeId.value,
      session = draftSession
    const operation = saveTail.then(async () => {
      assertCapturedLease(revision, w, shop)
      if (session !== draftSession) throw Error('编辑内容已切换，请重新操作')
      if (!dirty.value || !draft.value || (deletingEntryId && draft.value.id === deletingEntryId))
        return
      if (!draft.value.question.trim() || !draft.value.answer.trim())
        throw Error('请填写问题和答案后保存；草稿仍保留在编辑器中')
      const input = knowledgeDraftSchema.parse(draft.value),
        generation = editGeneration
      if (!canEditScope(input.scope)) throw Error('此覆盖不属于当前店铺商品，请从所属店铺打开')
      autosave.value = '正在保存草稿…'
      try {
        const version = await client().saveDraft(input, input.id ? undefined : draftMiss.value?.id)
        assertCapturedLease(revision, w, shop)
        reconcileVersion(version)
        if (session !== draftSession) throw Error('编辑内容已切换，请重新操作')
        saved.value = version
        dirty.value = generation !== editGeneration
        if (draft.value) {
          draft.value.id = version.id
          draft.value.expectedRevision = version.revision
        }
        autosave.value = dirty.value ? '正在保存较新的编辑…' : '草稿已自动保存 · 尚未发布'
      } catch (cause) {
        if (revision === leaseRevision.value && session === draftSession)
          autosave.value = '保存失败，草稿已保留'
        throw cause
      }
    })
    saveTail = operation.catch(() => {})
    return operation
  }
  async function saveEditorAnswer() {
    const service = client()
    await saveDraft()
    const version = saved.value
    if (draftMiss.value || view.value === 'review' || !version || version.scope.kind !== 'store')
      return
    if (version.scope.storeId !== storeId.value) throw Error('店铺已切换，请重新打开问答')
    await service.publish(version)
    autosave.value = '已保存并生效'
    await refresh()
  }
  async function saveDraft() {
    const revision = leaseRevision.value,
      w = workspace.value,
      shop = storeId.value,
      session = draftSession
    do {
      await saveOnce()
      assertCapturedLease(revision, w, shop)
      if (session !== draftSession) throw Error('编辑内容已切换，请重新操作')
    } while (dirty.value && (!deletingEntryId || draft.value?.id !== deletingEntryId))
  }
  function changed() {
    editGeneration++
    dirty.value = true
    saved.value = undefined
    autosave.value = '未发布草稿'
    clearTimeout(timer)
    const revision = leaseRevision.value
    timer = setTimeout(() => {
      void saveDraft().catch((cause) => {
        if (
          !disposed &&
          revision === leaseRevision.value &&
          workspace.value === runtime.snapshot.workspaceId
        )
          error.value = reason(cause)
      })
    }, 650)
  }
  function discardDraft() {
    draftSession++
    draftMiss.value = undefined
    draftMissBinding.value = undefined
    clearTimeout(timer)
    draft.value = undefined
    dirty.value = false
    saved.value = undefined
  }
  async function deleteKnowledgeEntry(target: KnowledgeEntry) {
    const service = client()
    const revision = leaseRevision.value,
      w = workspace.value,
      shop = storeId.value
    const editingTarget = draft.value?.id === target.id
    if (editingTarget) {
      deletingEntryId = target.id
      clearTimeout(timer)
    }
    try {
      if (editingTarget) await saveTail
      assertCapturedLease(revision, w, shop)
      await service.command({
        type: 'delete-entry',
        entryId: target.id,
        expectedRevision: target.revision,
      })
      if (draft.value?.id === target.id) discardDraft()
      if (detail.value)
        detail.value.entries = detail.value.entries.filter((entry) => entry.id !== target.id)
      const profile = productProfile.profile.value
      if (profile?.knowledgePoints.some((point) => point.id === target.id)) {
        productProfile.profile.value = {
          ...profile,
          knowledgePoints: profile.knowledgePoints.filter((point) => point.id !== target.id),
        }
        try {
          const next = await service.productProfile(shop, profile.binding.id)
          const current = productProfile.profile.value
          if (current?.binding.id === next.binding.id)
            productProfile.profile.value = {
              ...current,
              knowledge: next.knowledge,
              knowledgePoints: next.knowledgePoints,
            }
        } catch {
          if (revision === leaseRevision.value)
            notice.value = '知识点已删除，重新打开商品可刷新计数'
        }
      }
    } finally {
      if (deletingEntryId === target.id) deletingEntryId = undefined
    }
  }
  async function saveSettings() {
    if (!settings.value) return
    await client().command({ type: 'save-settings', settings: settings.value })
    notice.value = '知识库设置已保存'
  }
  async function closeEditor() {
    // 包编辑与旧问答共用窗口关闭保护；保存失败不能隐藏仍有人工编辑的窗口。
    await packageSaveGuard?.()
    if (productProfile.saving.value) throw Error('正在保存商品资料，请稍候')
    if (productProfile.dirty.value && !(await productProfile.save())) {
      detailTab.value = 'profile'
      throw Error(productProfile.error.value || '商品资料尚未保存')
    }
    maintenance.clearRestorePreview()
    do {
      await saveDraft()
    } while (dirty.value)
    draftSession++
    draftMiss.value = undefined
    draftMissBinding.value = undefined
    draft.value = undefined
    saved.value = undefined
    detail.value = undefined
    detailBinding.value = undefined
    sources.value = []
    detailTab.value = 'qa'
    trial.value = undefined
    question.value = ''
    trialSku.value = ''
    resetCatalog()
    productProfile.reset()
  }
  function profileInteractionLocked() {
    if (!productProfile.saving.value) return false
    productProfile.setError('正在保存商品资料，请稍候再切换')
    return true
  }
  async function changeStore(next: string) {
    if (profileInteractionLocked()) return
    await run(async () => {
      await closeEditor()
      leaseRevision.value++
      storeId.value = next
      selection.value = []
      allScope.value = false
      page.value = 0
      trial.value = undefined
      notice.value = ''
      error.value = ''
      missStatus.value = 'open'
      missUpdating.value = ''
      misses.value = []
      total.value = 0
      await refresh()
      if (tab.value === 'training') void loadTrainingProducts()
    })
  }
  function selectLibraryTab(next: KnowledgeManagerTab) {
    tab.value = next
    view.value = 'library'
    selection.value = []
    allScope.value = false
    page.value = 0
  }
  async function changeTab(next: KnowledgeManagerTab) {
    if (profileInteractionLocked()) return
    await run(async () => {
      await closeEditor()
      selectLibraryTab(next)
      await refresh()
    })
    // Training must not hold the global busy lease while it walks product pages,
    // otherwise the shop selector becomes a silent no-op on a large catalog.
    if (tab.value === next && next === 'training') void loadTrainingProducts()
  }
  async function openTraining(target: Pick<ProductBinding, 'storeId' | 'productId'>) {
    if (target.storeId !== storeId.value)
      throw Error('商品不属于当前知识库店铺，请刷新商品列表后重试')
    const revision = leaseRevision.value
    const owner = workspace.value
    await closeEditor()
    assertCapturedLease(revision, owner, target.storeId)
    selectLibraryTab('training')
    training.selectProduct(target.productId)
    await refresh()
    if (tab.value === 'training' && trainingProductId.value === target.productId)
      void loadTrainingProducts()
  }
  async function setView(next: typeof view.value) {
    await closeEditor()
    if (next === 'misses') {
      missStatus.value = 'open'
      missUpdating.value = ''
      notice.value = ''
      error.value = ''
    }
    view.value = next
    selection.value = []
    page.value = 0
    await refresh()
  }
  async function showView(next: typeof view.value) {
    if (profileInteractionLocked()) return
    await run(() => setView(next))
  }
  async function openProduct(
    row: Pick<KnowledgeProductCard, 'canonical' | 'binding'>,
    tab: typeof detailTab.value = 'profile',
  ) {
    if (row.binding.storeId !== storeId.value) throw Error('商品不属于当前店铺，请刷新后重试')
    await closeEditor()
    const w = workspace.value,
      s = storeId.value
    const result = await client().query({ type: 'detail', canonicalId: row.canonical.id })
    assertLease(w, s)
    // 综合学习始终针对本店根商品，不能把 SKU 绑定误作独立训练包。
    const targetBinding =
      tab === 'package' && row.binding.skuId
        ? result.bindings.find(
            (binding) =>
              binding.storeId === s &&
              binding.productId === row.binding.productId &&
              !binding.skuId &&
              binding.active,
          )
        : row.binding
    if (!targetBinding) throw Error('当前商品根关联已失效，请刷新后重试')
    detail.value = result
    detailBinding.value = targetBinding
    sources.value = projectedSources(result)
    detailTab.value = tab
    question.value = ''
    trial.value = undefined
    trialSku.value = ''
    if (tab === 'profile') await loadEditorProfile()
  }
  async function loadEditorProfile() {
    const binding = detailBinding.value
    if (
      !binding ||
      productProfile.loading.value ||
      productProfile.profile.value?.binding.id === binding.id
    )
      return
    await productProfile.open(binding.id)
  }
  async function openProductProfile(row: KnowledgeProductCard, trigger?: HTMLElement) {
    await run(async () => {
      await openProduct(row)
      productProfileFocus.value = trigger
    })
  }
  async function finishEditor() {
    await closeEditor()
    productProfileFocus.value?.focus({ preventScroll: true })
  }
  async function closeProductProfile() {
    if (!(await productProfile.close())) return
    await finishEditor()
  }
  async function saveProductProfile() {
    if (!(await productProfile.save())) return false
    await finishEditor()
    return true
  }
  async function openProductPanel(
    panel: KnowledgeProductProfilePanel,
    create = false,
    entryId?: string,
  ) {
    await run(async () => {
      if (!detailBinding.value || productProfile.saving.value) return
      if (panel === 'trial') {
        if (productProfile.dirty.value) {
          productProfile.setError('请先保存或取消商品资料修改，再进入 AI 训练场')
          return
        }
        await openTraining(detailBinding.value)
        return
      }
      await packageSaveGuard?.()
      await saveDraft()
      detailTab.value = panel
      if (entryId) {
        const point = editableEntries.value.find((entry) => entry.id === entryId)
        if (!point) throw Error('该知识点已变化，请重新打开商品')
        editEntry(point)
      } else if (create) await writeOne()
    })
  }
  function editEntry(entry: KnowledgeEntry) {
    entry = currentEntry(entry)
    if (!canEditScope(entry.draft.scope)) throw Error('此覆盖不属于当前店铺商品，请从所属店铺打开')
    draftSession++
    draftMiss.value = undefined
    draftMissBinding.value = undefined
    draft.value = editable(entry.draft)
    saved.value = entry.draft
    dirty.value = false
    autosave.value = entry.approved ? '编辑后保存为草稿，旧审核版仍保留' : '草稿 · 尚未发布'
  }
  async function createOverride(entry: KnowledgeEntry) {
    await saveDraft()
    const version = currentEntry(entry).draft
    draftSession++
    draftMiss.value = undefined
    draftMissBinding.value = undefined
    draft.value = {
      scope: detailBinding.value
        ? { kind: 'binding', bindingId: detailBinding.value.id }
        : { kind: 'store', storeId: storeId.value },
      question: version.question,
      answer: version.answer,
      keywords: [...version.keywords],
      field: version.field,
      conflictKey: version.conflictKey,
      origin: 'manual',
      sourceRefs: version.sourceRefs.map((ref) => ({
        sourceId: ref.sourceId,
        revision: ref.revision,
      })),
      expiresAt: version.expiresAt,
    }
    saved.value = undefined
    dirty.value = true
    detailTab.value = 'qa'
    autosave.value = '新的本店覆盖草稿，原共享知识保留'
    changed()
  }
  async function writeOne() {
    await saveDraft()
    if (view.value === 'library' && tab.value === 'products' && !detail.value) {
      addingProduct.value = true
      await loadCanonicals()
      return
    }
    draftSession++
    draftMiss.value = undefined
    draftMissBinding.value = undefined
    draft.value = {
      scope: detailBinding.value
        ? { kind: 'binding', bindingId: detailBinding.value.id }
        : { kind: 'store', storeId: storeId.value },
      question: '',
      answer: '',
      keywords: [],
      field: 'fact',
      origin: 'manual',
      sourceRefs: [],
    }
    dirty.value = false
    saved.value = undefined
    autosave.value = '填写问题和答案后自动保存草稿'
  }
  async function writeMissAnswer(miss: NonNullable<typeof draftMiss.value>) {
    if (miss.storeId !== storeId.value) throw Error('请从待学问题所属店铺补充答案')
    const w = workspace.value,
      s = storeId.value
    const binding = await client().query({ type: 'miss-answer-target', missId: miss.id })
    assertLease(w, s)
    await writeOne()
    assertLease(w, s)
    if (!draft.value) return
    draftMiss.value = miss
    draftMissBinding.value = binding ?? undefined
    if (binding) draft.value.scope = { kind: 'binding', bindingId: binding.id }
    draft.value.question = miss.question
    changed()
  }
  function setScope(value: string) {
    if (!draft.value) return
    const scope: KnowledgeScope =
      value === 'canonical' && detail.value?.canonical
        ? { kind: 'canonical', canonicalId: detail.value.canonical.id }
        : value === 'template'
          ? { kind: 'template', storeIds: [storeId.value] }
          : value.startsWith('binding:')
            ? { kind: 'binding', bindingId: value.slice(8) }
            : { kind: 'store', storeId: storeId.value }
    draft.value.scope = scope
    if (['canonical', 'template'].includes(scope.kind)) {
      draft.value.field = 'fact'
      draft.value.expiresAt = null
    }
    changed()
  }
  const scopeValue = computed(() =>
    draft.value?.scope.kind === 'binding'
      ? `binding:${draft.value.scope.bindingId}`
      : draft.value?.scope.kind,
  )
  function templateShop(id: string, enabled: boolean) {
    if (draft.value?.scope.kind !== 'template') return
    draft.value.scope.storeIds = enabled
      ? [...new Set([...draft.value.scope.storeIds, id])]
      : draft.value.scope.storeIds.filter((s) => s !== id)
    changed()
  }
  async function prepareReview(values?: KnowledgeEntry[]) {
    await saveDraft()
    if (dirty.value) throw Error('草稿在保存期间又有修改，请保存后重新审核')
    const list =
      values?.map(currentEntry) ??
      (saved.value
        ? [
            {
              id: saved.value.id,
              revision: saved.value.revision,
              status: 'draft' as const,
              draft: saved.value,
              approved: null,
            },
          ]
        : [])
    if (!list.length) throw Error('没有可审核的草稿')
    reviewEntries.value = list
    excluded.value = []
    const shops = new Set<string>()
    for (const entry of list) {
      const scope = entry.draft.scope
      if (scope.kind === 'template') scope.storeIds.forEach((id) => shops.add(id))
      else if (scope.kind === 'store') shops.add(scope.storeId)
      else if (scope.kind === 'canonical')
        (await client().query({ type: 'detail', canonicalId: scope.canonicalId })).bindings.forEach(
          (b) => shops.add(b.storeId),
        )
      else {
        const binding = detail.value?.bindings.find((b) => b.id === scope.bindingId)
        shops.add(binding?.storeId || storeId.value)
      }
    }
    affected.value = [...shops].map((id) => stores.value.find((s) => s.id === id)?.storeName || id)
  }
  async function confirmPublish() {
    const values = reviewEntries.value.filter((e) => !excluded.value.includes(e.id))
    if (!values.length) throw Error('请至少保留一个条目')
    const service = client()
    const targetResult = await service.pipeline({
      action: 'review-targets',
      storeId: storeId.value,
      entryIds: reviewEntries.value.map((e) => e.id),
    })
    batchResults.value = await publishKnowledgeBatch(
      reviewEntries.value,
      excluded.value,
      service.publish,
      async (entry) => {
        const shopName = (id: string) =>
          runtime.snapshot.stores.find((shop) => shop.id === id)?.storeName || id
        if (targetResult.targets?.[entry.id]) {
          let label = targetResult.targets[entry.id]!
          for (const shop of runtime.snapshot.stores)
            label = label.replaceAll(shop.id, shop.storeName)
          return label
        }
        const scope = entry.draft.scope
        if (scope.kind === 'canonical') {
          const detail = await service.query({ type: 'detail', canonicalId: scope.canonicalId })
          return (
            detail.bindings
              .filter((b) => !b.skuId)
              .map((b) => `${shopName(b.storeId)}/${b.productId}`)
              .join('、') ||
            detail.canonical?.title ||
            scope.canonicalId
          )
        }
        if (scope.kind === 'binding')
          return (
            detail.value?.bindings.find((b) => b.id === scope.bindingId)?.productId ||
            `商品关联 ${scope.bindingId}`
          )
        return scope.kind === 'store'
          ? `店铺 ${shopName(scope.storeId)}`
          : `通用模板 ${scope.storeIds.map(shopName).join('、')}`
      },
    )
    reviewEntries.value = []
    notice.value = `已发布 ${batchResults.value.filter((r) => r.status === 'approved').length} 条，跳过 ${batchResults.value.filter((r) => r.status === 'skipped').length} 条，失败 ${batchResults.value.filter((r) => r.status === 'failed').length} 条；请查看逐商品结果。`
    await refresh()
    if (detail.value && detailBinding.value)
      await openProduct(
        {
          canonical: detail.value.canonical!,
          binding: detailBinding.value,
        },
        'qa',
      )
  }
  const pendingPage = (
    service: ReturnType<typeof client>,
    shop: string,
    query: string,
    offset: number,
    limit: number,
  ) =>
    service.query({
      type: 'entries',
      page: { storeId: shop, search: query, offset, limit },
      status: 'draft',
    })
  function listingScope() {
    return {
      revision: leaseRevision.value,
      w: workspace.value,
      shop: storeId.value,
      view: view.value,
      tab: tab.value,
      search: search.value,
      total: total.value,
    }
  }
  function assertListing(scope: ReturnType<typeof listingScope>) {
    assertCapturedLease(scope.revision, scope.w, scope.shop)
    if (scope.view !== view.value || scope.tab !== tab.value || scope.search !== search.value)
      throw Error('筛选范围已变化，请重新选择')
  }
  function listingPage(
    service: ReturnType<typeof client>,
    scope: ReturnType<typeof listingScope>,
    offset: number,
    limit: number,
  ) {
    return scope.view === 'review'
      ? pendingPage(service, scope.shop, scope.search, offset, limit)
      : scope.tab === 'products'
        ? service.query({
            type: 'products',
            page: { storeId: scope.shop, search: scope.search, offset, limit },
          })
        : service.general({ storeId: scope.shop, search: scope.search, offset, limit }, 'setup')
  }
  async function bulkReview() {
    const scope = listingScope(),
      service = client(),
      selected = new Set(selection.value),
      values: KnowledgeEntry[] = []
    let revision: number | undefined
    for (let offset = 0; offset < scope.total; offset += 100) {
      const result = await listingPage(service, scope, offset, 100)
      assertListing(scope)
      if (revision !== undefined && revision !== result.revision)
        throw Error('批量范围已变化，请重新选择')
      revision = result.revision
      for (const item of result.items) {
        if ('binding' in item && selected.has(item.binding.id)) {
          const d = await service.query({
            type: 'detail',
            canonicalId: item.canonical.id,
            storeId: scope.shop,
          })
          assertListing(scope)
          values.push(...d.entries.filter((entry) => entry.status === 'draft'))
        } else if ('draft' in item && selected.has(item.id)) values.push(item)
      }
    }
    assertListing(scope)
    await prepareReview([...new Map(values.map((entry) => [entry.id, entry])).values()])
  }
  /**
   * 商品卡「通过审核」：等价于只勾选这一件商品后执行“审核所选草稿”并全部确认发布。
   * 取该商品本店详情里的全部草稿（问答、资料整理、图片说明都是知识条目），逐条走原有
   * publish 命令（来源/版本/有效期校验不变），AI 只检索 approved 版本，所以发布成功的条目即可被调用。
   * 不新增接口；失败条目保留草稿并在逐商品结果里给出原因。
   */
  async function approveProduct(row: KnowledgeProductCard, confirmed = false) {
    const revision = leaseRevision.value,
      w = workspace.value,
      shop = storeId.value,
      service = client()
    approvingId.value = row.binding.id
    try {
      await saveDraft()
      if (dirty.value) throw Error('草稿在保存期间又有修改，请保存后重新审核')
      const d = await service.query({
        type: 'detail',
        canonicalId: row.canonical.id,
        storeId: shop,
      })
      assertCapturedLease(revision, w, shop)
      const list = [
        ...new Map(
          d.entries
            .filter((entry) => entry.status === 'draft')
            .map((entry) => [entry.id, currentEntry(entry)]),
        ).values(),
      ].filter((entry) => entry.status === 'draft')
      if (!list.length) {
        approveConfirm.value = undefined
        notice.value = `“${row.binding.title || row.canonical.title}”没有待审核的草稿。`
        await refresh()
        return
      }
      if (!confirmed && list.length > approveConfirmThreshold) {
        approveConfirm.value = { row, count: list.length }
        return
      }
      approveConfirm.value = undefined
      const label = `${row.binding.productId} ${row.binding.title || row.canonical.title}`
      const results = await publishKnowledgeBatch(list, [], service.publish, async () => label)
      assertCapturedLease(revision, w, shop)
      const ok = results.filter((r) => r.status === 'approved').length,
        failed = results.filter((r) => r.status === 'failed').length
      notice.value = failed
        ? `已通过 ${ok} 条，失败 ${failed} 条（草稿保留），失败原因见逐条结果。`
        : `已通过 ${ok} 条，AI 客服现在可以检索这些知识。`
      if (failed) batchResults.value = results
      await refresh()
    } finally {
      if (approvingId.value === row.binding.id) approvingId.value = ''
    }
  }
  async function selectAll() {
    const scope = listingScope(),
      service = client()
    if (scope.total > 1000) throw Error('当前范围超过1000项，请缩小筛选')
    const ids: string[] = []
    let revision: number | undefined
    for (let offset = 0; offset < scope.total; offset += 100) {
      const result = await listingPage(service, scope, offset, 100)
      assertListing(scope)
      if (revision !== undefined && revision !== result.revision)
        throw Error('筛选范围已变化，请重选')
      revision = result.revision
      ids.push(...result.items.map((item) => ('binding' in item ? item.binding.id : item.id)))
    }
    assertListing(scope)
    selection.value = [...new Set(ids)]
    allScope.value = true
  }
  function clearSelection() {
    selection.value = []
    allScope.value = false
  }
  async function learnSelected() {
    const scope = listingScope(),
      service = client(),
      selected = new Set(selection.value)
    if (scope.view !== 'library' || scope.tab !== 'products' || !selected.size)
      throw Error('请先选择商品')
    const selectedKey = [...selected].sort().join('\u0000')
    const bindings = new Map<string, ProductBinding>()
    let revision: number | undefined
    const assertSelected = () => {
      assertListing(scope)
      if ([...new Set(selection.value)].sort().join('\u0000') !== selectedKey)
        throw Error('所选商品已变化，请重新选择')
    }
    for (let offset = 0; offset < scope.total; offset += 100) {
      const result = await listingPage(service, scope, offset, 100)
      assertSelected()
      if (revision !== undefined && revision !== result.revision)
        throw Error('商品范围已变化，请重新选择')
      revision = result.revision
      for (const item of result.items)
        if ('binding' in item && selected.has(item.binding.id))
          bindings.set(item.binding.id, item.binding)
    }
    assertSelected()
    if (bindings.size !== selected.size) throw Error('所选商品已变化，请重新选择')
    await learnProducts([...bindings.values()], assertSelected)
  }
  function select(id: string, checked: boolean) {
    selection.value = checked
      ? [...new Set([...selection.value, id])]
      : selection.value.filter((value) => value !== id)
    allScope.value = false
  }
  async function unlinkSelected() {
    const scope = listingScope(),
      service = client()
    if (scope.view !== 'library' || scope.tab !== 'products')
      throw Error('仅商品列表支持批量解除关联')
    const selected = new Set(selection.value)
    if (!selected.size) throw Error('请先选择要解除关联的商品')
    const bindings: ProductBinding[] = []
    let revision: number | undefined
    for (let offset = 0; offset < scope.total; offset += 100) {
      const result = await service.query({
        type: 'products',
        page: { storeId: scope.shop, search: scope.search, offset, limit: 100 },
      })
      assertListing(scope)
      if (revision !== undefined && revision !== result.revision)
        throw Error('批量范围已变化，请重新选择')
      revision = result.revision
      for (const item of result.items)
        if ('binding' in item && selected.has(item.binding.id)) bindings.push(item.binding)
    }
    assertListing(scope)
    if (bindings.length !== selected.size) throw Error('部分商品已变化，请重新选择')
    for (const binding of bindings)
      await service.command({
        type: 'unlink',
        bindingId: binding.id,
        expectedRevision: binding.revision,
      })
    selection.value = []
    allScope.value = false
    notice.value = `已解除 ${bindings.length} 个店铺商品及其SKU关联，共享内容仍保留`
    await refresh()
  }
  async function doTrial() {
    const w = workspace.value,
      s = storeId.value
    if (!question.value.trim()) throw Error('请填写试问问题')
    const result = await client().trial({
      storeId: s,
      productId: detailBinding.value?.productId,
      skuId: trialSku.value,
      query: question.value,
    })
    assertLease(w, s)
    trial.value = result
  }
  async function collectCatalog() {
    // 目录校验与提交由 catalog controller 负责；这里只做采集后的跨视图切换。
    if (!(await collectCatalogSelection())) return
    notice.value = collectionNotice
    tab.value = 'products'
    view.value = 'library'
    search.value = ''
    page.value = 0
    await refresh()
  }
  const chooseSources = () => ingestion.choose()
  const applyImport = ingestion.apply
  const contextStore = (context: KnowledgeWindowContext) =>
    context.storeId || stores.value[0]?.id || ''
  const contextAlreadyApplied = (context: KnowledgeWindowContext) =>
    context.workspaceId === workspace.value &&
    context.revision <= contextRevision &&
    contextStore(context) === storeId.value
  async function applyContext(context: KnowledgeWindowContext) {
    if (disposed) return
    if (context.workspaceId !== runtime.snapshot.workspaceId) return
    if (contextAlreadyApplied(context)) return
    maintenance.clearRestorePreview()
    await saveDraft()
    if (context.workspaceId !== runtime.snapshot.workspaceId) return
    if (contextAlreadyApplied(context)) return
    await closeEditor()
    if (context.workspaceId !== runtime.snapshot.workspaceId) return
    if (contextAlreadyApplied(context)) return
    leaseRevision.value++
    contextRevision = context.revision
    trainingSession.value++
    workspace.value = context.workspaceId
    storeId.value = contextStore(context)
    // The store watcher clears the previous shop's training preset; apply the
    // owner's new preset only after that synchronous invalidation has flushed.
    await nextTick()
    if (
      disposed ||
      contextRevision !== context.revision ||
      context.workspaceId !== runtime.snapshot.workspaceId
    )
      return
    draft.value = undefined
    detail.value = undefined
    selectLibraryTab(context.tab || 'products')
    training.selectProduct(tab.value === 'training' ? context.productId || '' : '')
    if (context.workspaceId === runtime.snapshot.workspaceId && currentStore.value) error.value = ''
    await refresh()
    if (tab.value === 'training') void loadTrainingProducts()
  }
  async function applyReplacementContext(context: KnowledgeWindowContext) {
    if (disposed) throw Error('知识库窗口已关闭')
    // A refresh may resolve after its result was superseded by another refresh.
    // Wait for the actual owner snapshot, after workspace invalidation watchers,
    // rather than treating completion of an individual request as a handoff.
    await new Promise<void>((resolve, reject) => {
      let settled = false
      let stop = () => {}
      const cancel = () => finish(Error('知识库窗口已关闭，已取消工作区交接'))
      const finish = (cause?: unknown) => {
        if (settled) return
        settled = true
        stop()
        clearTimeout(timer)
        replacementWaiters.delete(cancel)
        if (cause) reject(cause)
        else resolve()
      }
      replacementWaiters.add(cancel)
      stop = watch(
        () => runtime.snapshot.workspaceId,
        (workspaceId) => {
          if (workspaceId === context.workspaceId) finish()
        },
        { flush: 'post' },
      )
      const timer = setTimeout(
        () => finish(Error('工作区交接尚未完成，请从目标店铺重新打开知识库')),
        10000,
      )
      if (runtime.snapshot.workspaceId === context.workspaceId) finish()
      void runtime.refresh().catch(finish)
    })
    await nextTick()
    if (disposed) throw Error('知识库窗口已关闭')
    await applyContext(context)
    if (disposed) throw Error('知识库窗口已关闭')
    if (
      runtime.snapshot.workspaceId !== context.workspaceId ||
      workspace.value !== context.workspaceId ||
      (context.storeId && storeId.value !== context.storeId)
    )
      throw Error('账号工作区已再次改变，请从目标店铺重新打开知识库')
  }
  async function hide() {
    if (busy.value) {
      error.value = '正在处理操作，请完成后再关闭知识库'
      return
    }
    if (!(await productProfile.prepareLeave())) return
    await run(async () => {
      await packageSaveGuard?.()
      do {
        await saveDraft()
      } while (dirty.value)
      trainingSession.value++
      await client().hide()
    })
  }
  async function prepareLeave() {
    if (busy.value) {
      error.value = '正在处理操作，请完成后再离开知识库'
      return false
    }
    if (!(await productProfile.prepareLeave())) return false
    try {
      await packageSaveGuard?.()
      if (dirty.value) await saveDraft()
      return true
    } catch (cause) {
      error.value = `草稿未保存：${reason(cause)}。请重试后再离开`
      return false
    }
  }
  onMounted(async () => {
    await runtime.refresh()
    if (disposed) return
    workspace.value = runtime.snapshot.workspaceId
    const service = client()
    const mountedRevision = leaseRevision.value
    offContext = service.onContext?.((context) => {
      void applyContext(context).catch((cause) => {
        if (
          context.workspaceId === workspace.value &&
          workspace.value === runtime.snapshot.workspaceId
        )
          error.value = reason(cause)
      })
    })
    offClose = service.onCloseRequest?.(() => {
      void hide()
    })
    try {
      const context = await service.context()
      if (disposed) return
      if (context) {
        await applyContext(context)
        if (initialProblems && view.value !== 'misses') await setView('misses')
      } else {
        storeId.value = stores.value[0]?.id || ''
        await refresh()
      }
    } catch (cause) {
      if (!disposed && mountedRevision === leaseRevision.value) error.value = reason(cause)
    }
  })
  watch(
    () => runtime.snapshot.workspaceId,
    (next) => {
      if (workspace.value && next !== workspace.value) {
        leaseRevision.value++
        draftSession++
        draftMiss.value = undefined
        draftMissBinding.value = undefined
        editGeneration++
        ticket++
        activeRun = undefined
        busy.value = false
        loading.value = false
        clearTimeout(timer)
        saveTail = Promise.resolve()
        contextRevision = -1
        draft.value = undefined
        dirty.value = false
        saved.value = undefined
        autosave.value = ''
        detail.value = undefined
        detailBinding.value = undefined
        detailTab.value = 'qa'
        sources.value = []
        trial.value = undefined
        question.value = ''
        trialSku.value = ''
        products.value = []
        training.reset()
        displayedGeneralPage = ''
        displayedReviewScope = ''
        entries.value = []
        jobs.value = []
        misses.value = []
        missStatus.value = 'open'
        missUpdating.value = ''
        settings.value = undefined
        summary.value = undefined
        capabilities.value = undefined
        resetLearning()
        total.value = 0
        selection.value = []
        allScope.value = false
        reviewEntries.value = []
        excluded.value = []
        affected.value = []
        addingProduct.value = false
        removing.value = false
        newTitle.value = ''
        newProductId.value = ''
        canonicalId.value = ''
        canonicals.value = []
        maintenance.reset()
        deleteReview.value = undefined
        resetCatalog()
        productProfile.reset()
        ingestion.reset()
        batchResults.value = []
        workspace.value = next
        storeId.value = ''
        view.value = 'library'
        tab.value = 'products'
        search.value = ''
        page.value = 0
        notice.value = ''
        error.value = '账号工作区已改变，请从目标店铺重新打开知识库'
      }
    },
  )
  watch(
    () => runtime.snapshot,
    () => {
      if (workspace.value === runtime.snapshot.workspaceId && storeId.value) void refresh()
    },
  )
  watch(search, () => {
    selection.value = []
    allScope.value = false
    if (page.value !== 0) page.value = 0
    else void refresh()
  })
  watch(page, () => {
    selection.value = []
    allScope.value = false
    void refresh()
  })
  onBeforeUnmount(() => {
    disposed = true
    training.reset()
    for (const cancel of replacementWaiters) cancel()
    ticket++
    clearTimeout(timer)
    clearTimeout(progressTimer)
    offContext?.()
    offClose?.()
    productProfile.reset()
  })
  return {
    desktop,
    storeId,
    search,
    page,
    tab,
    view,
    error,
    notice,
    loading,
    busy,
    products,
    trainingProducts,
    trainingProductId,
    trainingSession,
    trainingLoading,
    trainingError,
    entries,
    total,
    summary,
    jobs,
    backgroundJobs,
    jobAction,
    misses,
    missStatus,
    missUpdating,
    changeMissStatus,
    updateMissDisposition,
    settings,
    capabilities,
    selection,
    allScope,
    detail,
    editableEntries,
    editableBindings,
    sourceOriginLabel,
    detailBinding,
    detailTab,
    setPackageSaveGuard,
    draft,
    autosave,
    reviewEntries,
    excluded,
    affected,
    question,
    trial,
    trialSku,
    sources,
    removing,
    addingProduct,
    newTitle,
    newProductId,
    canonicalId,
    canonicals,
    loadCanonicals,
    catalog,
    catalogIds,
    catalogAll,
    catalogOpen,
    catalogSearch,
    preparingLearning,
    estimate,
    stores,
    currentStore,
    client,
    run,
    refresh,
    saveEditorAnswer,
    saveDraft,
    prepareLeave,
    discardDraft,
    deleteKnowledgeEntry,
    saveSettings,
    closeEditor,
    changeStore,
    changeTab,
    showView,
    openProduct,
    openProductProfile,
    productProfile: productProfile.profile,
    productProfileForm: productProfile.form,
    productProfileLoading: productProfile.loading,
    productProfileSaving: productProfile.saving,
    productProfileError: productProfile.error,
    productProfileFocus,
    loadEditorProfile,
    finishEditor,
    closeProductProfile,
    updateProductProfileForm: productProfile.updateForm,
    saveProductProfile,
    openProductPanel,
    openTraining,
    loadTrainingProducts,
    editEntry,
    createOverride,
    writeOne,
    writeMissAnswer,
    draftMiss,
    draftMissBinding,
    createProduct,
    setScope,
    scopeValue,
    templateShop,
    prepareReview,
    confirmPublish,
    bulkReview,
    approveProduct,
    approveConfirm,
    approvingId,
    selectAll,
    clearSelection,
    learnSelected,
    select,
    unlinkSelected,
    removeBinding,
    doTrial,
    backup,
    backupStore,
    deleteReview,
    previewDeleteFamily,
    confirmDeleteFamily,
    restorePreview,
    clearScope,
    clearPreview,
    clearConfirmation,
    previewClear,
    clearKnowledge,
    chooseRestore,
    chooseStoreRestore,
    restoreBackup,
    loadCatalog,
    readCatalog,
    retryRead,
    loadCatalogThumbnail,
    collectCatalog,
    learnProduct,
    recognizeProduct,
    ocrPreview,
    startLearn,
    chooseSources,
    learnStore,
    saveImageDescriptions,
    applyImport,
    importPreview,
    batchResults,
    hide,
    changed,
  }
}
