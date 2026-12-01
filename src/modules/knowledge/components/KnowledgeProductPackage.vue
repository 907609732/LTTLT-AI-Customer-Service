<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { ProductBinding, KnowledgeJob } from '@/shared/contracts/knowledge'
import type {
  ProductKnowledgePackage,
  ProductKnowledgeFact,
  ProductKnowledgeVersion,
  ProductPackageDraftInput,
  ProductPackageView,
  ProductLearningStrategy,
  ProductImageLearningView,
} from '@/shared/contracts/product-knowledge'
import type {
  ProductLearningEstimate,
  KnowledgePipelineInput,
  ProductOrganizeRead,
  ProductOrganizeThinking,
} from '@/shared/contracts/knowledge-pipeline'
import {
  productKnowledgePackageSchema,
  productLearningProgressSchema,
} from '@/shared/contracts/product-knowledge'
import { renderProductKnowledge, stableProductKnowledge } from '@/shared/knowledge/product-package'
import KnowledgeJobProgress from './KnowledgeJobProgress.vue'
import KnowledgeProductQuestions from './KnowledgeProductQuestions.vue'
import Xlian from './xlian/xlian.vue'
import type { ProductHumanReviewView } from '@/shared/contracts/product-human-review'

type ReviewSave = Omit<
  Extract<KnowledgePipelineInput, { action: 'product-review-save' }>,
  'action' | 'storeId' | 'jobId'
>
type ReviewComplete = Omit<
  Extract<KnowledgePipelineInput, { action: 'product-review-complete' }>,
  'action' | 'storeId' | 'jobId'
>
type ReviewOrganize = Omit<
  Extract<KnowledgePipelineInput, { action: 'product-review-organize' }>,
  'action' | 'storeId' | 'jobId'
>
type ReviewOrganizeSave = Omit<
  Extract<KnowledgePipelineInput, { action: 'product-review-organize-save' }>,
  'action' | 'storeId' | 'jobId'
>

