<script setup lang="ts">
import { setupTopicFor } from '@/shared/knowledge/setup-questions'
import { useShopSetupStore } from '@/modules/shops'
import KnowledgeStoreSelect from './KnowledgeStoreSelect.vue'
import type { KnowledgeEntry } from '@/shared/contracts/knowledge'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import IconSearch from '@/UI/icons/IconSearch.vue'
import { knowledgeCollectionResultsSchema } from '@/shared/contracts/knowledge-pipeline'
import { collectionIssueLabel } from '../collection-issue'
import KnowledgeToolbar from './KnowledgeToolbar.vue'
import KnowledgeProductRawMetadata from './KnowledgeProductRawMetadata.vue'
import { platformProductDetailSchema } from '@/shared/contracts/platform-product'
import { useRuntimeStore } from '@/shared/state/runtime'
import ReviewProductSummary from './ReviewProductSummary.vue'
import KnowledgeSourceImage from './KnowledgeSourceImage.vue'
import KnowledgeImportPreview from './KnowledgeImportPreview.vue'
import KnowledgeBatchResult from './KnowledgeBatchResult.vue'
import KnowledgeJobProgress from './KnowledgeJobProgress.vue'
import KnowledgeCatalogDialog from './KnowledgeCatalogDialog.vue'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'
import ProductSelect from '@/shared/ui/ProductSelect.vue'
import KnowledgeProductImage from '@/shared/ui/ProductImage.vue'
import KnowledgeTitlePairs from './KnowledgeTitlePairs.vue'
import KnowledgeProductCards from './KnowledgeProductCards.vue'
import KnowledgeProductProfileDialog from './KnowledgeProductProfileDialog.vue'
import KnowledgeProductReplyRequests from './KnowledgeProductReplyRequests.vue'
import ShopTrainingPanel from './ShopTrainingPanel.vue'
import KnowledgeOcrPreview from './KnowledgeOcrPreview.vue'
import KnowledgeImageEditorDialog from './KnowledgeImageEditorDialog.vue'
import {
  platformImageNote,
  sortPlatformImageNotes,
  type PlatformImageNoteSave,
} from '../platform-image-notes'
import { productRawView } from '@/shared/knowledge/product-raw-material'
import { displayProductSource } from '../product-source-display'
import {
  buildProductTrainingInput,
  type ProductTrainingDescriptions,
} from '@/shared/knowledge/product-training-input'
import { sourceFileLabel } from '@/shared/knowledge/source-locator-label'
import KnowledgeDraftEditor from './KnowledgeDraftEditor.vue'
import { createProductPackageActions } from '../product-package-actions'
import KnowledgeProductPackage from './KnowledgeProductPackage.vue'
import KnowledgeReviewDialog from './KnowledgeReviewDialog.vue'
import type { KnowledgeSource, KnowledgeVersion } from '@/shared/contracts/knowledge'
import {
  entryStatusLabel,
  scopeLabel,
  fieldLabel,
  sourceLabel,
  productStatusLabel,
  missStatusLabel,
} from '../manager-labels'
import { useKnowledgeManager } from '../manager-controller'
import { onBeforeRouteLeave } from 'vue-router'
const QcReplyPanel = defineAsyncComponent(() =>
  import('@/modules/quality').then((module) => module.QcReplyPanel),
)
const props = withDefaults(defineProps<{ embedded?: boolean; problemEntry?: boolean }>(), {
  embedded: false,
})
const problemSource = ref<'qc' | 'misses'>(props.problemEntry ? 'qc' : 'misses')
const runtime = useRuntimeStore()
// 仅已知商品快照使用结构化查看；其余原料仍保留原文，不以任意JSON冒充采集成功。
function productMaterial(source: KnowledgeSource) {
  if (source.kind !== 'platform') return null
  try {
    const parsed = platformProductDetailSchema.safeParse(JSON.parse(source.text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
const {
  ocrPreview,
  recognizeProduct,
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
  backgroundJobs,
  jobAction,
  jobs,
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
  deleteKnowledgeEntry,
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
  catalog,
  loadCatalogThumbnail,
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
  discardDraft,
  saveSettings,
  changeStore,
  changeTab,
  showView,
  openProduct,
  openProductProfile,
  productProfile,
  productProfileForm,
  productProfileLoading,
  productProfileSaving,
  productProfileError,
  loadEditorProfile,
  finishEditor,
  closeProductProfile,
  updateProductProfileForm,
  saveProductProfile,
  openProductPanel,
  openTraining,
  loadTrainingProducts,
  editEntry,
  createOverride,
  writeOne,
  writeMissAnswer,
  closeEditor,
  draftMiss,
  draftMissBinding,
  createProduct,
  setScope,
  scopeValue,
  templateShop,
  prepareReview,
  confirmPublish,
  bulkReview,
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
  readCatalog,
  retryRead,
  collectCatalog,
  learnProduct,
  saveImageDescriptions,
  startLearn,
  chooseSources,
  learnStore,
  applyImport,
  importPreview,
  batchResults,
  prepareLeave,
  approveProduct,
  approveConfirm,
  approvingId,
  changed,
} = useKnowledgeManager(props.problemEntry)
const showQuality = computed(() => view.value === 'misses' && problemSource.value === 'qc')
watch(
  () => props.problemEntry,
  async (open) => {
    if (open) {
      if (view.value !== 'misses') await showView('misses')
      if (view.value === 'misses') problemSource.value = 'qc'
    } else if (view.value === 'misses') await showView('library')
  },
)
async function selectProblemSource(source: typeof problemSource.value) {
  if (source !== problemSource.value)
    await run(async () => {
      await closeEditor()
      problemSource.value = source
    })
}
// 图片加载器仅随店铺、工作区或显示范围变化。普通进度刷新不应取消预览。
const packageActions = computed(() =>
  detailBinding.value
    ? createProductPackageActions(client(), storeId.value, detailBinding.value.id)
    : undefined,
)
const loadAsset = computed(() => client().asset)
const editorProduct = computed(() => {
  const binding = detailBinding.value
  if (!binding) return undefined
  const cards = [...products.value, ...trainingProducts.value]
  return (
    cards.find((card) => card.binding.id === binding.id) ??
    cards.find(
      (card) =>
        card.binding.storeId === binding.storeId &&
        card.binding.productId === binding.productId &&
        !card.binding.skuId,
    )
  )
})
const editorThumbnail = computed(
  () =>
    editorProduct.value?.imageAssetIds?.[0] ||
    editorProduct.value?.sourceSummary.thumbnailAssetId ||
    productProfile.value?.images[0]?.assetId,
)

const canonicalProductOptions = computed(() =>
  canonicals.value.map((product) => ({
    value: product.id,
    title: product.title || '未命名商品',
    subtitle: product.code || undefined,
    assetId: product.thumbnailAssetId,
  })),
)
const skuProductOptions = computed(() =>
  (detail.value?.bindings ?? [])
    .filter((binding) => binding.storeId === storeId.value && binding.skuId && binding.active)
    .map((binding) => ({
      value: binding.skuId,
      title: binding.title,
      subtitle: `SKU ${binding.skuId}`,
      assetId: sources.value.find(
        (source) => source.bindingId === binding.id && source.locator.imageAssetId,
      )?.locator.imageAssetId,
    })),
)
const productListVisible = computed(() => view.value === 'library' && tab.value === 'products')
const reviewEditor = computed(() => view.value === 'review' && !!draft.value && !detail.value)
const editedProducts = computed(
  () => entries.value.find((entry) => entry.id === draft.value?.id)?.reviewProducts,
)
const policyTab = computed(() => view.value === 'library' && tab.value === 'general')
const shopSetup = useShopSetupStore()
function questionGroupTitle(item: KnowledgeVersion) {
  const questions = [item.question, ...(item.keywords ?? [])]
    .map((text) => text.trim())
    .filter(Boolean)
  return [...new Set(questions)].join(' || ')
}
function editPolicy(entry: KnowledgeEntry) {
  const item = entry.approved
  const topic = item && setupTopicFor(item.conflictKey)
  if (
    topic &&
    item?.scope.kind === 'store' &&
    item.scope.storeId === storeId.value &&
    !summary.value?.readOnly
  )
    shopSetup.open(storeId.value, { keepKnowledgeOpen: true, topic })
}
watch(
  () => shopSetup.visible,
  (visible, wasVisible) => {
    if (!visible && wasVisible && policyTab.value) void refresh()
  },
)
const collectionReceipt = computed(() => {
  if (view.value !== 'library' || tab.value !== 'products') return undefined
  const collected = jobs.value
    .filter((job) => job.kind === 'collect' && job.storeId === storeId.value)
    .sort((a, b) => b.createdAt - a.createdAt)
  for (const job of collected) {
    if (
      job.status !== 'needs-confirmation' ||
      job.progress.total === null ||
      job.progress.completed !== job.progress.total
    )
      continue
    const results = knowledgeCollectionResultsSchema.safeParse(job.checkpoint.results)
    const pending = results.success ? results.data.filter((row) => row.limitations.length) : []
    if (pending.length) return { job, pending }
  }
  const job = collected.find((job) => job.status === 'succeeded')
  return job ? { job, pending: [] } : undefined
})
const selectedLearningJobs = computed(() => {
  const selected = jobs.value
    .filter(
      (job) =>
        job.storeId === storeId.value &&
        job.kind === 'learn' &&
        Array.isArray(job.payload.bindingIds) &&
        job.payload.bindingIds.length &&
        !job.payload.productLearning &&
        !job.payload.organize &&
        !job.payload.automaticFill,
    )
    .sort((a, b) => b.createdAt - a.createdAt)
  return selected.filter(
    (job, index) =>
      (index === 0 && job.status !== 'succeeded') ||
      ['queued', 'running', 'paused', 'needs-confirmation'].includes(job.status),
  )
})
const inlineJobs = computed(() => {
  const receipt = collectionReceipt.value
  if (!receipt) return backgroundJobs.value
  return backgroundJobs.value.filter(
    (job) =>
      job.id !== receipt.job.id &&
      !(
        job.kind === 'collect' &&
        job.status === 'paused' &&
        job.progress.completed === 0 &&
        job.createdAt < receipt.job.createdAt
      ),
  )
})
if (props.embedded) onBeforeRouteLeave(prepareLeave)
const packagePanel = ref<{ saveBeforeClose(): Promise<void> }>()
const platformLearningPanels = ref<InstanceType<typeof KnowledgeImageEditorDialog>[]>([])
function preparePlatformLearningClose() {
  // Vue collects template refs declared inside v-for into an array.
  for (const panel of platformLearningPanels.value) panel.prepareClose()
}
setPackageSaveGuard(async () => {
  await packagePanel.value?.saveBeforeClose()
  preparePlatformLearningClose()
})
/** 页签切换先保存人工包草稿，保存失败保留原页与编辑内容。 */
async function switchDetailTab(next: typeof detailTab.value) {
  await packagePanel.value?.saveBeforeClose()
  if (next === detailTab.value) return
  preparePlatformLearningClose()
  await saveDraft()
  detailTab.value = next
  if (next === 'profile') await loadEditorProfile()
}
const supportsProductPackages = computed(
  () =>
    runtime.snapshot.capabilities.modelMode === 'local' &&
    currentStore.value?.platform === 'pdd-web',
)
watch(supportsProductPackages, (supported) => {
  if (!supported && detailTab.value === 'package') run(() => switchDetailTab('sources'))
})
/** 本机拼多多整件入口统一到包学习，避免旧问答管线重复付费理解同一份图片。 */
async function learnDetailProduct() {
  if (!detailBinding.value) return
  if (supportsProductPackages.value) await switchDetailTab('package')
  else await learnProduct(detailBinding.value)
}
const missFilters = [
  { value: 'open', label: '待处理' },
  { value: 'resolved', label: '已解决' },
  { value: 'ignored', label: '已忽略' },
] as const
const pageIds = computed(() =>
  tab.value === 'products' && view.value === 'library'
    ? products.value.map((product) => product.binding.id)
    : entries.value.map((entry) => entry.id),
)
const pageAllSelected = computed(
  () => pageIds.value.length > 0 && pageIds.value.every((id) => selection.value.includes(id)),
)
const pagePartiallySelected = computed(
  () => !pageAllSelected.value && pageIds.value.some((id) => selection.value.includes(id)),
)
const canUnlinkSelection = computed(
  () => view.value === 'library' && tab.value === 'products' && selection.value.length > 0,
)
const unlinkConfirm = ref(false)
const titlePairsOpen = ref(false)
async function finishTitlePairs() {
  titlePairsOpen.value = false
  await run(refresh)
}
watch([storeId, () => runtime.snapshot.workspaceId], () => {
  titlePairsOpen.value = false
})
const modelImageNotes = ref(new Map<string, { revision: number; text: string }>())
const platformImages = computed(() => {
  const owned = new Set(editableBindings.value.map((binding) => binding.id))
  return sortPlatformImageNotes(
    sources.value.flatMap((source) => {
      if (source.removed || !source.bindingId || !owned.has(source.bindingId)) return []
      const image = platformImageNote(source, editableEntries.value)
      if (!image) return []
      const cached = modelImageNotes.value.get(image.sourceId)
      const modelDescription =
        image.modelDescription ||
        (cached?.revision === image.sourceRevision ? cached.text : undefined)
      return [
        {
          ...image,
          ...(modelDescription && { modelDescription }),
          status:
            modelDescription && image.status === '暂未进行AI训练' ? '已理解，待审核' : image.status,
        },
      ]
    }),
  )
})
const platformImageIds = computed(
  () => new Set(platformImages.value.map((image) => image.sourceId)),
)
const revealedSourceId = ref('')
watch([() => detailBinding.value?.id, storeId, () => runtime.snapshot.workspaceId], () => {
  revealedSourceId.value = ''
})
const sourceGroups = computed(() => {
  const owners = new Map(editableBindings.value.map((binding) => [binding.id, binding]))
  const rows = sources.value
    .filter((source) => !source.removed && !platformImageIds.value.has(source.id))
    .map((source) => ({
      source,
      material: source.bindingId && owners.has(source.bindingId) ? productMaterial(source) : null,
    }))
    .sort((a, b) => b.source.updatedAt - a.source.updatedAt)
  const current =
    rows.find(
      ({ source, material }) =>
        material?.productId === detailBinding.value?.productId &&
        source.bindingId &&
        !owners.get(source.bindingId)?.skuId,
    )?.material ?? undefined
  const visible = rows.flatMap((row) => {
    const { source } = row
    const display = displayProductSource(
      source,
      source.bindingId ? owners.get(source.bindingId) : undefined,
      current,
      platformImages.value,
    )
    return display.hidden && source.id !== revealedSourceId.value
      ? []
      : [{ ...row, label: display.label }]
  })
  return [
    {
      id: 'current',
      title: '当前商品资料',
      rows: visible.filter(({ material }) => material),
      expanded: true,
    },
    {
      id: 'other',
      title: '其他来源资料',
      rows: visible.filter(({ material }) => !material),
      expanded: false,
    },
  ]
})
let imageNotesTicket = 0
async function refreshModelImageNotes() {
  const ticket = ++imageNotesTicket
  const binding = detailBinding.value
  if (!binding || detailTab.value !== 'sources' || !supportsProductPackages.value) {
    modelImageNotes.value = new Map()
    return
  }
  const root = editableBindings.value.find((item) => !item.skuId) ?? binding
  const revisions = new Map(
    platformImages.value.map((image) => [image.sourceId, image.sourceRevision]),
  )
  try {
    const results = await client().productPackageImages(root.storeId, root.id)
    if (ticket !== imageNotesTicket) return
    const notes = new Map<string, { revision: number; text: string }>()
    for (const result of results) {
      const text = result.result.facts
        .map(
          ({ kind, text }) =>
            `${kind === 'visible' ? '' : kind === 'marketing' ? '[宣传] ' : kind === 'inference' ? '[推断] ' : '[动态信息] '}${text}`,
        )
        .join('\n')
      if (text)
        for (const source of result.displaySources ?? []) {
          const revision = revisions.get(source.sourceId)
          if (revision !== undefined && !notes.has(source.sourceId))
            notes.set(source.sourceId, { revision, text })
        }
    }
    modelImageNotes.value = notes
  } catch {
    // Raw sources and manual notes are available even when cached model results cannot be read.
  }
}
watch(
  [
    detailTab,
    () => detailBinding.value?.id,
    () => runtime.snapshot.workspaceId,
    () =>
      JSON.stringify(
        platformImages.value.map(({ sourceId, sourceRevision }) => [sourceId, sourceRevision]),
      ),
  ],
  () => {
    modelImageNotes.value = new Map()
    void refreshModelImageNotes()
  },
)
const imageEditorTrainingJson = computed(() => {
  const owned = new Set(editableBindings.value.map((binding) => binding.id))
  const materials = sources.value.flatMap((source) => {
    if (!source.bindingId || !owned.has(source.bindingId)) return []
    const view = productRawView(source)
    return view ? [{ json: view.json, removed: view.removed, updatedAt: view.updatedAt }] : []
  })
  const descriptions: ProductTrainingDescriptions = {}
  for (const image of platformImages.value)
    if (image.imagePath && image.description) descriptions[image.imagePath] = image.description
  return buildProductTrainingInput(materials, descriptions) ?? ''
})
function saveImageTraining(item: PlatformImageNoteSave) {
  return saveImageDescriptions(trainingBinding(), [item])
}
async function trainSourceImage(item: Omit<PlatformImageNoteSave, 'description'>) {
  const binding = trainingBinding()
  const workspace = runtime.snapshot.workspaceId
  const result = await client().pipeline({
    action: 'train-image-description',
    storeId: binding.storeId,
    bindingId: binding.id,
    ...item,
  })
  if (detailBinding.value?.id === binding.id && runtime.snapshot.workspaceId === workspace) {
    await refresh()
    await refreshModelImageNotes()
  }
  return result
}
function trainProductKnowledge() {
  const binding = trainingBinding()
  return client().pipeline({
    action: 'train-product-knowledge',
    storeId: binding.storeId,
    bindingId: binding.id,
  })
}
/** 训练稿按商品绑定读取/保存/审核；不要求先建立人工补充任务。 */
function trainingBinding() {
  const binding = detailBinding.value
  if (!binding || binding.storeId !== storeId.value) throw Error('商品已关闭，请重新打开编辑')
  return binding
}
function readTrainingReview() {
  const binding = trainingBinding()
  return client().pipeline({
    action: 'product-training-read',
    storeId: binding.storeId,
    bindingId: binding.id,
  })
}
function saveTrainingReview(input: { expectedJobRevision: number; text: string }) {
  const binding = trainingBinding()
  return client().pipeline({
    action: 'product-training-save',
    storeId: binding.storeId,
    bindingId: binding.id,
    ...input,
  })
}
function approveTrainingReview() {
  const binding = trainingBinding()
  return client().pipeline({
    action: 'product-training-approve',
    storeId: binding.storeId,
    bindingId: binding.id,
  })
}
function withdrawTrainingReview() {
  const binding = trainingBinding()
  return client().pipeline({
    action: 'product-training-withdraw',
    storeId: binding.storeId,
    bindingId: binding.id,
  })
}
function togglePage(checked: boolean) {
  selection.value = checked
    ? [...new Set([...selection.value, ...pageIds.value])]
    : selection.value.filter((id) => !pageIds.value.includes(id))
  allScope.value = false
}
const entryToDelete = ref<KnowledgeEntry>()
const deletingDraft = computed(
  () => entryToDelete.value?.status === 'draft' && !entryToDelete.value.approved,
)
const deleteTitle = computed(() => (deletingDraft.value ? '删除待审核草稿' : '删除知识点'))
const editedEntry = computed(() =>
  editableEntries.value.find((entry) => entry.id === draft.value?.id),
)
watch(
  [storeId, view, detailBinding, () => runtime.snapshot.workspaceId],
  () => {
    entryToDelete.value = undefined
  },
  { flush: 'sync' },
)
function chooseKnowledgePointToDelete(id: string) {
  const entry = editableEntries.value.find((item) => item.id === id)
  if (entry) entryToDelete.value = entry
}
async function confirmDeleteEntry() {
  const target = entryToDelete.value
  if (!target) return
  await run(async () => {
    await deleteKnowledgeEntry(target)
    selection.value = selection.value.filter((id) => id !== target.id)
    allScope.value = false
    entryToDelete.value = undefined
    if (view.value === 'review' && entries.value.length === 1 && page.value > 0) page.value--
    await refresh()
  })
}
async function confirmUnlink() {
  await run(unlinkSelected)
  if (!error.value) unlinkConfirm.value = false
}
</script>

<template>
  <main class="knowledge-manager" :class="{ 'knowledge-manager--embedded': embedded }">
    <KnowledgeOcrPreview
      v-if="ocrPreview"
      :preview="ocrPreview"
      :load-asset="loadAsset"
      @close="ocrPreview = undefined"
    />
    <KnowledgeImportPreview
      v-if="importPreview"
      :preview="importPreview"
      :pending="busy"
      @close="importPreview = undefined"
      @confirm="run(applyImport)"
    />
    <KnowledgeBatchResult
      v-if="batchResults.length"
      :results="batchResults"
      @close="batchResults = []"
    />
    <header class="knowledge-top">
      <div>
        <h1>{{ view === 'misses' ? '问题处理' : '知识库' }}</h1>
      </div>
      <div class="knowledge-top-actions">
        <KnowledgeStoreSelect
          :stores="stores"
          :value="storeId"
          :disabled="busy"
          @change="changeStore"
        />
      </div>
    </header>
    <nav class="knowledge-tabs">
      <button
        data-testid="products-tab"
        :class="{ active: tab === 'products' && view === 'library' }"
        @click="changeTab('products')"
      >
        商品 <small>{{ summary?.products ?? 0 }}</small></button
      ><button
        data-testid="training-tab"
        :class="{ active: tab === 'training' && view === 'library' }"
        @click="changeTab('training')"
      >
        AI训练场</button
      ><button
        data-testid="general-tab"
        :class="{ active: tab === 'general' && view === 'library' }"
        @click="changeTab('general')"
      >
        通用问答 <small>{{ summary?.generalEntries ?? 0 }}</small></button
      ><span class="spacer" />
      <div class="knowledge-tools" role="group" aria-label="知识库管理">
        <button :aria-current="view === 'review' ? 'page' : undefined" @click="showView('review')">
          待审核
          <small :class="{ outstanding: summary?.pending }">{{ summary?.pending ?? 0 }}</small>
        </button>
        <button :aria-current="view === 'misses' ? 'page' : undefined" @click="showView('misses')">
          问题处理
          <small :class="{ outstanding: summary?.misses }">{{ summary?.misses ?? 0 }}</small>
        </button>
        <button
          :aria-current="view === 'settings' ? 'page' : undefined"
          @click="showView('settings')"
        >
          设置
        </button>
      </div>
    </nav>
    <p v-if="error" class="knowledge-alert error" role="alert">
      {{ error }}
      <button :disabled="busy" @click="retryRead">重试读取</button>
    </p>
    <p v-if="notice" class="knowledge-alert">
      {{ notice }} <button @click="notice = ''">×</button>
    </p>
    <p v-if="summary?.readOnly" class="knowledge-alert error">
      知识迁移失败，当前只读：{{ summary.migration.error }}。原文件已保留，请核对迁移备份。
    </p>
    <nav v-if="view === 'misses'" class="knowledge-problem-sources" aria-label="问题来源">
      <button
        :aria-pressed="problemSource === 'qc'"
        :class="{ active: problemSource === 'qc' }"
        :disabled="busy"
        @click="selectProblemSource('qc')"
      >
        对话质检
      </button>
      <button
        :aria-pressed="problemSource === 'misses'"
        :class="{ active: problemSource === 'misses' }"
        :disabled="busy"
        @click="selectProblemSource('misses')"
      >
        待学问题
      </button>
    </nav>
    <div
      v-if="!showQuality && (view !== 'library' || tab !== 'training')"
      class="knowledge-toolbar"
    >
      <label class="knowledge-search">
        <IconSearch />
        <input
          v-model="search"
          aria-label="搜索商品或问答"
          :placeholder="view === 'misses' ? '搜索待学问题（问题原文）' : '搜索商品名称、编号或问答'"
        />
      </label>
      <button
        v-if="productListVisible"
        :disabled="busy || !storeId || summary?.readOnly"
        @click="titlePairsOpen = true"
      >
        按标题批量关联
      </button>
      <KnowledgeToolbar
        v-if="!policyTab"
        :busy="busy"
        :store-id="storeId"
        :store-name="currentStore?.storeName"
        :context-key="`${runtime.snapshot.workspaceId}:${storeId}:${tab}:${view}`"
        :read-only="summary?.readOnly"
        :capabilities="capabilities"
        @catalog="readCatalog('', '')"
        @write="run(writeOne)"
        @backup="run(backupStore)"
        @restore="run(chooseStoreRestore)"
      />
    </div>
    <p v-if="policyTab" class="knowledge-muted">发货地、物流和售后政策与本店基础设置同步。</p>
    <div v-if="view === 'settings'" class="knowledge-general-heading">
      <button
        data-testid="learn-store-materials"
        :disabled="busy || !storeId || summary?.readOnly || !capabilities?.learn"
        @click="run(learnStore)"
      >
        学习通用资料
      </button>
    </div>
    <div
      v-if="(view === 'library' && tab === 'products') || view === 'review'"
      v-show="!productListVisible || selection.length"
      class="knowledge-selection"
    >
      <label
        ><input
          type="checkbox"
          :disabled="busy || loading"
          :checked="pageAllSelected"
          :indeterminate="pagePartiallySelected"
          @change="togglePage(($event.target as HTMLInputElement).checked)"
        />
        全选本页</label
      ><button :disabled="busy || loading || !total" @click="run(selectAll)">
        全选当前筛选 {{ total }} 项</button
      ><button :disabled="busy || !selection.length" @click="clearSelection">全不选</button
      ><span>已选 {{ selection.length }} 项{{ allScope ? '（跨页）' : '' }}</span
      ><button
        v-if="view === 'library' && tab === 'products' && selection.length"
        class="primary"
        :disabled="
          busy || loading || !selection.length || summary?.readOnly || !capabilities?.learn
        "
        @click="run(learnSelected)"
      >
        学习选中的 {{ selection.length }} 件商品</button
      ><button v-if="canUnlinkSelection" class="danger" @click="unlinkConfirm = true">
        解除关联</button
      ><button :disabled="!selection.length" @click="run(bulkReview)">审核所选草稿</button>
    </div>
    <p v-if="preparingLearning" role="status" class="knowledge-alert">{{ preparingLearning }}</p>
    <section
      v-if="view === 'library' && tab === 'products' && selectedLearningJobs.length"
      aria-label="商品学习进度"
      class="knowledge-inline-status"
    >
      <KnowledgeJobProgress
        v-for="job in selectedLearningJobs"
        :key="job.id"
        :job="job"
        :pending="busy"
        @action="(input) => run(() => jobAction(input))"
      />
    </section>
    <section v-if="collectionReceipt" class="collection-receipt" aria-label="本次采集结果">
      <details v-if="collectionReceipt.pending.length" :key="collectionReceipt.job.id">
        <summary>
          已采集 {{ collectionReceipt.job.progress.completed }} 件商品 ·
          {{ collectionReceipt.pending.length }} 件待确认
        </summary>
        <ul>
          <li v-for="item in collectionReceipt.pending" :key="item.productId">
            <strong>{{ item.title }}</strong> <small>{{ item.productId }}</small>
            <div>{{ item.limitations.map(collectionIssueLabel).join('；') }}</div>
          </li>
        </ul>
      </details>
      <span v-else>已采集 {{ collectionReceipt.job.progress.completed }} 件商品</span>
    </section>
    <section
      v-if="inlineJobs.length"
      class="knowledge-inline-status"
      aria-label="采集与通用资料进度"
    >
      <KnowledgeJobProgress
        v-for="job in inlineJobs"
        :key="job.id"
        :job="job"
        :pending="busy"
        @action="(input) => run(() => jobAction(input))"
      />
    </section>
    <section class="knowledge-content" :aria-busy="loading">
      <QcReplyPanel v-if="showQuality && storeId" :store-id="storeId" />
      <template v-else-if="view === 'library' && tab === 'training'">
        <ShopTrainingPanel
          :store-id="storeId"
          :store-name="currentStore?.storeName || storeId"
          :products="trainingProducts"
          :load-asset="loadAsset"
          :product-id="trainingProductId"
          :session="trainingSession"
          :product-loading="trainingLoading"
          :product-error="trainingError"
          @update:product-id="trainingProductId = $event"
          @retry-products="loadTrainingProducts"
        />
      </template>
      <p v-else-if="loading" class="knowledge-empty">正在读取当前店铺…</p>
      <template v-else-if="view === 'library' && tab === 'products'">
        <KnowledgeProductCards
          :products="products"
          :jobs="jobs"
          :pending="busy"
          @job-action="(input) => run(() => jobAction(input))"
          :selection="selection"
          :page="page"
          :can-learn="Boolean(capabilities?.learn)"
          :load-asset="loadAsset"
          @select="select"
          @edit="openProductProfile"
          @knowledge="(row) => run(() => openProduct(row, 'qa'))"
          @bindings="titlePairsOpen = true"
          @training="(row) => run(() => openTraining(row.binding))"
          @learn="(row) => run(() => learnProduct(row.binding))"
          @ocr="(row) => run(() => recognizeProduct(row.binding))"
          @remove="
            (row) => {
              detailBinding = row.binding
              removing = true
            }
          "
          @sources="(row) => run(() => openProduct(row, 'sources'))"
          @backup="(id, bindingId) => run(() => backup(id, bindingId))"
          :approving="approvingId"
          @approve="(row) => run(() => approveProduct(row))"
        />
        <section
          v-if="!products.length && summary?.products === 0 && currentStore"
          class="knowledge-first-import"
          data-testid="knowledge-first-import"
          aria-label="开始建立商品知识库"
        >
          <span class="knowledge-first-import-icon" aria-hidden="true">▣</span>
          <h2>还没有商品</h2>
          <p>
            {{
              currentStore.platform === 'xianyu' && !capabilities?.collect
                ? '可查看本店在售商品目录，也可以手动录入商品资料。'
                : '从店铺后台读取商品目录，选择商品后采集资料；也可以自己写一件。'
            }}
          </p>
          <div class="knowledge-first-import-actions">
            <button
              data-testid="read-store-products"
              class="primary"
              :disabled="busy || summary.readOnly"
              @click="readCatalog('', '')"
            >
              从店铺后台读取
            </button>
            <button :disabled="busy || summary.readOnly" @click="run(writeOne)">自己写一件</button>
          </div>
          <p v-if="!capabilities?.catalog" class="knowledge-muted">
            {{
              capabilities?.reason ||
              '请先完成当前店铺的平台登录，再点击读取；暂不支持的平台可手动录入或导入文件。'
            }}
          </p>
          <p class="knowledge-muted">
            读取目录不会自动学习或发布知识。清除本店知识库后，将从这里重新开始。
          </p>
        </section>
        <p v-else-if="!products.length" class="knowledge-empty">
          {{
            currentStore
              ? '没有匹配的商品，请调整搜索条件或返回第一页。'
              : '请先选择店铺，再建立商品知识库。'
          }}
        </p>
      </template>
      <template v-else-if="policyTab">
        <template v-for="entry in entries" :key="entry.id">
          <article v-if="entry.approved" class="knowledge-card" data-testid="setup-answer">
            <div class="knowledge-card-body">
              <b class="knowledge-question-group-title">{{ questionGroupTitle(entry.approved) }}</b>
              <span class="badge">基础设置</span>
              <small v-if="entry.approved.matchEnabled === false">已停用匹配</small>
              <p>{{ entry.approved.answer }}</p>
            </div>
            <div v-if="currentStore" class="knowledge-card-actions">
              <button
                type="button"
                data-testid="setup-answer-edit"
                :aria-label="'编辑「' + entry.approved.question + '」'"
                :disabled="busy || summary?.readOnly"
                @click="editPolicy(entry)"
              >
                编辑
              </button>
            </div>
          </article>
        </template>
        <p v-if="!entries.length" class="knowledge-empty">
          {{ search ? '没有匹配的问答。' : '当前店铺的基础设置暂无可显示的问答。' }}
        </p>
      </template>
      <template v-else-if="view === 'review'"
        ><article v-for="entry in entries" :key="entry.id" class="knowledge-card">
          <input
            type="checkbox"
            :checked="selection.includes(entry.id)"
            @change="select(entry.id, ($event.target as HTMLInputElement).checked)"
          />
          <div class="knowledge-card-body">
            <ReviewProductSummary :products="entry.reviewProducts" :load="loadAsset" />
            <b>{{ entry.draft.question }}</b
            ><span v-if="entry.draft.origin === 'setup'" class="badge">基础设置</span
            ><span
              v-if="
                entry.draft.category &&
                !(entry.draft.category === '基础设置' && entry.draft.origin === 'setup')
              "
              class="badge"
              >{{ entry.draft.category }}</span
            >
            <span v-if="entry.draft.matchEnabled === false" class="badge">未参与匹配</span>
            <span class="badge"
              >{{
                entry.draft.origin === 'setup' && entry.status === 'approved'
                  ? '已生效'
                  : entryStatusLabel(entry.status)
              }}
              · {{ scopeLabel(entry.draft.scope.kind) }}</span
            >
            <p
              v-if="entry.draft.scope.kind === 'store' && entry.draft.keywords.length"
              class="knowledge-muted"
            >
              {{ entry.draft.keywords.join(' · ') }}
            </p>
            <p>{{ entry.draft.answer }}</p>
            <KnowledgeThumbnail
              v-for="id in entry.draft.answerImageIds"
              :key="id"
              :asset-id="id"
              :load="loadAsset"
            />
            <p v-if="entry.draft.scope.kind === 'template'" class="knowledge-muted">
              {{
                entry.draft.scope.storeIds.includes(storeId)
                  ? '已应用于当前店铺'
                  : '公共模板尚未应用于当前店铺；编辑模板可选择应用店铺'
              }}
            </p>
            <small class="knowledge-muted"
              >{{ entry.draft.sourceRefs.length }} 条来源 ·
              {{
                entry.draft.expiresAt
                  ? new Date(entry.draft.expiresAt).toLocaleString() + ' 到期'
                  : '静态事实'
              }}</small
            >
          </div>
          <div class="knowledge-card-actions">
            <button
              @click="
                run(async () => {
                  await saveDraft()
                  editEntry(entry)
                })
              "
            >
              编辑</button
            ><button
              v-if="entry.draft.scope.kind === 'template'"
              @click="run(() => createOverride(entry))"
            >
              为本店创建覆盖</button
            ><button
              v-if="entry.status !== 'approved'"
              class="primary"
              @click="run(() => prepareReview([entry]))"
            >
              审核</button
            ><button
              v-if="entry.draft.origin !== 'setup'"
              class="danger"
              :disabled="busy || summary?.readOnly"
              @click="entryToDelete = entry"
            >
              {{ entry.status === 'draft' && !entry.approved ? '删除草稿' : '删除知识点' }}
            </button>
          </div>
        </article>
        <p v-if="!entries.length" class="knowledge-empty">
          当前范围没有问答。可手写问题和标准答案，保存草稿后单独审核发布。
        </p></template
      >
      <template v-else-if="view === 'misses' && !showQuality">
        <section class="knowledge-miss-heading" aria-label="待学问题状态">
          <nav class="knowledge-miss-filters">
            <button
              v-for="option in missFilters"
              :key="option.value"
              :data-testid="`miss-filter-${option.value}`"
              :class="{ active: missStatus === option.value }"
              :disabled="busy"
              @click="run(() => changeMissStatus(option.value))"
            >
              {{ option.label }}
            </button>
          </nav>
          <p class="knowledge-muted">
            补充答案先保存为草稿。审核发布后，符合发布范围的待学问题会标记为已解决。
          </p>
        </section>
        <article v-for="miss in misses" :key="miss.id" class="knowledge-card">
          <div class="knowledge-card-body">
            <b>{{ miss.question }}</b>
            <p>
              出现 {{ miss.count }} 次 · 商品 {{ miss.productId || '未识别' }} · SKU
              {{ miss.skuId || '未识别' }} · {{ miss.conversationIds.length }} 个真实会话 ·
              {{ missStatusLabel(miss.status) }}
            </p>
            <p>
              缺口原因：{{
                miss.reason === 'unknown-product'
                  ? '商品身份未知'
                  : miss.reason === 'expired-field'
                    ? '依据已过期'
                    : miss.reason === 'live-stock-unavailable'
                      ? '实时库存暂不可读取'
                      : '没有匹配的有效审核知识'
              }}
              · 来源：正式接待
            </p>
            <details v-if="miss.context?.length">
              <summary>最近上下文（有界留存）</summary>
              <p v-for="(message, index) in miss.context" :key="index">
                {{ message.from === 'buyer' ? '买家' : '客服' }}：{{ message.content }}
              </p>
            </details>
          </div>
          <div class="knowledge-card-actions">
            <button
              :disabled="busy || Boolean(missUpdating)"
              @click="run(() => writeMissAnswer(miss))"
            >
              补充答案
            </button>
            <template v-if="miss.status === 'open'">
              <button
                data-testid="miss-resolve"
                :disabled="busy || Boolean(missUpdating)"
                @click="run(() => updateMissDisposition(miss, 'resolved'))"
              >
                {{ missUpdating === miss.id ? '处理中…' : '标记解决' }}
              </button>
              <button
                data-testid="miss-ignore"
                :disabled="busy || Boolean(missUpdating)"
                @click="run(() => updateMissDisposition(miss, 'ignored'))"
              >
                {{ missUpdating === miss.id ? '处理中…' : '忽略' }}
              </button>
            </template>
            <button
              v-else
              data-testid="miss-reopen"
              :disabled="busy || Boolean(missUpdating)"
              @click="run(() => updateMissDisposition(miss, 'open'))"
            >
              {{ missUpdating === miss.id ? '处理中…' : '重新打开' }}
            </button>
          </div>
        </article>
        <p v-if="!misses.length" class="knowledge-empty">
          {{
            missStatus === 'open'
              ? '当前没有待处理问题。仅正式接待未覆盖的问题进入此处，试问不计入。'
              : missStatus === 'resolved'
                ? '当前没有已解决的问题。'
                : '当前没有已忽略的问题。'
          }}
        </p>
      </template>
      <form v-else-if="settings" class="knowledge-settings" @submit.prevent="run(saveSettings)">
        <label
          >动态资料有效期（分钟）<input
            v-model.number="settings.dynamicTtlMinutes"
            type="number"
            min="1"
            max="10080"
        /></label>
        <template v-if="capabilities?.dailyCheck">
          <label>
            每日资料检查时间（北京时间）
            <input v-model="settings.dailyCheckTime" type="time" />
          </label>
          <label>
            <input v-model="settings.dailyCheckEnabled" type="checkbox" />
            应用运行时每日检查
          </label>
        </template>
        <button class="primary">保存设置</button>
        <details class="knowledge-advanced-settings">
          <summary>高级备份与恢复</summary>
          <button type="button" :disabled="busy" @click="run(() => backup())">全库备份</button>
          <button type="button" :disabled="busy" @click="run(chooseRestore)">恢复旧全库备份</button>
        </details>
        <section class="knowledge-clear-settings">
          <h3>清除知识库</h3>
          <p>执行前自动完整备份，保留店铺登录与模型配置；清除后可通过“恢复备份”恢复。</p>
          <label
            >清除范围
            <select v-model="clearScope" :disabled="busy">
              <option value="store">
                当前店铺{{ currentStore ? `：${currentStore.storeName}` : '（请先选择店铺）' }}
              </option>
              <option value="account">当前账号的全部店铺知识库</option>
            </select>
          </label>
          <button
            type="button"
            class="danger"
            :disabled="busy || (clearScope === 'store' && !currentStore)"
            @click="run(previewClear)"
          >
            预览清除范围
          </button>
        </section>
      </form>
    </section>
    <footer
      v-if="
        !showQuality &&
        ((view === 'library' && tab !== 'training') || view === 'review' || view === 'misses')
      "
      class="knowledge-pagination"
    >
      <span
        >{{ view === 'misses' ? `${missStatusLabel(missStatus)} · ` : '' }}共 {{ total }} 项 ·
        每页20项</span
      ><button :disabled="page === 0" @click="page--">上一页</button
      ><span>{{ page + 1 }} / {{ Math.max(1, Math.ceil(total / 20)) }}</span
      ><button :disabled="(page + 1) * 20 >= total" @click="page++">下一页</button
      ><button @click="refresh">刷新</button>
    </footer>

    <section
      v-if="detail || draft"
      class="knowledge-workspace"
      :class="{
        'compact-review-editor': reviewEditor,
        'product-editor-workspace': detailBinding,
        'source-workspace': detailTab === 'sources' && detail,
      }"
      aria-label="知识编辑与审核"
      :role="detailBinding ? 'dialog' : undefined"
      :aria-modal="detailBinding ? true : undefined"
      @keydown.esc.stop.prevent="run(finishEditor)"
    >
      <header>
        <div class="knowledge-workspace-heading">
          <KnowledgeProductImage
            v-if="detailBinding"
            class="knowledge-workspace-thumbnail"
            :asset-id="editorThumbnail"
            :load-asset="loadAsset"
            :alt="detailBinding.title || detail?.canonical?.title || '商品缩略图'"
          />
          <div class="knowledge-workspace-heading-text">
            <h2>
              {{
                detailBinding?.title ||
                detail?.canonical?.title ||
                (reviewEditor ? '编辑待审核问答' : '通用问答编辑')
              }}
            </h2>
            <p class="knowledge-workspace-meta knowledge-muted">
              <span v-if="detailBinding">商品 ID {{ detailBinding.productId }}</span>
              <span v-else-if="currentStore?.storeName">{{ currentStore.storeName }}</span>
              <span>{{ autosave }}</span>
            </p>
          </div>
        </div>
        <button
          class="primary knowledge-workspace-save"
          :disabled="productProfileSaving"
          @click="run(finishEditor)"
        >
          保存并关闭
        </button>
      </header>
      <div v-if="reviewEditor && editedProducts?.length" class="review-editor-products">
        <ReviewProductSummary :products="editedProducts" :load="loadAsset" />
      </div>
      <nav aria-label="商品编辑页签">
        <button
          v-if="detail"
          :class="{ primary: detailTab === 'profile' }"
          @click="run(() => switchDetailTab('profile'))"
        >
          商品资料
        </button>
        <button :class="{ primary: detailTab === 'qa' }" @click="run(() => switchDetailTab('qa'))">
          知识问答
        </button>
        <button
          v-if="detail"
          :class="{ primary: detailTab === 'sources' }"
          @click="run(() => switchDetailTab('sources'))"
        >
          原始资料</button
        ><button v-if="!detail" @click="run(() => switchDetailTab('trial'))">试问</button>
        <button
          v-if="detailBinding && runtime.snapshot.capabilities.modelMode === 'managed'"
          :class="{ primary: detailTab === 'context' }"
          @click="run(() => switchDetailTab('context'))"
        >
          发送上下文
        </button>
      </nav>
      <div
        v-if="detailTab === 'profile' && productProfileLoading"
        class="knowledge-product-profile-loading"
        role="status"
      >
        正在读取商品资料…
      </div>
      <div
        v-else-if="detailTab === 'profile' && !productProfile"
        class="knowledge-product-profile-loading"
      >
        <button @click="run(loadEditorProfile)">重新读取商品资料</button>
      </div>
      <KnowledgeProductProfileDialog
        v-if="productProfile && productProfileForm"
        v-show="detailTab === 'profile'"
        :profile="productProfile"
        :saving="productProfileSaving"
        :deleting="busy || Boolean(summary?.readOnly)"
        :error="productProfileError"
        :load-asset="loadAsset"
        @change="updateProductProfileForm"
        @cancel="closeProductProfile"
        @save="saveProductProfile"
        @open-panel="openProductPanel"
        @delete-point="chooseKnowledgePointToDelete"
      />
      <KnowledgeProductPackage
        v-if="detailTab === 'package' && detailBinding && packageActions && supportsProductPackages"
        :key="`${runtime.snapshot.workspaceId}:${detailBinding.id}`"
        ref="packagePanel"
        :binding="detailBinding"
        :jobs="jobs"
        :default-mode="settings?.learningDefaults?.mode"
        unlimited-calls
        auto-retry
        :read-only="summary?.readOnly"
        v-bind="packageActions"
        :job-action="jobAction"
        :load-asset="loadAsset"
        @changed="refresh"
        @source="
          (id) =>
            run(async () => {
              await switchDetailTab('sources')
              revealedSourceId = sources.some((source) => source.id === id && !source.removed)
                ? id
                : ''
            })
        "
      />
      <div v-else-if="detailTab === 'qa'" class="knowledge-review-grid">
        <div class="knowledge-entry-list">
          <p class="knowledge-muted">
            已审核 {{ editableEntries.filter((e) => e.approved).length }} 条；自动保存不发布。
          </p>
          <button v-if="detail" @click="run(writeOne)">＋ 手写问答</button
          ><button
            v-for="entry in editableEntries"
            :key="entry.id"
            class="knowledge-entry"
            @click="
              run(async () => {
                await saveDraft()
                editEntry(entry)
              })
            "
          >
            <b>{{ entry.draft.question }}</b
            ><span
              >{{ entryStatusLabel(entry.status) }} · {{ scopeLabel(entry.draft.scope.kind) }} ·
              {{ fieldLabel(entry.draft.field) }}</span
            >
          </button>
          <details v-if="sources.some((source) => !source.removed)">
            <summary>对照原始资料（{{ sources.length }}）</summary>
            <pre v-for="source in sources.filter((item) => !item.removed)" :key="source.id"
              >{{ source.label }} · {{ sourceOriginLabel(source) }}
{{ source.text }}</pre
            >
          </details>
          <button
            v-if="editedEntry && editedEntry.draft.origin !== 'setup'"
            class="danger"
            :disabled="busy || summary?.readOnly"
            @click="entryToDelete = editedEntry"
          >
            删除知识点
          </button>
        </div>
        <KnowledgeDraftEditor
          v-if="draft"
          :draft="draft"
          :product-editor="Boolean(detailBinding)"
          :require-review="Boolean(draftMiss) || view === 'review'"
          :bindings="draftMissBinding ? [draftMissBinding] : editableBindings"
          :stores="stores"
          :has-canonical="Boolean(detail?.canonical)"
          :scope-value="scopeValue"
          :load-asset="loadAsset"
          @patch="
            (patch) => {
              if (draft) {
                draft = { ...draft, ...patch }
                changed()
              }
            }
          "
          @scope="setScope"
          @template="templateShop"
          @save="run(saveEditorAnswer)"
          @review="run(() => prepareReview())"
          @discard="discardDraft"
        />
        <p v-else class="knowledge-empty">选择条目进行编辑与来源对照，或手写新的问答。</p>
      </div>
      <div
        v-else-if="detailTab === 'sources'"
        :key="
          JSON.stringify([
            runtime.snapshot.workspaceId,
            storeId,
            detailBinding?.id,
            trainingSession,
          ])
        "
        class="knowledge-sources"
      >
        <div class="source-actions">
          <button :disabled="busy || !capabilities?.import" @click="run(chooseSources)">
            导入本商品资料
          </button>
          <button
            v-if="detailBinding"
            :disabled="busy || !capabilities?.learn"
            @click="run(learnDetailProduct)"
          >
            {{ supportsProductPackages ? '商品综合学习…' : '学习本商品资料' }}
          </button>
        </div>
        <template v-for="group in sourceGroups" :key="group.id">
          <KnowledgeImageEditorDialog
            v-if="group.id === 'other' && detailBinding"
            ref="platformLearningPanels"
            :images="platformImages"
            :highlighted-source-id="revealedSourceId"
            :load-asset="loadAsset"
            :read-only="summary?.readOnly"
            :save-description="saveImageTraining"
            :train-image="trainSourceImage"
            :training-json="imageEditorTrainingJson"
            :train-product="trainProductKnowledge"
            :training-review="readTrainingReview"
            :training-save="saveTrainingReview"
            :training-approve="approveTrainingReview"
            :training-withdraw="withdrawTrainingReview"
            @changed="refresh"
          />
          <details
            v-if="group.rows.length"
            class="knowledge-source-group"
            :data-source-group="group.id"
            :open="
              group.expanded || group.rows.some(({ source }) => source.id === revealedSourceId)
            "
          >
            <summary>
              <strong>{{ group.title }}</strong
              ><small>{{ group.rows.length }} 项</small>
            </summary>
            <article
              v-for="({ source, material, label }, index) in group.rows"
              :key="source.id"
              class="source-record"
            >
              <details
                :open="source.id === revealedSourceId || (group.id === 'current' && index === 0)"
              >
                <summary>
                  <b>{{ group.id === 'current' ? '平台采集记录' : label }}</b>
                </summary>
                <div class="source-record-meta">
                  <span>{{ sourceLabel(source.kind) }}</span>
                  <time :datetime="new Date(source.updatedAt).toISOString()">
                    {{ new Date(source.updatedAt).toLocaleString() }}
                  </time>
                  <span>{{ sourceFileLabel(source.locator) }}</span>
                  <span>{{ sourceOriginLabel(source) }}</span>
                </div>
                <KnowledgeProductRawMetadata v-if="material" :detail="material" />
                <details class="source-record-raw">
                  <summary>{{ material ? '查看原始 JSON' : '查看原文' }}</summary>
                  <pre>{{
                    source.text === '原始文件已登记；尚未解析。'
                      ? '原始文件已保存；解析内容和处理结果请查看对应商品资料。'
                      : source.text
                  }}</pre>
                </details>
                <KnowledgeThumbnail
                  v-for="assetId in source.locator.assetId
                    ? source.locator.imageAssetId
                      ? [source.locator.imageAssetId]
                      : []
                    : source.assetIds"
                  :key="assetId"
                  :asset-id="assetId"
                  :load="loadAsset"
                /><KnowledgeSourceImage
                  v-if="source.locator.imageAssetId"
                  :asset-id="source.locator.imageAssetId"
                  :label="source.label"
                  :locator="source.locator"
                  :load="loadAsset"
                />
              </details>
            </article>
          </details>
        </template>
        <p
          v-if="!detailBinding && sourceGroups.every((group) => !group.rows.length)"
          class="knowledge-empty"
        >
          暂无原始资料。
        </p>
      </div>
      <KnowledgeProductReplyRequests
        v-else-if="detailTab === 'context' && detailBinding"
        :key="`${runtime.snapshot.workspaceId}:${detailBinding.id}`"
        :load="() => client().productReplyRequests(detailBinding!.id)"
      />
      <div v-else-if="detailTab === 'trial'" class="knowledge-trial">
        <p class="knowledge-muted">
          使用当前模型及同一审核知识检索器；试问不发送买家消息、不加入待学问题。
        </p>
        <ProductSelect
          v-model="trialSku"
          label="商品 SKU"
          empty-label="未指定SKU"
          :options="skuProductOptions"
          :load-asset="loadAsset"
        /><input v-model="question" placeholder="输入买家问题" @keyup.enter="run(doTrial)" /><button
          class="primary"
          @click="run(doTrial)"
        >
          试问当前模型
        </button>
        <article v-if="trial">
          <p>{{ trial.answer }}</p>
          <p class="knowledge-muted">
            商品状态：{{ productStatusLabel(trial.resolution.productStatus) }} · 完整依据
            {{ trial.resolution.citations.length }} 条 · 预算省略 {{ trial.resolution.omitted }} 条
            · 已过期字段 {{ trial.resolution.expiredFields.join('、') || '无' }}
          </p>
          <details v-for="citation in trial.resolution.citations" :key="citation.entryId">
            <summary>{{ citation.question }}</summary>
            <p>{{ citation.answer }}</p>
            <small>{{ JSON.stringify(citation.sourceRefs) }}</small>
          </details>
        </article>
      </div>
    </section>
    <KnowledgeTitlePairs
      v-if="titlePairsOpen"
      :key="storeId"
      :store-id="storeId"
      :stores="stores"
      :client="client"
      :load-asset="loadAsset"
      @close="titlePairsOpen = false"
      @linked="finishTitlePairs"
    />
    <KnowledgeReviewDialog
      v-if="reviewEntries.length"
      :entries="reviewEntries"
      :affected="affected"
      :excluded="excluded"
      :pending="busy"
      @exclude="
        (id, value) => {
          excluded = value ? [...excluded, id] : excluded.filter((v) => v !== id)
        }
      "
      @confirm="run(confirmPublish)"
      @close="reviewEntries = []"
    />
    <div v-if="addingProduct" class="knowledge-modal-backdrop">
      <form class="knowledge-modal" @submit.prevent="run(createProduct)">
        <h2>手写一件商品</h2>
        <label>本店商品名称<input v-model="newTitle" required /></label
        ><label>本店平台商品编号<input v-model="newProductId" required /></label
        ><label
          >共享商品<ProductSelect
            v-model="canonicalId"
            label="共享商品"
            empty-label="新建独立共享商品（不自动归并）"
            :options="canonicalProductOptions"
            :load-asset="loadAsset"
        /></label>
        <p>选择已有共享商品即明确关联同款，已审核静态知识会应用于此店；价格库存不会跨店共享。</p>
        <footer>
          <button type="button" @click="addingProduct = false">取消</button
          ><button class="primary">确认创建本店关联</button>
        </footer>
      </form>
    </div>
    <div v-if="approveConfirm" class="knowledge-modal-backdrop">
      <section class="knowledge-modal" data-testid="knowledge-approve-confirm">
        <h2>通过审核</h2>
        <p>
          “{{ approveConfirm.row.binding.title || approveConfirm.row.canonical.title }}”有
          {{ approveConfirm.count }}
          条草稿（问答、资料、图片说明）。确认后全部发布为已审核，AI
          客服即可检索；来源已变化或已过期的条目会失败并保留草稿。
        </p>
        <footer>
          <button @click="approveConfirm = undefined">取消</button
          ><button
            class="primary"
            :disabled="busy"
            @click="run(() => approveProduct(approveConfirm!.row, true))"
          >
            确认通过 {{ approveConfirm.count }} 条
          </button>
        </footer>
      </section>
    </div>
    <div v-if="unlinkConfirm" class="knowledge-modal-backdrop">
      <section class="knowledge-modal">
        <h2>解除所选商品的本店关联</h2>
        <p>
          {{ currentStore?.storeName }} · 已选
          {{ selection.length }}
          个商品：将同时解除每个商品的全部SKU关联，使其待发送引用失效；其他店铺共享内容保留。
        </p>
        <footer>
          <button @click="unlinkConfirm = false">取消</button
          ><button class="danger" @click="confirmUnlink">确认解除所选关联</button>
        </footer>
      </section>
    </div>
    <div v-if="removing && detailBinding" class="knowledge-modal-backdrop">
      <section class="knowledge-modal">
        <h2>解除当前店铺关联</h2>
        <p>
          {{ currentStore?.storeName }} ·
          {{
            detailBinding.productId
          }}：同时解除此商品所有SKU关联，使其待发送引用失效；其他店铺共享内容保留。
        </p>
        <footer>
          <button @click="removing = false">取消</button
          ><button
            class="danger"
            @click="
              run(async () => {
                if (detailBinding) await removeBinding(detailBinding)
                removing = false
              })
            "
          >
            确认解除本店关联
          </button>
          <button class="danger" @click="run(previewDeleteFamily)">另行预览从全库移除此同款</button>
        </footer>
      </section>
    </div>
    <div v-if="entryToDelete" class="knowledge-modal-backdrop">
      <section class="knowledge-modal" role="dialog" aria-modal="true" :aria-label="deleteTitle">
        <h2>{{ deleteTitle }}</h2>
        <p>{{ entryToDelete.draft.question }}</p>
        <p
          v-if="
            [entryToDelete.draft.scope.kind, entryToDelete.approved?.scope.kind].some(
              (kind) => kind === 'canonical' || kind === 'template',
            )
          "
        >
          这是共享知识点，删除将影响所有关联店铺、商品或规格。
        </p>
        <p v-else-if="entryToDelete.approved">删除后将停止使用这条问答。</p>
        <p v-else>删除后，这条问答将从待审核列表移除。</p>
        <p v-if="error" role="alert">{{ error }}</p>
        <footer>
          <button :disabled="busy" @click="entryToDelete = undefined">取消</button>
          <button class="danger" :disabled="busy" @click="confirmDeleteEntry">确认删除</button>
        </footer>
      </section>
    </div>
    <div v-if="deleteReview?.canonical" class="knowledge-modal-backdrop">
      <section class="knowledge-modal">
        <h2>从全库移除「{{ deleteReview.canonical.title }}」</h2>
        <p>
          将解除下列全部店铺/商品/SKU、撤回知识并取消相关任务。其他商品保留；来源和审核历史保留用于核对，恢复请使用备份。
        </p>
        <ul>
          <li v-for="binding in deleteReview.bindings" :key="binding.id">
            {{ stores.find((s) => s.id === binding.storeId)?.storeName || binding.storeId }} ·
            {{ binding.productId }} · {{ binding.skuId || '根商品' }}
          </li>
        </ul>
        <footer>
          <button @click="deleteReview = undefined">取消</button
          ><button class="danger" @click="run(confirmDeleteFamily)">
            明确移除上述全部关联与知识
          </button>
        </footer>
      </section>
    </div>
    <KnowledgeCatalogDialog
      v-if="catalogOpen && catalog"
      :catalog="catalog"
      :store-name="currentStore?.storeName || ''"
      :search="catalogSearch"
      :view-only="
        capabilities?.collect !== true &&
        (capabilities?.catalog === true || currentStore?.platform === 'xianyu')
      "
      :busy="busy"
      :load-thumbnail="loadCatalogThumbnail"
      v-model:selected="catalogIds"
      v-model:all="catalogAll"
      @close="catalogOpen = false"
      :error="error"
      @retry="retryRead"
      @search="(value) => readCatalog('', value)"
      @collect="run(collectCatalog)"
    />
    <div v-if="estimate" class="knowledge-modal-backdrop">
      <section class="knowledge-modal">
        <h2>确认开始学习</h2>
        <p>
          {{ estimate.sources }} 份资料 · {{ estimate.images }} 张图片 ·
          {{ estimate.characters }} 字 · 预计 {{ estimate.estimatedTokens }} token
        </p>
        <p>{{ estimate.message }}将使用当前模型，结果仅为待审核草稿。</p>
        <footer>
          <button :disabled="busy" @click="estimate = undefined">取消</button
          ><button class="primary" :disabled="busy" @click="run(startLearn)">
            {{ busy ? '正在创建学习任务…' : '明确开始模型学习' }}
          </button>
          <p v-if="error" role="alert" class="knowledge-alert error">{{ error }}</p>
        </footer>
      </section>
    </div>
    <div v-if="restorePreview" class="knowledge-modal-backdrop">
      <section class="knowledge-modal">
        <h2>确认恢复范围</h2>
        <p>{{ restorePreview.scope }}</p>
        <p v-if="restorePreview.targetStoreId">
          目标店铺：{{
            stores.find((s) => s.id === restorePreview?.targetStoreId)?.storeName ||
            restorePreview.targetStoreId
          }}
        </p>
        <p v-if="restorePreview.stores.length">
          全部受影响店铺：{{ restorePreview.stores.join('、') }}
        </p>
        <p>{{ restorePreview.message }}</p>
        <details>
          <summary>店铺 / 商品 / SKU范围（{{ restorePreview.bindings.length }}）</summary>
          <p v-for="binding in restorePreview.bindings" :key="binding">{{ binding }}</p>
        </details>
        <details v-if="restorePreview.originalFiles.length">
          <summary>原件依赖（{{ restorePreview.originalFiles.length }}份）</summary>
          <p v-for="(name, index) in restorePreview.originalFiles" :key="index">{{ name }}</p>
        </details>
        <footer>
          <button @click="restorePreview = undefined">取消</button
          ><button class="danger" @click="run(restoreBackup)">停止服务并恢复上述范围</button>
        </footer>
      </section>
    </div>
    <div v-if="clearPreview" class="knowledge-modal-backdrop">
      <section class="knowledge-modal" role="dialog" aria-modal="true" aria-label="确认清除知识库">
        <h2>确认清除知识库</h2>
        <p>
          <strong>{{ clearPreview.label }}</strong>
        </p>
        <p>
          范围内现有商品/SKU关联 {{ clearPreview.products }} 项、知识
          {{ clearPreview.entries }} 条（含将保留的共享知识）；清除任务
          {{ clearPreview.jobs }} 项、待学问题 {{ clearPreview.misses }} 项。
        </p>
        <p>{{ clearPreview.message }}</p>
        <p>清除后会刷新知识服务；如确需重启，将自动重启软件，保留账号和登录资料。</p>
        <label
          >请输入“{{ clearPreview.confirmation }}”确认
          <input
            v-model="clearConfirmation"
            autocomplete="off"
            :disabled="busy"
            aria-label="清除确认文字"
          />
        </label>
        <footer>
          <button
            :disabled="busy"
            @click="
              () => {
                clearPreview = undefined
                clearConfirmation = ''
              }
            "
          >
            取消
          </button>
          <button
            class="danger"
            :disabled="busy || clearConfirmation !== clearPreview.confirmation"
            @click="run(clearKnowledge)"
          >
            备份并清除
          </button>
        </footer>
      </section>
    </div>
  </main>
</template>

<style src="../manager.css"></style>
