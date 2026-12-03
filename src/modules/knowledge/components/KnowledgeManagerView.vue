<script setup lang="ts">
import { setupTopicFor } from '@/shared/knowledge/setup-questions'
import { useShopSetupStore } from '@/modules/shops'
import KnowledgeStoreSelect from './KnowledgeStoreSelect.vue'
import type { KnowledgeEntry } from '@/shared/contracts/knowledge'
import { computed, ref, watch } from 'vue'
import IconSearch from '@/UI/icons/IconSearch.vue'
import { knowledgeCollectionResultsSchema } from '@/shared/contracts/knowledge-pipeline'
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
import ProductChoice from '@/shared/ui/ProductChoice.vue'
import KnowledgeProductImage from '@/shared/ui/ProductImage.vue'
import KnowledgeTitlePairs from './KnowledgeTitlePairs.vue'
import KnowledgeProductCards from './KnowledgeProductCards.vue'
import KnowledgeProductProfileDialog from './KnowledgeProductProfileDialog.vue'
import ShopTrainingPanel from './ShopTrainingPanel.vue'
import KnowledgeOcrPreview from './KnowledgeOcrPreview.vue'
import KnowledgeImageEditorDialog from './KnowledgeImageEditorDialog.vue'
import KnowledgeProductRawPanel from './KnowledgeProductRawPanel.vue'
import { productRawView, type ProductRawItem } from '@/shared/knowledge/product-raw-material'
import {
  buildProductTrainingInput,
  type ProductTrainingDescriptions,
} from '@/shared/knowledge/product-training-input'
import { sourceFileLabel } from '@/shared/knowledge/source-locator-label'
import { knowledgeSourceGroup } from '@/shared/knowledge/source-group'
import KnowledgeDraftEditor from './KnowledgeDraftEditor.vue'
import { createProductPackageActions } from '../product-package-actions'
import KnowledgeProductPackage from './KnowledgeProductPackage.vue'
import KnowledgeReviewDialog from './KnowledgeReviewDialog.vue'
import type {
  KnowledgeProductCard,
  KnowledgeSource,
  KnowledgeVersion,
} from '@/shared/contracts/knowledge'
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
const props = withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })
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
  autosave,
  reviewEntries,
  excluded,
  affected,
  question,
  trial,
  trialSku,
  sources,
  removing,
  sourceVersions,
  addingProduct,
  newTitle,
  newProductId,
  canonicalId,
  canonicals,
  mappingReview,
  confirmShared,
  metadataTitle,
  metadataCode,
  saveProductMetadata,
  loadCanonicals,
  mappingCanonical,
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
  closeEditor,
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
  bindShared,
  doTrial,
  backup,
  backupStore,
  recommendations,
  entryHistory,
  loadEntryHistory,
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
  trainImageDescription,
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
} = useKnowledgeManager()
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
function issueLabel(reason: string) {
  return reason
    .replace(/^0个SKU动态字段未完整核对；缺失值不补零；/, '')
    .replace('attributes：页面属性与本轮原生属性响应冲突', '商品页面与平台返回的属性不一致')
}
if (props.embedded) onBeforeRouteLeave(prepareLeave)
const packagePanel = ref<{ saveBeforeClose(): Promise<void> }>()
watch(packagePanel, (panel) =>
  setPackageSaveGuard(panel ? () => panel.saveBeforeClose() : undefined),
)
/** 页签切换先保存人工包草稿，保存失败保留原页与编辑内容。 */
async function switchDetailTab(next: typeof detailTab.value) {
  await packagePanel.value?.saveBeforeClose()
  if (next !== detailTab.value) await saveDraft()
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
const modelWindow = ref<number | undefined>()
const currentModelIdentity = computed(() =>
  JSON.stringify(['local', runtime.snapshot.config.ai.baseUrl, runtime.snapshot.config.ai.model]),
)
watch([settings, currentModelIdentity], () => {
  modelWindow.value = settings.value?.verifiedModelWindows?.find(
    (item) => item.modelIdentity === currentModelIdentity.value,
  )?.contextWindowTokens
})
function updateModelWindow() {
  if (!settings.value) return
  const others = (settings.value.verifiedModelWindows ?? []).filter(
    (item) => item.modelIdentity !== currentModelIdentity.value,
  )
  settings.value.verifiedModelWindows = modelWindow.value
    ? [
        ...others,
        {
          modelIdentity: currentModelIdentity.value,
          contextWindowTokens: modelWindow.value,
          source: 'user',
        },
      ]
    : others
}
function setLearningMode(event: Event) {
  if (!settings.value) return
  const mode = (event.target as HTMLSelectElement).value
  if (mode !== 'quick' && mode !== 'standard' && mode !== 'high') return
  settings.value.learningDefaults = {
    mode,
    maxRepairs: 1,
    maxConcurrency: settings.value.learningDefaults?.maxConcurrency ?? 1,
    maxImageRechecks: 2,
  }
}
function setLearningConcurrency(event: Event) {
  if (!settings.value) return
  settings.value.learningDefaults = {
    mode: settings.value.learningDefaults?.mode ?? 'standard',
    maxRepairs: 1,
    maxConcurrency: Number((event.target as HTMLInputElement).value),
    maxImageRechecks: 2,
  }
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
/** 商品卡“整理知识库”打开图片与AI训练说明弹层；草稿/已审核列表仍走原编辑工作区。 */
const titlePairsOpen = ref(false)
async function finishTitlePairs() {
  titlePairsOpen.value = false
  await run(async () => {
    await closeEditor()
    await refresh()
  })
}
watch([storeId, () => runtime.snapshot.workspaceId], () => {
  titlePairsOpen.value = false
})
watch(detailTab, (tab) => {
  if (tab === 'bindings' && detail.value) titlePairsOpen.value = true
})
watch(detailBinding, (binding) => {
  if (binding && detailTab.value === 'bindings') titlePairsOpen.value = true
})
const imageEditor = ref<KnowledgeProductCard>()
watch(storeId, () => (imageEditor.value = undefined))
/**
 * 编辑弹窗顶部的商品原始资料：复用既有 detail 查询（与“原始资料”页签同一数据），
 * 只取本店本商品绑定下的平台来源，不新增接口；关闭或换商品后丢弃过期结果。
 */
const imageEditorRaw = ref<ProductRawItem[]>([])
const imageEditorRawLoading = ref(false)
const imageEditorRawError = ref('')
let imageEditorRawTicket = 0
// 当前详情优先，历史及图片等辅助来源按需展开，避免原始 JSON 铺满整个商品页。
const sourceGroups = computed(() => {
  const current: KnowledgeSource[] = [],
    other: KnowledgeSource[] = [],
    history: KnowledgeSource[] = []
  for (const source of sources.value) {
    if (knowledgeSourceGroup(source) === 'history') history.push(source)
    else if (knowledgeSourceGroup(source) === 'current') current.push(source)
    else other.push(source)
  }
  return [
    {
      id: 'current',
      title: '当前商品资料',
      rows: current,
      expanded: true,
    },
    {
      id: 'other',
      title: '其他来源资料',
      rows: other,
      expanded: false,
    },
    {
      id: 'history',
      title: '历史 / 已移除资料',
      rows: history,
      expanded: false,
    },
  ]
    .filter((group) => group.rows.length)
    .map((group) => ({
      ...group,
      rows: group.rows.slice().sort((a, b) => b.updatedAt - a.updatedAt),
    }))
})
watch(imageEditor, async (row) => {
  const ticket = ++imageEditorRawTicket
  imageEditorRaw.value = []
  imageEditorRawError.value = ''
  if (!row) return
  imageEditorRawLoading.value = true
  try {
    const result = await client().query({ type: 'detail', canonicalId: row.canonical.id })
    if (ticket !== imageEditorRawTicket) return
    const bindingIds = new Set(
      result.bindings
        .filter((b) => b.storeId === row.binding.storeId && b.productId === row.binding.productId)
        .map((b) => b.id),
    )
    imageEditorRaw.value = result.sources
      .filter((source) => source.bindingId && bindingIds.has(source.bindingId))
      .flatMap((source) => {
        const view = productRawView(source)
        return view
          ? [
              {
                view,
                origin: sourceOriginLabel(source).replace(/^来源店铺：/, ''),
                fileLabel: sourceFileLabel(source.locator),
              },
            ]
          : []
      })
      .sort(
        (a, b) =>
          Number(a.view.removed) - Number(b.view.removed) ||
          b.view.filled - a.view.filled ||
          b.view.updatedAt - a.view.updatedAt,
      )
  } catch (cause) {
    if (ticket === imageEditorRawTicket)
      imageEditorRawError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (ticket === imageEditorRawTicket) imageEditorRawLoading.value = false
  }
})
// 合并原始资料得到整件商品训练输入 JSON；只读投影，不触发模型或写库。
// 图片说明保存在知识条目里，不写回来源 JSON，这里按 imagePath 并入 text 字段。
const imageEditorTrainingJson = computed(() => {
  const card = imageEditor.value
  if (!card) return ''
  // 保存说明后 refresh 会替换 products，优先取最新卡片，避免预览落后于数据库。
  const latest = products.value.find((item) => item.binding.id === card.binding.id) ?? card
  const descriptions: ProductTrainingDescriptions = {}
  for (const image of latest.sourceSummary.imageTraining ?? [])
    if (image.imagePath && image.description && image.description !== '暂未进行AI训练')
      descriptions[image.imagePath] = image.description
  return (
    buildProductTrainingInput(
      imageEditorRaw.value.map((item) => ({
        json: item.view.json,
        removed: item.view.removed,
        updatedAt: item.view.updatedAt,
      })),
      descriptions,
    ) ?? ''
  )
})
async function saveImageTraining(items: { sourceId: string; description: string }[]) {
  if (!imageEditor.value) throw Error('商品已关闭，请重新打开编辑')
  return saveImageDescriptions(imageEditor.value.binding, items)
}
async function trainImage(sourceId: string) {
  if (!imageEditor.value) throw Error('商品已关闭，请重新打开编辑')
  return trainImageDescription(imageEditor.value.binding, sourceId)
}
/** 把合并后的整件商品 JSON 发给模型，返回可用于核对的知识库文本（仅预览，不写库）。 */
async function trainProductKnowledge() {
  if (!imageEditor.value) throw Error('商品已关闭，请重新打开编辑')
  const binding = imageEditor.value.binding
  return client().pipeline({
    action: 'train-product-knowledge',
    storeId: binding.storeId,
    bindingId: binding.id,
  })
}
/** 训练稿按商品绑定读取/保存/审核；不要求先建立人工补充任务。 */
function trainingBinding() {
  if (!imageEditor.value) throw Error('商品已关闭，请重新打开编辑')
  return imageEditor.value.binding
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
function imageLearningInfo(source: KnowledgeSource) {
  if (!source.label.startsWith('平台商品图片学习资料：')) return undefined
  try {
    const data = JSON.parse(source.text) as {
      image?: {
        group?: string
        position?: number
        skuId?: string
        image_path?: string | null
        assetId?: string
        download_status?: string
        error?: string
      }
    }
    const image = data.image
    if (!image) return undefined
    const matches = (version: KnowledgeVersion | null | undefined) =>
      !!version &&
      version.modelEvidence?.kind === 'pdd-image-description' &&
      version.modelEvidence.imagePath === image.image_path &&
      version.modelEvidence.imageAssetId === image.assetId &&
      version.sourceRefs.some(
        (ref) => ref.sourceId === source.id && ref.revision === source.revision,
      )
    const approved = detail.value?.entries.find((entry) => matches(entry.approved))?.approved
    const pending = !approved && detail.value?.entries.some((entry) => matches(entry.draft))
    return {
      status: approved
        ? '已审核'
        : pending
          ? '待审核'
          : image.download_status === 'failed'
            ? '下载失败'
            : image.group === 'unknown'
              ? '分组未知'
              : '暂未进行AI训练',
      imagePath: image.image_path ?? '',
      description: approved?.answer ?? '暂未进行AI训练',
      group: image.group ?? '未知分组',
      position: image.position ?? 0,
      skuId: image.skuId ?? '',
      error: image.error ?? '',
    }
  } catch {
    return undefined
  }
}
function togglePage(checked: boolean) {
  selection.value = checked
    ? [...new Set([...selection.value, ...pageIds.value])]
    : selection.value.filter((id) => !pageIds.value.includes(id))
  allScope.value = false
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
        <h1>知识库</h1>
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
      ><span class="spacer" /><button @click="showView('review')">
        待审核 {{ summary?.pending ?? 0 }}</button
      ><button @click="showView('misses')">待学问题 {{ summary?.misses ?? 0 }}</button
      ><button @click="showView('settings')">设置</button>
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
    <div v-if="view !== 'library' || tab !== 'training'" class="knowledge-toolbar">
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
            <div>{{ item.limitations.map(issueLabel).join('；') }}</div>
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
      <template v-if="view === 'library' && tab === 'training'">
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
          @knowledge="(row) => run(() => openProduct(row))"
          @bindings="(row) => run(() => openProduct(row, 'bindings'))"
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
          @images="(row) => (imageEditor = row)"
          @backup="(id) => run(() => backup(id))"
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
              · {{ scopeLabel(entry.draft.scope.kind) }} · v{{ entry.revision }}</span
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
              >{{ entry.draft.sourceRefs.length }} 个来源版本 ·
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
              :disabled="!entry.approved"
              @click="
                run(async () => {
                  await client().command({
                    type: 'withdraw',
                    entryId: entry.id,
                    expectedRevision: entry.revision,
                  })
                  await refresh()
                })
              "
            >
              撤回
            </button>
          </div>
        </article>
        <p v-if="!entries.length" class="knowledge-empty">
          当前范围没有问答。可手写问题和标准答案，保存草稿后单独审核发布。
        </p></template
      >
      <template v-else-if="view === 'misses'">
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
            标记解决或忽略只记录处理状态，不会生成或发布答案；“补充答案”会保存为草稿，仍需在待审核中明确发布。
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
              @click="
                run(async () => {
                  await saveDraft()
                  await writeOne()
                  if (draft) {
                    draft.question = miss.question
                    changed()
                  }
                })
              "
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
          >商品学习默认策略<select
            :value="settings.learningDefaults?.mode ?? 'standard'"
            @change="setLearningMode"
          >
            <option value="quick">快速</option>
            <option value="standard">标准（默认）</option>
            <option value="high">高精度</option>
          </select></label
        >
        <label
          >学习并发（1～4）<input
            :value="settings.learningDefaults?.maxConcurrency ?? 1"
            type="number"
            min="1"
            max="4"
            @change="setLearningConcurrency"
        /></label>
        <p class="knowledge-muted">
          默认单并发，标准最多一轮修订，高精度最多复看两次。首期仅本机拼多多，人工发布。
        </p>
        <label
          >当前本机模型上下文容量（Token，可留空）<input
            v-model.number="modelWindow"
            type="number"
            min="8192"
            max="2097152"
            @change="updateModelWindow"
        /></label>
        <p class="knowledge-muted">
          {{
            runtime.snapshot.config.ai.model || '尚未配置模型'
          }}：填写服务商支持或你明确指定的容量；256K 填
          262144。此项是用户设置，留空采用保守预算，不按模型名称推测。
        </p>
        <label
          >动态资料有效期（分钟）<input
            v-model.number="settings.dynamicTtlMinutes"
            type="number"
            min="1"
            max="10080" /></label
        ><label
          >每日资料检查时间（Asia/Shanghai）<input
            v-model="settings.dailyCheckTime"
            type="time" /></label
        ><label
          ><input v-model="settings.dailyCheckEnabled" type="checkbox" />
          应用运行时每日检查（默认关闭，每次启动需手动开启）；只采集比较，学习需另行确认</label
        >
        <p v-if="!capabilities?.dailyCheck" class="knowledge-muted">
          当前每日检查执行器尚未接入，保存时间不会声称后台已运行。
        </p>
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
      v-if="(view === 'library' && tab !== 'training') || view === 'review' || view === 'misses'"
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
          原始资料 / 来源版本</button
        ><button v-if="!detail" @click="run(() => switchDetailTab('trial'))">试问</button
        ><button
          v-if="detail"
          :class="{ primary: detailTab === 'bindings' }"
          @click="
            run(async () => {
              await switchDetailTab('bindings')
              await loadCanonicals()
            })
          "
        >
          共享与SKU关联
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
        :error="productProfileError"
        :load-asset="loadAsset"
        @change="updateProductProfileForm"
        @cancel="closeProductProfile"
        @save="saveProductProfile"
        @open-panel="openProductPanel"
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
              sourceVersions = await client().sourceHistory(id)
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
          <details v-if="sources.length">
            <summary>对照原始资料（{{ sources.length }}）</summary>
            <pre v-for="source in sources" :key="source.id"
              >{{ source.label }} v{{ source.revision }} · {{ sourceOriginLabel(source) }}
{{ source.text }}</pre
            >
          </details>
          <button v-if="draft?.id" @click="run(loadEntryHistory)">查看知识历史 / 审核版本</button>
          <details v-if="entryHistory.length" open>
            <summary>知识版本历史</summary>
            <article v-for="row in entryHistory" :key="row.version.revision">
              <b>v{{ row.version.revision }} · {{ row.reviewed ? '已审核版本' : '草稿版本' }}</b>
              <p>{{ row.version.question }}</p>
              <pre>{{ row.version.answer }}</pre>
            </article>
          </details>
        </div>
        <KnowledgeDraftEditor
          v-if="draft"
          :draft="draft"
          :bindings="editableBindings"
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
      <div v-else-if="detailTab === 'sources'" class="knowledge-sources">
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
          <small v-if="detailBinding">导入的资料仅绑定当前商品</small>
        </div>
        <details
          v-for="group in sourceGroups"
          :key="group.id"
          class="knowledge-source-group"
          :data-source-group="group.id"
          :open="group.expanded"
        >
          <summary>{{ group.title }}（{{ group.rows.length }}）</summary>
          <article v-for="(source, index) in group.rows" :key="source.id">
            <details :open="group.id === 'current' && index === 0">
              <summary>
                <b
                  >{{ source.label }} · v{{ source.revision
                  }}{{ source.removed ? ' · 已从新资料移除' : '' }}</b
                >
              </summary>
              <p>
                {{ sourceLabel(source.kind) }} · {{ new Date(source.updatedAt).toLocaleString() }} ·
                {{ sourceFileLabel(source.locator) }} · {{ sourceOriginLabel(source) }}
              </p>
              <KnowledgeProductRawMetadata
                v-if="productMaterial(source)"
                :detail="productMaterial(source)!"
              />
              <details>
                <summary>查看原料 JSON</summary>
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
              /><button
                @click="
                  run(async () => {
                    sourceVersions = await client().sourceHistory(source.id)
                  })
                "
              >
                查看版本历史
              </button>
              <p v-if="imageLearningInfo(source)" class="knowledge-muted">
                {{ imageLearningInfo(source)?.group }}第{{ imageLearningInfo(source)?.position }}张
                <span v-if="imageLearningInfo(source)?.skuId"
                  >· SKU {{ imageLearningInfo(source)?.skuId }}</span
                >
                <span v-if="imageLearningInfo(source)?.imagePath"
                  >· {{ imageLearningInfo(source)?.imagePath }}</span
                >
                · {{ imageLearningInfo(source)?.status }}
              </p>
              <p v-if="imageLearningInfo(source)?.status === '已审核'">
                {{ imageLearningInfo(source)?.description }}
              </p>
              <p v-if="imageLearningInfo(source)?.error" class="knowledge-alert error">
                {{ imageLearningInfo(source)?.error }}
              </p>
            </details>
          </article>
        </details>
        <p v-if="!sources.length">此商品没有原始资料。手写知识仍需独立审核。</p>
        <details v-if="sourceVersions.length" open>
          <summary>来源版本历史</summary>
          <pre v-for="source in sourceVersions" :key="source.revision">
v{{ source.revision }} · {{ source.hash }}
{{ source.text }}</pre
          >
        </details>
      </div>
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
            <summary>{{ citation.question }} · v{{ citation.entryRevision }}</summary>
            <p>{{ citation.answer }}</p>
            <small>{{ JSON.stringify(citation.sourceRefs) }}</small>
          </details>
        </article>
      </div>
      <div v-else-if="detailTab === 'bindings'" class="knowledge-bindings">
        <button class="primary" @click="titlePairsOpen = true">按标题批量关联</button>
        <details>
          <summary>手动关联与共享设置</summary>
          <form @submit.prevent="run(saveProductMetadata)">
            <label>共享商品名称<input v-model="metadataTitle" required maxlength="1000" /></label
            ><label>共享商品编码<input v-model="metadataCode" maxlength="200" /></label
            ><button>保存共享名称与编码</button>
          </form>
          <p>
            共享发布将影响：{{
              [
                ...new Set(
                  detail?.bindings.map(
                    (b) => stores.find((s) => s.id === b.storeId)?.storeName || b.storeId,
                  ),
                ),
              ].join('、')
            }}。平台商品ID相同不代表同款；确认同款后根商品及全部SKU整体关联，SKU仅维护本店差异。
          </p>
          <div v-for="binding in detail?.bindings" :key="binding.id">
            {{ stores.find((s) => s.id === binding.storeId)?.storeName }} ·
            {{ binding.productId }} · {{ binding.skuId || '根商品' }} · 修订{{ binding.revision }}
          </div>
          <label
            >目标共享商品<ProductSelect
              v-model="mappingCanonical"
              label="目标共享商品"
              empty-label="人工确认同款"
              :options="canonicalProductOptions"
              :load-asset="loadAsset" /></label
          ><button @click="run(bindShared)">预览整体同款关联</button>
          <div v-if="recommendations.length">
            <h3>同款建议（需人工确认）</h3>
            <p v-for="candidate in recommendations" :key="candidate.canonical.id">
              <button @click="mappingCanonical = candidate.canonical.id">
                <ProductChoice
                  :title="candidate.canonical.title"
                  :subtitle="candidate.canonical.code || undefined"
                  :asset-id="
                    canonicalProductOptions.find(
                      (option) => option.value === candidate.canonical.id,
                    )?.assetId
                  "
                  :load-asset="loadAsset"
                />
              </button>
              · {{ candidate.reasons.join('、') }}
            </p>
          </div>
        </details>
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
    <div v-if="mappingReview" class="knowledge-modal-backdrop">
      <section class="knowledge-modal" role="dialog" aria-label="整体同款关联">
        <h2>确认根商品及全部SKU整体关联</h2>
        <p>
          本店商品 {{ mappingReview.root.productId }} → 共享商品「{{
            mappingReview.target.title
          }}」。共享发布涉及店铺：{{ mappingReview.shops.join('、') }}。
        </p>
        <p>
          全部
          {{ mappingReview.bindings.filter((b) => b.skuId).length }}
          个SKU将继承同一共享商品；本店知识覆盖、价格库存、活动及来源保留。任一版本变化将全量拒绝，旧待发送引用失效。
        </p>
        <ul>
          <li v-for="binding in mappingReview.bindings" :key="binding.id">
            {{ binding.skuId || '根商品' }} · {{ binding.title || binding.productId }} · 修订
            {{ binding.revision }}
          </li>
        </ul>
        <footer>
          <button @click="mappingReview = undefined">取消</button
          ><button class="primary" @click="run(confirmShared)">明确确认整体关联</button>
        </footer>
      </section>
    </div>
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
    <KnowledgeImageEditorDialog
      v-if="imageEditor"
      :title="imageEditor.binding.title || imageEditor.canonical.title"
      :images="imageEditor.sourceSummary.imageTraining ?? []"
      :load-asset="loadAsset"
      :save-descriptions="saveImageTraining"
      :train-image="trainImage"
      :training-json="imageEditorTrainingJson"
      :train-product="trainProductKnowledge"
      :training-review="readTrainingReview"
      :training-save="saveTrainingReview"
      :training-approve="approveTrainingReview"
      :training-withdraw="withdrawTrainingReview"
      @close="imageEditor = undefined"
      @changed="refresh"
    >
      <template #before-images>
        <KnowledgeProductRawPanel
          :items="imageEditorRaw"
          :loading="imageEditorRawLoading"
          :error="imageEditorRawError"
        />
      </template>
    </KnowledgeImageEditorDialog>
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