const props = defineProps<{
  binding: ProductBinding
  jobs: KnowledgeJob[]
  defaultMode?: ProductLearningStrategy
  readOnly?: boolean
  unlimitedCalls?: boolean
  autoRetry?: boolean
  load(): Promise<ProductPackageView>
  history(): Promise<ProductKnowledgeVersion[]>
  images(): Promise<ProductImageLearningView[]>
  save(input: ProductPackageDraftInput): Promise<ProductPackageView>
  publish(
    draftId: string,
    revision: number,
    manualReviewEdits: boolean,
  ): Promise<ProductPackageView>
  withdraw(revision: number): Promise<ProductPackageView>
  rollback(versionId: string, revision: number): Promise<ProductPackageView>
  estimate(
    mode: ProductLearningStrategy,
    force: boolean,
    options: { unlimitedCalls: boolean; autoRetry: boolean; collectQuestions: boolean },
  ): Promise<ProductLearningEstimate>
  start(estimateId: string): Promise<{ jobId: string }>
  jobAction(input: KnowledgePipelineInput): Promise<void>
  reviewRead?(jobId: string): Promise<ProductHumanReviewView>
  loadAsset?(assetId: string): Promise<string>
  reviewSave?(jobId: string, input: ReviewSave): Promise<ProductHumanReviewView>
  reviewComplete?(
    jobId: string,
    input: ReviewComplete,
  ): Promise<{ jobId: string; parentJobId: string }>
  reviewAutoFill?(
    jobId: string,
    input: ReviewComplete,
  ): Promise<{ jobId: string; parentJobId: string }>
  reviewOrganize?(
    jobId: string,
    input: ReviewOrganize,
  ): Promise<{ jobId: string; parentJobId: string }>
  reviewOrganizeRead?(jobId: string): Promise<ProductOrganizeRead>
  reviewOrganizeSave?(
    jobId: string,
    input: ReviewOrganizeSave,
  ): Promise<{ jobId: string; revision: number }>
  reviewOrganizeApprove?(jobId: string): Promise<{
    jobId: string
    publishedVersionId: string
    previousPublishedVersionId: string | null
  }>
  reviewOrganizeWithdraw?(jobId: string): Promise<{ jobId: string; withdrawn: true }>
}>()
const emit = defineEmits<{ changed: []; source: [sourceId: string] }>()
const value = ref<ProductPackageView>()
const editor = ref<ProductKnowledgePackage>()
const historyRows = ref<ProductKnowledgeVersion[]>([])
const imageRows = ref<ProductImageLearningView[]>([])
const imageLoading = ref(false)
const imageError = ref('')
let imageLoadSerial = 0
let imageRowsKey = ''
const learningEstimate = ref<ProductLearningEstimate>()
const mode = ref<ProductLearningStrategy>(props.defaultMode ?? 'standard')
const force = ref(false)
const pending = ref(false)
const saving = ref(false)
const questionPanel = ref<{
  saveBeforeClose(): Promise<void>
  tryAutoFill(): Promise<void>
  startOrganize(thinking?: ProductOrganizeThinking): Promise<void>
}>()
const questionAutoFillAvailable = ref(false)
const questionAutoFillPending = ref(false)
const organizeText = ref('')
const organizeVisible = ref(false)
const organizeHasResult = ref(false)
const organizeShownJobId = ref('')
const organizeState = ref<{
  enabled: boolean
  pending: boolean
  thinking: ProductOrganizeThinking
}>({ enabled: false, pending: false, thinking: 'off' })
const organizeApproved = ref(false)
const organizeApproving = ref(false)
const organizeSaving = ref(false)
const organizeDirty = ref(false)
const organizeRevision = ref(0)
const busy = computed(() => pending.value || saving.value)
let savePromise: Promise<void> | undefined
const error = ref('')
const notice = ref('')
const reviewOpen = ref(false)
const manualReviewEdits = ref(false)
const withdrawalOpen = ref(false)
const dirty = ref(false)
let generation = 0
let disposed = false
const relatedJobs = computed(() =>
  props.jobs.filter(
    (job) =>
      job.payload.productLearning === true &&
      job.storeId === props.binding.storeId &&
      (job.payload.bindingId === props.binding.id ||
        (Array.isArray(job.payload.bindingIds) &&
          job.payload.bindingIds.includes(props.binding.id))),
  ),
)
// 单图复看只更新图片结果，不能遮盖整件商品的综合/校验或未完成状态。
const currentJob = computed(() =>
  relatedJobs.value.find(
    (job) =>
      job.payload.imagesOnly !== true &&
      !job.payload.automaticFill &&
      !job.payload.organize &&
      // 训练稿审核记录不属于整件商品学习进度，不能被当成主任务。
      job.payload.productTraining !== true,
  ),
)
const imageJobRevision = computed(() =>
  relatedJobs.value
    .filter((job) => job.payload.imagesOnly === true)
    .map((job) => `${job.id}:${job.revision}`)
    .join('|'),
)
const learningProgress = computed(() => {
  const parsed = productLearningProgressSchema.safeParse(currentJob.value?.productLearningProgress)
  return parsed.success ? parsed.data : undefined
})
const reviewJob = computed(() =>
  relatedJobs.value.find((job) => {
    if (job.payload.automaticFill || job.payload.organize || job.payload.productTraining)
      return false
    const parsed = productLearningProgressSchema.safeParse(job.productLearningProgress)
    return (
      parsed.success && parsed.data.humanReview && parsed.data.humanReview.phase !== 'collecting'
    )
  }),
)
function imageTitle(imagePath: string, skuIds: string[] = []) {
  const position = /(?:carousel|detail)[_-]0*(\d+)/u.exec(imagePath)
  if (position) return `${imagePath.includes('carousel') ? '轮播图' : '详情图'} ${position[1]}`
  if (imagePath.includes('sku_')) return `SKU图${skuIds.length ? ` · ${skuIds.join('、')}` : ''}`
  return imagePath || '来源位置待核实'
}
const imageCards = computed(() => {
  const byId = new Map(imageRows.value.map((row) => [row.id, row]))
  if (learningProgress.value?.images.items.length)
    return learningProgress.value.images.items.map((item) => ({
      key: `image-${item.imageIndex}`,
      title: imageTitle(item.imagePath, item.skuIds),
      locations: item.sourceLocations,
      status: item.status,
      result: item.resultId ? byId.get(item.resultId) : undefined,
      regionsCompleted: item.regionsCompleted,
      regionsTotal: item.regionsTotal,
    }))
  // 没有新任务DTO的历史记录按真实图片字节合并展示，旧版本仍留在仓储历史中。
  const latest = new Map<string, ProductImageLearningView>()
  for (const row of imageRows.value)
    if (!latest.has(row.contentHash)) latest.set(row.contentHash, row)
  return [...latest.values()].map((row) => ({
    key: row.id,
    title: row.displaySources?.length
      ? imageTitle(row.displaySources[0]!.imagePath, row.displaySources[0]!.skuIds)
      : '历史图片结果 · 当前来源待核实',
    locations: row.displaySources ?? [],
    status: row.status,
    result: row,
    regionsCompleted: 0,
    regionsTotal: 0,
  }))
})
function imageStatusLabel(status: string) {
  return (
    (
      {
        complete: '图片学习完成',
        partial: '结果不完整，已保留',
        legacy: '旧结果，完整性待核实',
        processing: '正在处理',
        failed: '本图处理已停止',
        unknown: '本图结果等待确认',
        pending: '尚未处理',
        stale: '来源已变化，当前适用待核实',
      } as Record<string, string>
    )[status] ?? '状态待核实'
  )
}
async function loadImageResults() {
  const serial = ++imageLoadSerial,
    lease = generation
  imageLoading.value = true
  imageError.value = ''
  try {
    const rows = await props.images()
    if (!disposed && lease === generation && serial === imageLoadSerial) imageRows.value = rows
  } catch (cause) {
    if (!disposed && lease === generation && serial === imageLoadSerial)
      imageError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed && lease === generation && serial === imageLoadSerial) imageLoading.value = false
  }
}
const stageLabels: Record<string, string> = {
  image: '图片学习中',
  images: '图片学习中',
  fusion: '综合学习中',
  validation: '正在校验',
  repair: '正在修订',
  revisit: '图片复核中',
  complete: '待审核',
}
const status = computed(() => {
  if (
    currentJob.value?.status === 'paused' &&
    currentJob.value.checkpoint.stage === 'human' &&
    currentJob.value.checkpoint.state !== 'submitted' &&
    learningProgress.value?.humanReview?.phase === 'awaiting-answers'
  )
    return '资料处理完成，待人工补充'
  // 暂停、失败和待确认优先于阶段；旧检查点停在 image 不代表请求仍在执行。
  if (currentJob.value?.status === 'needs-confirmation') return '学习等待确认'
  if (currentJob.value?.status === 'paused') return '学习已暂停'
  if (currentJob.value?.status === 'failed') return '学习失败'
  if (currentJob.value?.status === 'cancelled') return '学习已取消'
  if (currentJob.value && ['queued', 'running'].includes(currentJob.value.status))
    return stageLabels[String(currentJob.value.checkpoint.stage)] ?? '等待学习'
  if (value.value?.projection?.status === 'limited') return '部分失效或受限'
  if (value.value?.projection?.status === 'blocked') return '知识暂停使用'
  if (value.value?.state.withdrawn) return '已撤回'
  if (value.value?.draft && value.value.draft.id !== value.value.published?.id) return '待审核'
  if (value.value?.published) return '已发布'
  return '未学习'
})
const preview = computed(() => (editor.value ? renderProductKnowledge(editor.value) : ''))
const publishedFacts = computed(
  () =>
    new Map(
      value.value?.published?.content.sections
        .flatMap((section) => section.facts)
        .map((fact) => [fact.id, fact]) ?? [],
    ),
)
/** 审核必须能看见条件、例外、操作顺序与范围的实值变化，不能只显示正文。 */
function factReviewText(fact: ProductKnowledgeFact) {
  return [
    fact.text,
    `SKU范围：${fact.skuIds.length ? fact.skuIds.join('、') : '本商品通用'}`,
    ...fact.conditions.map((text) => `条件：${text}`),
    ...fact.exceptions.map((text) => `限制及例外：${text}`),
    ...fact.steps.map((text, index) => `步骤${index + 1}：${text}`),
    `人工保护：${fact.protected ? '是' : '否'}`,
  ].join('\n')
}
function protectedTuple(fact: ProductKnowledgeFact) {
  return stableProductKnowledge({
    text: fact.text,
    skuIds: [...fact.skuIds].sort(),
    conditions: fact.conditions,
    exceptions: fact.exceptions,
    steps: fact.steps,
    protected: fact.protected,
  })
}
const needsManualReview = computed(() => {
  if (value.value?.draft?.editedFromVersionId) return true
  const next = new Set(
    editor.value?.sections.flatMap((section) => section.facts).map(protectedTuple) ?? [],
  )
  return [...publishedFacts.value.values()].some(
    (fact) => fact.protected && !next.has(protectedTuple(fact)),
  )
})
const changes = computed(() => {
  const next = editor.value?.sections.flatMap((section) => section.facts) ?? []
  const nextIds = new Set(next.map((fact) => fact.id))
  return [
    ...next.flatMap((fact) => {
      const before = publishedFacts.value.get(fact.id)
      if (!before) return [{ id: fact.id, type: '新增', before: '', after: factReviewText(fact) }]
      if (JSON.stringify(before) === JSON.stringify(fact)) return []
      const kinds = ['修改']
      if (JSON.stringify(before.skuIds) !== JSON.stringify(fact.skuIds)) kinds.push('SKU范围')
      if (before.protected !== fact.protected || before.protected) kinds.push('人工保护')
      if (
        JSON.stringify(factReviewText(before).match(/\d+(?:\.\d+)?/g)) !==
        JSON.stringify(factReviewText(fact).match(/\d+(?:\.\d+)?/g))
      )
        kinds.push('数值')
      return [
        {
          id: fact.id,
          type: kinds.join(' / '),
          before: factReviewText(before),
          after: factReviewText(fact),
        },
      ]
    }),
    ...[...publishedFacts.value.values()]
      .filter((fact) => !nextIds.has(fact.id))
      .map((fact) => ({ id: fact.id, type: '删除', before: factReviewText(fact), after: '' })),
  ]
})
/** 每次异步读取绑定商品会话；晚到结果不能覆盖另一个店铺或人工编辑中的内容。 */
async function act(action: () => Promise<void>) {
  if (busy.value) return
  const lease = generation
  pending.value = true
  error.value = ''
  try {
    await action()
  } catch (cause) {
    if (!disposed && lease === generation)
      error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed && lease === generation) pending.value = false
  }
}
function apply(next: ProductPackageView) {
  value.value = next
  const content = next.draft?.content ?? next.published?.content
  editor.value = content ? structuredClone(content) : undefined
  dirty.value = false
  reviewOpen.value = false
  manualReviewEdits.value = false
}
async function reload() {
  const lease = generation
  const next = await props.load()
  if (!disposed && lease === generation && !dirty.value) {
    apply(next)
    const key = `${props.binding.id}:${currentJob.value?.id ?? ''}:${currentJob.value?.status ?? ''}:${learningProgress.value?.images.completed ?? ''}`
    if (key !== imageRowsKey) {
      imageRowsKey = key
      await loadImageResults()
    }
  }
}
function lines(event: Event) {
  return (event.target as HTMLTextAreaElement).value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}
function editFactLines(
  fact: ProductKnowledgeFact,
  field: 'conditions' | 'exceptions' | 'steps',
  event: Event,
) {
  fact[field] = lines(event)
  dirty.value = true
}
function savePackageDraft(): Promise<void> {
  // 关闭保护与保存按钮共用同一请求，避免同一修订重复 CAS；保存期间锁住输入防止响应覆盖新编辑。
  if (savePromise) return savePromise
  const current = value.value
  const content = editor.value
  if (!content || !current) return Promise.resolve()
  const lease = generation
  saving.value = true
  savePromise = (async () => {
    const next = await props.save({
      bindingId: props.binding.id,
      expectedRevision: current.state.revision,
      inputFingerprint:
        current.draft?.inputFingerprint ?? current.published?.inputFingerprint ?? 'manual',
      content: productKnowledgePackageSchema.parse(content),
      validation: current.draft?.validation ?? current.published!.validation,
    })
    if (disposed || lease !== generation) return
    apply(next)
    notice.value = '已保存新草稿，正式版本未改变。实值更正请核对来源和人工知识。'
    emit('changed')
  })().finally(() => {
    saving.value = false
    savePromise = undefined
  })
  return savePromise
}
async function prepareLearning() {
  learningEstimate.value = await props.estimate(mode.value, force.value, {
    unlimitedCalls: props.unlimitedCalls === true,
    autoRetry: props.autoRetry === true,
    collectQuestions: true,
  })
}
async function startLearning() {
  if (!learningEstimate.value) return
  await props.start(learningEstimate.value.estimateId)
  learningEstimate.value = undefined
  notice.value = '已建立学习任务；关闭本面板不会发布或重放付费请求。'
  emit('changed')
}
async function publishPackage() {
  if (!value.value?.draft || dirty.value) return
  apply(
    await props.publish(value.value.draft.id, value.value.state.revision, manualReviewEdits.value),
  )
  notice.value = '已人工审核并原子发布；来源变化后仍需通过有效性及发送前检查。'
  emit('changed')
}
async function withdrawPackage() {
  if (!value.value || dirty.value || saving.value || props.readOnly) return
  apply(await props.withdraw(value.value.state.revision))
  withdrawalOpen.value = false
  notice.value = '已撤回。该商品不会绕过知识包恢复使用旧商品知识。'
  emit('changed')
}
async function rollbackPackage(versionId: string) {
  // 切换正式指针会整体替换编辑器，必须先保留当前人工草稿。
  if (!value.value || dirty.value || saving.value || props.readOnly) return
  apply(await props.rollback(versionId, value.value.state.revision))
  emit('changed')
}
// 同一整理任务不重复自动切换，避免“返回知识包”后子组件重挂载又弹回输入框；
// 同一任务的再次回传也不能覆盖本次会话内的临时编辑（编辑不写回）。
function showOrganized(payload: {
  jobId: string
  text: string
  approved: boolean
  publishedVersionId: string | null
  revision: number
}) {
  organizeApproved.value = payload.approved
  if (organizeShownJobId.value === payload.jobId) return
  organizeShownJobId.value = payload.jobId
  organizeText.value = payload.text
  organizeRevision.value = payload.revision
  organizeDirty.value = false
  organizeHasResult.value = true
  organizeVisible.value = true
}
/** 审核/撤回会推高子任务版本；刷新后下一次修改保存才能正确CAS。 */
async function refreshOrganizeRevision(jobId: string) {
  if (!props.reviewOrganizeRead) return
  try {
    const next = await props.reviewOrganizeRead(jobId)
    if (disposed) return
    if (next.jobId && next.status === 'succeeded' && next.revision !== null) {
      organizeRevision.value = next.revision
    }
  } catch {
    // 审核/撤回本身已成功；版本刷新失败只让下一次保存报冲突，不改成失败提示。
  }
}
/** 保存人工修改；AI原稿保留，只有通过审核才发布。 */
async function saveOrganizeText(): Promise<boolean> {
  const job = reviewJob.value
  if (
    !job ||
    !organizeHasResult.value ||
    !organizeDirty.value ||
    organizeSaving.value ||
    organizeApproving.value ||
    organizeApproved.value ||
    props.readOnly
  )
    return false
  if (!props.reviewOrganizeSave) {
    error.value = '保存整理稿服务尚未接入'
    return false
  }
  if (!organizeRevision.value) {
    error.value = '整理稿版本未知，请重新打开整理结果后再保存'
    return false
  }
  organizeSaving.value = true
  error.value = ''
  try {
    const result = await props.reviewOrganizeSave(job.id, {
      expectedJobRevision: organizeRevision.value,
      text: organizeText.value,
    })
    if (disposed) return false
    organizeRevision.value = result.revision
    organizeDirty.value = false
    notice.value = '已保存修改；尚未发布，点击“通过审核”后按当前正文发布。'
    emit('changed')
    return true
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
    return false
  } finally {
    organizeSaving.value = false
  }
}
/** 通过审核把整理稿发布为该商品正式知识；撤回只撤本次正式包，不恢复旧知识。 */
async function toggleOrganizeApproval() {
  const job = reviewJob.value
  if (
    !job ||
    organizeApproving.value ||
    organizeSaving.value ||
    organizeDirty.value ||
    props.readOnly
  )
    return
  if (!organizeHasResult.value) return
  organizeApproving.value = true
  error.value = ''
  try {
    if (organizeApproved.value) {
      if (!props.reviewOrganizeWithdraw) throw Error('撤回审核服务尚未接入')
      await props.reviewOrganizeWithdraw(job.id)
      organizeApproved.value = false
      notice.value = '已撤回本次整理正式包；该商品不会回退使用旧商品知识。'
    } else {
      if (!props.reviewOrganizeApprove) throw Error('通过审核服务尚未接入')
      const result = await props.reviewOrganizeApprove(job.id)
      organizeApproved.value = true
      notice.value = result.previousPublishedVersionId
        ? '已通过审核并发布为正式商品知识，替换了上一正式包；撤回只撤回本次正式包。'
        : '已通过审核并发布为正式商品知识；接待与试问将按该正式包回答。'
    }
    await refreshOrganizeRevision(job.id)
    emit('changed')
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    organizeApproving.value = false
  }
}
// 不同商品或不同学习任务的整理结果不能互相冒充；面板整体重开时按真实保存内容重新读取。
function resetOrganizeView() {
  organizeText.value = ''
  organizeVisible.value = false
  organizeHasResult.value = false
  organizeShownJobId.value = ''
  organizeState.value = { enabled: false, pending: false, thinking: 'off' }
  organizeApproved.value = false
  organizeApproving.value = false
  organizeSaving.value = false
  organizeDirty.value = false
  organizeRevision.value = 0
}
watch(
  () => props.binding.id,
  () => {
    generation++
    imageRows.value = []
    imageRowsKey = ''
    dirty.value = false
    resetOrganizeView()
    void act(reload)
  },
  { immediate: true },
)
watch(() => reviewJob.value?.id, resetOrganizeView)
watch(
  () => currentJob.value?.revision,
  () => {
    if (!dirty.value && !busy.value) void act(reload)
  },
)
watch(imageJobRevision, () => {
  // 复看后的新像素结果可读取，但不切换综合任务或触发新的学习。
  if (!disposed) void loadImageResults()
})
watch([mode, force, () => props.unlimitedCalls, () => props.autoRetry], () => {
  learningEstimate.value = undefined
})
onBeforeUnmount(() => {
  disposed = true
  generation++
})
defineExpose({
  saveBeforeClose: async () => {
    await questionPanel.value?.saveBeforeClose()
    if (organizeVisible.value && organizeDirty.value && !(await saveOrganizeText()))
      throw Error(error.value || '整理稿修改未保存')
    if (savePromise) await savePromise
    else if (dirty.value) await savePackageDraft()
  },
})
</script>

<template>
  <section class="product-package" aria-label="商品综合知识包">
    <Xlian
      v-if="organizeVisible"
      :text="organizeText"
      :approved="organizeApproved"
      :has-result="organizeHasResult"
      :saving="organizeSaving"
      :approving="organizeApproving"
      :dirty="organizeDirty"
      :read-only="readOnly"
      :error="error"
      :notice="notice"
      @update:text="organizeText = $event"
      @dirty="organizeDirty = true"
      @save="saveOrganizeText"
      @toggle-approval="toggleOrganizeApproval"
      @close="organizeVisible = false"
    />
    <template v-else>
      <header>
        <div>
          <h3>商品综合知识包</h3>
          <p>{{ status }} · 商品 {{ binding.productId }}</p>
        </div>
        <button v-if="organizeHasResult" @click="organizeVisible = true">查看整理结果</button>
        <button :disabled="busy || dirty" @click="act(reload)">刷新状态</button>
      </header>
      <p v-if="error" role="alert" class="package-error">{{ error }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <div class="package-learning">
        <label
          >学习策略<select v-model="mode" :disabled="busy">
            <option value="quick">快速：程序校验＋人工审核</option>
            <option value="standard">标准：独立校验，最多一轮修订</option>
            <option value="high">高精度：最多额外复看两次</option>
          </select></label
        >
        <label
          ><input
            v-model="force"
            type="checkbox"
            :disabled="busy"
          />强制重新学习（可能重复产生模型费用）</label
        >
        <button :disabled="busy || readOnly || dirty" @click="act(prepareLearning)">
          {{ value?.draft || value?.published ? '重新训练…' : '开始商品训练…' }}
        </button>
      </div>
      <p>
        先估算模型请求预算；训练可能产生模型费用。确认预算后才开始训练，生成草稿需人工审核发布。
      </p>
      <p>
        先处理全部资料，再集中回答知识疑问；保存回答不调用AI，提交AI补全会计费，正式发布仍须人工审核。
      </p>
      <p v-if="unlimitedCalls">
        不限制调用次数；非流式请求持续等待，可手动暂停或取消。
        {{
          autoRetry
            ? 'JSON语法或字段结构错误会带具体约束自动纠正1次，再错反馈；其他明确返回异常按安全策略最多3次，连接中断或结果未知不自动重发。'
            : '不自动重试。'
        }}
      </p>
      <section v-if="learningEstimate" class="package-confirm" aria-label="确认学习预算">
        <b>{{ learningEstimate.cachedResult ? '可复用已有结果' : '请确认学习预算' }}</b>
        <p>
          预计 {{ learningEstimate.expectedCalls }} 次，
          <template v-if="learningEstimate.unlimitedCalls">不限制调用次数</template>
          <template v-else>最多 {{ learningEstimate.maxCalls }} 次模型请求</template>；输入约
          {{ learningEstimate.estimatedTokens }} token（本地估算）。复用
          {{ learningEstimate.imagesReused }} 张图。
        </p>
        <p v-if="learningEstimate.unlimitedCalls">
          不设60秒响应截止；只等待完整返回或用户取消。
          {{
            learningEstimate.autoRetry
              ? '每个逻辑请求的JSON语法或字段结构错误会带具体约束自动纠正1次，再错反馈。其他明确返回异常按安全策略最多3次；已知截断只在有安全扩容空间时重试，无空间不原样重发。连接中断、结果未知不自动重发。'
              : '不自动重试。'
          }}
        </p>
        <p>
          图片 {{ learningEstimate.stages.image }} · 综合 {{ learningEstimate.stages.fusion }} ·
          校验 {{ learningEstimate.stages.validation }} · 修订预留
          {{ learningEstimate.stages.repair }} · 复看预留
          {{ learningEstimate.stages.revisit }}
        </p>
        <p v-for="warning in learningEstimate.warnings" :key="warning">{{ warning }}</p>
        <p>{{ learningEstimate.message }}</p>
        <button :disabled="busy || readOnly" @click="act(startLearning)">确认预算并开始</button
        ><button @click="learningEstimate = undefined">取消</button>
      </section>
      <KnowledgeJobProgress
        v-if="currentJob"
        :job="currentJob"
        :pending="busy"
        :can-auto-fill="reviewAutoFill ? questionAutoFillAvailable : undefined"
        :auto-fill-pending="questionAutoFillPending"
        :can-organize="reviewOrganize && !readOnly ? organizeState.enabled : undefined"
        :organize-pending="organizeState.pending"
        :organize-thinking="organizeState.thinking"
        @try-auto-fill="questionPanel?.tryAutoFill()"
        @organize="(thinking) => questionPanel?.startOrganize(thinking)"
        @action="
          (input) =>
            act(async () => {
              await jobAction(input)
              emit('changed')
            })
        "
      />
      <KnowledgeProductQuestions
        v-if="reviewJob && reviewRead && reviewSave && reviewComplete"
        :key="reviewJob.id"
        ref="questionPanel"
        :job-id="reviewJob.id"
        :revision="reviewJob.revision"
        :mode="
          reviewJob.payload.mode === 'quick'
            ? 'quick'
            : reviewJob.payload.mode === 'high'
              ? 'high'
              : 'standard'
        "
        :read-only="
          readOnly ||
          ['failed', 'needs-confirmation', 'cancelled'].includes(reviewJob.status) ||
          reviewJob.checkpoint.state === 'submitted'
        "
        :read="() => reviewRead!(reviewJob!.id)"
        :load-asset="loadAsset"
        :save="(input) => reviewSave!(reviewJob!.id, input)"
        :complete="(input) => reviewComplete!(reviewJob!.id, input)"
        :auto-fill="reviewAutoFill ? (input) => reviewAutoFill!(reviewJob!.id, input) : undefined"
        :organize="reviewOrganize ? (input) => reviewOrganize!(reviewJob!.id, input) : undefined"
        :organize-read="reviewOrganizeRead ? () => reviewOrganizeRead!(reviewJob!.id) : undefined"
        :jobs="jobs"
        :job-action="jobAction"
        @auto-fill-state="
          (state) => {
            questionAutoFillAvailable = state.enabled
            questionAutoFillPending = state.pending
          }
        "
        @organize-state="(state) => (organizeState = state)"
        @organized="showOrganized"
        @changed="emit('changed')"
        @source="(id) => emit('source', id)"
      />
      <p v-else-if="reviewJob" role="alert">集中人工补充服务尚未接入，不能提交AI补全。</p>
      <section class="package-image-results" aria-label="已保留图片学习结果">
        <header>
          <h4>已保留图片学习结果</h4>
          <button :disabled="imageLoading" @click="loadImageResults">
            {{ imageLoading ? '正在读取…' : '刷新图片结果' }}
          </button>
        </header>
        <p>
          图片完成表示模型处理完成，语义仍须审核。每张独立图片保留结果；同一图片的轮播、详情或SKU位置会列在同一项下。图片完成后仍须完成综合、校验和人工整包审核。
        </p>
        <p v-if="imageError" role="alert">{{ imageError }}</p>
        <p v-if="!imageCards.length && !imageLoading">暂无已保存的独立图片结果。</p>
        <details v-for="card in imageCards" :key="card.key" class="package-image-result">
          <summary>
            <strong>{{ card.title }}</strong
            ><span>{{ imageStatusLabel(card.status) }}</span
            ><small v-if="card.result"
              >{{ card.result.result.facts.length }} 条记录 ·
              {{ card.result.result.unknowns.length }} 条待核实</small
            ><small v-else-if="imageLoading">正在读取已保存内容</small>
          </summary>
          <p v-if="card.regionsTotal">
            图像片段 {{ card.regionsCompleted }} / {{ card.regionsTotal }}
          </p>
          <ul class="package-image-locations">
            <li v-for="location in card.locations" :key="location.sourceId">
              <span
                >{{ imageTitle(location.imagePath, location.skuIds) }} ·
                {{ location.imagePath }}</span
              ><button @click="emit('source', location.sourceId)">查看来源</button>
            </li>
          </ul>
          <template v-if="card.result">
            <p>
              结束状态 {{ card.result.finishReason || '未知' }} · 提示版本
              {{ card.result.promptVersion }}
            </p>
            <p v-for="unknown in card.result.result.unknowns" :key="unknown">
              待核实：{{ unknown }}
            </p>
            <ul>
              <li v-for="(fact, index) in card.result.result.facts" :key="index">
                [{{ fact.kind }}] {{ fact.text }}
              </li>
            </ul>
            <details>
              <summary>查看完整识别返回</summary>
              <pre>{{ card.result.rawResponse }}</pre>
            </details>
          </template>
          <p v-else>本项尚无可显示的已保存结果；不会把部分片段当作整张图片成功。</p>
        </details>
      </section>
      <template v-if="editor">
        <section class="package-issues" aria-label="冲突与失效">
          <h4>先核对异常与变化</h4>
          <p v-for="conflict in editor.conflicts" :key="conflict.id">
            冲突（{{ conflict.scope }}）：{{ conflict.reason }}
          </p>
          <p v-for="unknown in editor.unknowns" :key="unknown">待核实：{{ unknown }}</p>
          <p v-for="invalid in value?.projection?.invalidFacts" :key="invalid.factId">
            失效：{{ invalid.reason }}
          </p>
          <p
            v-if="value?.projection?.status === 'blocked' && !value.projection.invalidFacts.length"
          >
            当前商品知识已阻断，请核对商品身份、来源及正式版本；不会回退旧商品知识。
          </p>
          <p v-for="issue in value?.draft?.validation.errors" :key="issue">校验：{{ issue }}</p>
          <p v-if="!changes.length">与现用版本相比没有正文变化。</p>
          <article v-for="change in changes" :key="change.id">
            <b>{{ change.type }}</b
            ><del v-if="change.before">{{ change.before }}</del>
            <p>{{ change.after }}</p>
          </article>
        </section>
        <details>
          <summary>编辑知识事实（保存为新草稿）</summary>
          <p>
            保持来源、条件和SKU范围。参数实值纠错可先保存人工知识，再重新综合；无法验证的修改不会发布。
          </p>
          <section v-for="section in editor.sections" :key="section.id">
            <h4>{{ section.title }}</h4>
            <fieldset v-for="fact in section.facts" :key="fact.id" :disabled="busy || readOnly">
              <legend>
                {{ fact.skuIds.length ? `SKU ${fact.skuIds.join('、')}` : '本商品通用'
                }}{{ fact.risk === 'high' ? ' · 高风险' : '' }}
              </legend>
              <label>正文<textarea v-model="fact.text" rows="2" @input="dirty = true" /></label>
              <label
                >条件（每行一项）<textarea
                  :value="fact.conditions.join('\n')"
                  @input="editFactLines(fact, 'conditions', $event)"
                />
              </label>
              <label
                >限制与例外（每行一项）<textarea
                  :value="fact.exceptions.join('\n')"
                  @input="editFactLines(fact, 'exceptions', $event)"
                />
              </label>
              <label
                >操作步骤（每行一步，顺序保留）<textarea
                  :value="fact.steps.join('\n')"
                  @input="editFactLines(fact, 'steps', $event)"
                />
              </label>
              <label
                ><input
                  v-model="fact.protected"
                  type="checkbox"
                  @change="dirty = true"
                />人工保护</label
              >
            </fieldset>
          </section>
          <button :disabled="busy || !dirty || readOnly" @click="act(savePackageDraft)">
            保存新草稿
          </button>
        </details>
        <details open>
          <summary>最终注入文本预览（草稿须审核后使用）</summary>
          <pre data-testid="package-preview">{{ preview }}</pre>
        </details>
        <details v-if="value?.published">
          <summary>当前实际有效文本</summary>
          <pre data-testid="package-effective">{{
            value.projection?.compactText || '当前没有可用知识；不会回退旧商品知识。'
          }}</pre>
        </details>
        <details>
          <summary>来源追溯与完整JSON</summary>
          <div class="package-actions">
            <button
              v-for="id in [
                ...new Set(
                  editor.inputs.flatMap((item) =>
                    item.evidence.flatMap((evidence) =>
                      'sourceId' in evidence ? [evidence.sourceId] : [],
                    ),
                  ),
                ),
              ]"
              :key="id"
              @click="emit('source', id)"
            >
              查看来源 {{ id }}
            </button>
          </div>
          <pre>{{ JSON.stringify(editor, null, 2) }}</pre>
        </details>
        <div class="package-actions">
          <p v-if="dirty">请先保存当前草稿，再撤回或恢复正式版本。</p>
          <button
            :disabled="busy || dirty || !value?.draft || readOnly"
            @click="reviewOpen = !reviewOpen"
          >
            审核整包…</button
          ><button
            v-if="value?.published"
            :disabled="busy || dirty || readOnly"
            @click="withdrawalOpen = !withdrawalOpen"
          >
            撤回正式包…</button
          ><button
            :disabled="busy"
            @click="
              act(async () => {
                historyRows = await history()
              })
            "
          >
            历史版本
          </button>
        </div>
        <section v-if="reviewOpen" class="package-confirm">
          <p>
            确认已核对上述变化、冲突、人工保护和实际注入文本。发布时主进程将再次检查来源、版本及校验；受限事实不会因整包发布恢复。
          </p>
          <label v-if="needsManualReview"
            ><input
              v-model="manualReviewEdits"
              type="checkbox"
            />我已对人工整理后的全部变化审校；原AI校验仅作为修改前依据，证书将记录人工修改。</label
          ><button
            :disabled="busy || dirty || readOnly || (needsManualReview && !manualReviewEdits)"
            @click="act(publishPackage)"
          >
            确认人工审核并发布</button
          ><button @click="reviewOpen = false">取消</button>
        </section>
        <section v-if="withdrawalOpen" class="package-confirm">
          <p>撤回后停止使用本包，也不会恢复旧商品知识。历史保留。</p>
          <button :disabled="busy || dirty || readOnly" @click="act(withdrawPackage)">
            确认撤回</button
          ><button @click="withdrawalOpen = false">取消</button>
        </section>
        <details v-for="row in historyRows" :key="row.id">
          <summary>
            {{ row.phase === 'published' ? '已审核' : '草稿' }} ·
            {{ new Date(row.createdAt).toLocaleString() }}
          </summary>
          <pre>{{ renderProductKnowledge(row.content) }}</pre>
          <button
            v-if="row.phase === 'published' && row.id !== value?.published?.id"
            :disabled="busy || dirty || readOnly"
            @click="act(() => rollbackPackage(row.id))"
          >
            核验来源并恢复为新正式版本
          </button>
        </details>
      </template>
      <p v-else-if="!busy">
        尚无商品包。先估算学习并确认预算，结果只生成草稿；人工审核前不改变客服正式知识。
      </p>
    </template>
  </section>
</template>

<style scoped>
.product-package {
  padding: 18px;
  color: #26364d;
  overflow-wrap: anywhere;
}
header,
.package-actions,
.package-learning {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
header {
  justify-content: space-between;
}
h3,
h4 {
  margin: 8px 0;
}
label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.package-learning {
  padding: 12px 0;
}
.package-confirm {
  background: #eef4ff;
  border: 1px solid #cadbfb;
  padding: 14px;
  border-radius: 8px;
  margin: 12px 0;
}
.package-issues {
  margin: 14px 0;
  border-left: 3px solid #e3a33a;
  padding-left: 12px;
}
.package-issues article {
  padding: 8px 0;
  border-bottom: 1px solid #e7ecf3;
}
.package-error {
  color: #a52c27;
}
.package-image-results {
  margin-top: 18px;
  padding-top: 10px;
  border-top: 1px solid #dae3ef;
}
.package-image-result {
  padding: 10px 12px;
  border: 1px solid #dae3ef;
  border-radius: 7px;
  background: #fbfcff;
}
.package-image-result summary {
  overflow-wrap: anywhere;
}
.package-image-result summary span,
.package-image-result summary small {
  margin-left: 12px;
}
.package-image-result summary span {
  color: #245dd9;
}
.package-image-result summary small {
  color: #526078;
}
.package-image-locations {
  padding-left: 20px;
}
.package-image-locations li {
  margin: 7px 0;
  overflow-wrap: anywhere;
}
.package-image-locations button {
  margin-left: 8px;
}
details {
  margin: 12px 0;
}
summary {
  cursor: pointer;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: #f5f7fb;
  padding: 14px;
  border-radius: 6px;
  max-height: 450px;
  overflow-y: auto;
}
fieldset {
  margin: 12px 0;
  border: 1px solid #dae3ef;
  border-radius: 8px;
  padding: 12px;
}
fieldset label {
  display: block;
  margin: 8px 0;
}
textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  font: inherit;
  margin-top: 5px;
  padding: 8px;
}
button,
select {
  font: inherit;
  padding: 6px 10px;
}
button {
  cursor: pointer;
}
button:disabled {
  cursor: default;
  opacity: 0.5;
}
del {
  display: block;
  color: #8d5252;
  margin-top: 6px;
}
</style>
