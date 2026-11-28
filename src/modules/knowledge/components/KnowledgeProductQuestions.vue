<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  productHumanAnswerSchema,
  productHumanReviewViewSchema,
  type ProductHumanAnswer,
  type ProductHumanReviewView,
} from '@/shared/contracts/product-human-review'
import KnowledgeSourceImage from './KnowledgeSourceImage.vue'
import KnowledgeJobProgress from './KnowledgeJobProgress.vue'
import { jobStatusLabel } from '../manager-labels'
import type { KnowledgeJob } from '@/shared/contracts/knowledge'
import type {
  KnowledgePipelineInput,
  ProductOrganizeRead,
  ProductOrganizeThinking,
} from '@/shared/contracts/knowledge-pipeline'

type ReviewSave = {
  expectedReviewRevision: number
  sourceFingerprint: string
  answers: ProductHumanAnswer[]
}
type ReviewComplete = Omit<ReviewSave, 'answers'> & { requestId: string }
type OrganizeComplete = ReviewComplete & { thinking: ProductOrganizeThinking }
type AnswerDraft = { decision: 'pending' | 'answer' | 'keep-unknown'; text: string }
const props = defineProps<{
  jobId: string
  revision: number
  mode?: 'quick' | 'standard' | 'high'
  readOnly?: boolean
  read(): Promise<ProductHumanReviewView>
  loadAsset?(assetId: string): Promise<string>
  save(input: ReviewSave): Promise<ProductHumanReviewView>
  complete(input: ReviewComplete): Promise<{ jobId: string; parentJobId: string }>
  autoFill?(input: ReviewComplete): Promise<{ jobId: string; parentJobId: string }>
  organize?(input: OrganizeComplete): Promise<{ jobId: string; parentJobId: string }>
  organizeRead?(): Promise<ProductOrganizeRead>
  jobs?: KnowledgeJob[]
  jobAction?(input: KnowledgePipelineInput): Promise<void>
}>()
const emit = defineEmits<{
  changed: []
  source: [sourceId: string]
  autoFillState: [state: { enabled: boolean; pending: boolean }]
  organizeState: [state: { enabled: boolean; pending: boolean; thinking: ProductOrganizeThinking }]
  organized: [
    payload: {
      jobId: string
      text: string
      approved: boolean
      publishedVersionId: string | null
      revision: number
    },
  ]
}>()
const view = ref<ProductHumanReviewView>()
const drafts = ref<Record<string, AnswerDraft>>({})
const pending = ref(false)
const error = ref('')
const notice = ref('')
let savePromise: Promise<void> | undefined
let disposed = false
let completionRequestId = ''
let autoFillRequestId = ''
let autoFillTimer: ReturnType<typeof setTimeout> | undefined
let readSerial = 0
let refreshingAutoFill = false
let settledAutoFillJobId = ''
let organizeRequestId = ''
let settledOrganizeJobId = ''
// 多个问题可引用同一图片；当前表单内有界复用读取，不把图片字节写入回答或持久状态。
const assetReads = new Map<string, Promise<string>>()
function loadQuestionAsset(assetId: string): Promise<string> {
  const cached = assetReads.get(assetId)
  if (cached) return cached
  if (!props.loadAsset) return Promise.reject(Error('图片读取服务尚未接入'))
  const request = props.loadAsset(assetId).catch((cause: unknown) => {
    if (assetReads.get(assetId) === request) assetReads.delete(assetId)
    throw cause
  })
  assetReads.set(assetId, request)
  if (assetReads.size > 64) assetReads.delete(assetReads.keys().next().value!)
  return request
}
const questionRows = computed(
  () =>
    view.value?.questions.map((question) => {
      const sources = new Map<
        string,
        {
          sourceId: string
          label: string
          imagePath?: string
          imageAssetId?: string
          excerpts: string[]
        }
      >()
      for (const ref of question.sourceRefs) {
        const key = JSON.stringify([ref.sourceId, ref.imagePath])
        let source = sources.get(key)
        if (!source) {
          source = { ...ref, excerpts: [] }
          sources.set(key, source)
        }
        if (ref.excerpt && !source.excerpts.includes(ref.excerpt)) source.excerpts.push(ref.excerpt)
      }
      const draft = drafts.value[question.id]
      return {
        ...question,
        sources: [...sources.values()],
        answerSaved:
          !!question.answer &&
          draft?.decision === question.answer.decision &&
          draft.text === question.answer.text,
      }
    }) ?? [],
)
function updateAnswer(questionId: string, event: Event) {
  const target = event.target
  const draft = drafts.value[questionId]
  if (!(target instanceof HTMLTextAreaElement) || !draft) return
  draft.text = target.value
  // 开始填写即选择补充回答；明确保留未知时输入的文字仍只作为备注。
  if (draft.decision === 'pending' && draft.text.trim()) draft.decision = 'answer'
}
const editable = computed(
  () =>
    !props.readOnly && view.value?.collectionComplete && view.value.phase === 'awaiting-answers',
)
function savedDrafts(next: ProductHumanReviewView): Record<string, AnswerDraft> {
  return Object.fromEntries(
    next.questions.map((question) => [
      question.id,
      {
        decision: question.answer?.decision ?? 'pending',
        text: question.answer?.text ?? '',
      },
    ]),
  )
}
const dirty = computed(
  () => !!view.value && JSON.stringify(drafts.value) !== JSON.stringify(savedDrafts(view.value)),
)
const allAnswered = computed(
  () =>
    !!view.value?.questions.length &&
    view.value.questions.every((question) => {
      const answer = drafts.value[question.id]
      return (
        answer && productHumanAnswerSchema.safeParse({ questionId: question.id, ...answer }).success
      )
    }),
)
const activeAutoFill = computed(
  () =>
    !!view.value?.autoFill &&
    ['queued', 'running', 'paused', 'needs-confirmation'].includes(view.value.autoFill.status),
)
const autoFillLabel = computed(() => {
  const result = view.value?.autoFill
  if (!result) return ''
  if (result.status !== 'succeeded') return `AI建议任务 · ${jobStatusLabel(result.status)}`
  // 尝试结束不表示取得建议或知识通过；旧任务缺少分类计数时也不能补猜成功数。
  if ((result.unresolvedQuestions ?? 0) > 0) {
    if (result.answerSuggestions === 0 && result.unknownSuggestions === 0)
      return '自动补齐尝试已结束，没有取得合格建议'
    return '自动补齐尝试已结束，部分仍待人工'
  }
  return '自动补齐尝试已结束，建议待逐条确认'
})
// 只接受程序写入的父任务关联；payload 其余字段不参与判断。
function organizeOwner(job: KnowledgeJob) {
  const owner = job.payload.organize
  return owner &&
    typeof owner === 'object' &&
    'parentJobId' in owner &&
    typeof owner.parentJobId === 'string'
    ? owner.parentJobId
    : null
}
const organizeJob = computed(
  () =>
    (props.jobs ?? [])
      .filter((job) => job.kind === 'learn' && organizeOwner(job) === props.jobId)
      .sort(
        (left, right) =>
          right.createdAt - left.createdAt ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      )[0],
)
const organizeBusy = computed(
  () =>
    !!organizeJob.value &&
    ['queued', 'running', 'paused', 'needs-confirmation'].includes(organizeJob.value.status),
)
const organizeSubmittedCalls = computed(() => {
  const checkpoint = organizeJob.value?.checkpoint
  const calls = checkpoint && typeof checkpoint === 'object' ? checkpoint.submittedCalls : undefined
  // 未知计数不能冒充已提交；旧任务缺少该字段时显示真实的0。
  return typeof calls === 'number' ? calls : 0
})
const canOrganize = computed(
  () =>
    !!props.organize &&
    !!props.organizeRead &&
    !!editable.value &&
    !pending.value &&
    !dirty.value &&
    !activeAutoFill.value &&
    !organizeBusy.value,
)
// 已建立的整理子任务冻结了档位；旧任务缺省按关闭显示，新选择由按钮行提交。
const organizeThinking = computed<ProductOrganizeThinking>(() => {
  const level = organizeJob.value?.payload.organizeThinking
  return level === 'high' || level === 'max' ? level : 'off'
})
watch(
  [canOrganize, organizeBusy, pending, organizeThinking],
  ([enabled, childActive, requestPending, thinking]) =>
    emit('organizeState', {
      enabled,
      pending: childActive || requestPending,
      thinking,
    }),
  { immediate: true },
)
const canTryAutoFill = computed(
  () =>
    !!props.autoFill &&
    !!editable.value &&
    !pending.value &&
    !dirty.value &&
    !activeAutoFill.value &&
    !organizeBusy.value &&
    !!view.value?.questions.some((question) => !question.answer),
)
watch(
  [canTryAutoFill, activeAutoFill, pending],
  ([enabled, childActive, requestPending]) =>
    emit('autoFillState', { enabled, pending: childActive || requestPending }),
  { immediate: true },
)
const autoFillJob = computed(() =>
  props.jobs?.find((job) => {
    const owner = job.payload.automaticFill
    const parent = props.jobs?.find((item) => item.id === props.jobId)
    return (
      job.id === view.value?.autoFill?.jobId &&
      (!parent || job.storeId === parent.storeId) &&
      !!owner &&
      typeof owner === 'object' &&
      'parentJobId' in owner &&
      owner.parentJobId === props.jobId
    )
  }),
)
watch(
  () => autoFillJob.value?.revision,
  () => {
    if (view.value?.autoFill) void refreshAutoFill()
  },
)
function observeAutoFillResult(next: ProductHumanReviewView) {
  if (
    next.autoFill &&
    ['succeeded', 'failed', 'cancelled'].includes(next.autoFill.status) &&
    next.autoFill.jobId !== settledAutoFillJobId
  ) {
    settledAutoFillJobId = next.autoFill.jobId
    autoFillRequestId = ''
  }
}
function apply(next: ProductHumanReviewView) {
  view.value = productHumanReviewViewSchema.parse(next)
  drafts.value = savedDrafts(view.value)
  completionRequestId = ''
  observeAutoFillResult(next)
}
async function reload() {
  if (pending.value) return
  pending.value = true
  const serial = ++readSerial
  error.value = ''
  try {
    const next = await props.read()
    if (!disposed && serial === readSerial) apply(next)
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed) pending.value = false
  }
}
async function refreshAutoFill() {
  if (disposed || pending.value || refreshingAutoFill) return
  refreshingAutoFill = true
  const serial = ++readSerial
  try {
    const next = productHumanReviewViewSchema.parse(await props.read())
    if (disposed || serial !== readSerial) return
    observeAutoFillResult(next)
    const current = view.value
    if (dirty.value && current) {
      // 后台读取不覆盖正在填写的回答，也不借新修订绕过保存时的CAS保护。
      const sameSource =
        next.reviewRevision === current.reviewRevision &&
        next.sourceFingerprint === current.sourceFingerprint
      const latestQuestions = new Map(next.questions.map((question) => [question.id, question]))
      view.value = {
        ...current,
        autoFill: next.autoFill,
        questions: current.questions.map((question) => {
          const latest = latestQuestions.get(question.id)
          return {
            ...question,
            suggestion: sameSource && !latest?.answer ? latest?.suggestion : undefined,
            autoFillIssue: sameSource && !latest?.answer ? latest?.autoFillIssue : undefined,
          }
        }),
      }
      if (!sameSource) error.value = '问题或来源版本已变化，当前输入已保留；请重新核对后保存。'
    } else apply(next)
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    refreshingAutoFill = false
  }
}
function scheduleAutoFillPoll() {
  clearTimeout(autoFillTimer)
  if (!disposed && activeAutoFill.value)
    autoFillTimer = setTimeout(async () => {
      await refreshAutoFill()
      scheduleAutoFillPoll()
    }, 1500)
}
watch(activeAutoFill, scheduleAutoFillPoll)
async function tryAutoFill() {
  const current = view.value
  if (!current || !canTryAutoFill.value || !props.autoFill) return
  pending.value = true
  error.value = ''
  // 不确定的建立任务响应保留同一请求ID；刷新或关闭绝不自动再次提交模型任务。
  autoFillRequestId ||= crypto.randomUUID()
  try {
    await props.autoFill({
      expectedReviewRevision: current.reviewRevision,
      sourceFingerprint: current.sourceFingerprint,
      requestId: autoFillRequestId,
    })
    if (disposed) return
    notice.value =
      '已建立或复用AI建议任务；新模型请求会计费，建议需逐条确认采用，不会自动保存回答或发布。'
    emit('changed')
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed) {
      pending.value = false
      await refreshAutoFill()
      scheduleAutoFillPoll()
    }
  }
}
async function loadOrganizedText() {
  if (disposed || !props.organizeRead) return
  try {
    const result = await props.organizeRead()
    // 只回传已完成的AI原文；任务ID为空表示从未整理，绝不伪造空白结果。
    if (disposed || !result.jobId || result.status !== 'succeeded' || !result.text.trim()) return
    if (result.revision === null) return
    if (settledOrganizeJobId === result.jobId) return
    settledOrganizeJobId = result.jobId
    emit('organized', {
      jobId: result.jobId,
      text: result.text,
      approved: result.approved,
      publishedVersionId: result.publishedVersionId,
      revision: result.revision,
    })
  } catch (cause) {
    // 读取失败只提示，不清空已显示的结果。
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  }
}
async function startOrganize(thinking: ProductOrganizeThinking = 'off') {
  const current = view.value
  if (!current || pending.value || organizeBusy.value || dirty.value || !canOrganize.value) return
  if (!props.organize) return
  pending.value = true
  error.value = ''
  // 不确定的建立任务响应保留同一请求ID；刷新或关闭绝不自动再次提交付费任务。
  organizeRequestId ||= crypto.randomUUID()
  try {
    await props.organize({
      expectedReviewRevision: current.reviewRevision,
      sourceFingerprint: current.sourceFingerprint,
      requestId: organizeRequestId,
      thinking,
    })
    if (disposed) return
    notice.value =
      '已建立知识库整理任务；会调用模型并计费，结果只显示在输入框，不保存回答或发布知识。'
    emit('changed')
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed) pending.value = false
  }
}
function restartOrganize() {
  // 终态任务不再阻止新任务；重新整理沿用上次冻结的档位，不隐式改思考范围。
  void startOrganize(organizeThinking.value)
}
async function organizeAction(action: 'pause' | 'resume' | 'cancel') {
  const child = organizeJob.value
  if (!child || pending.value || !props.jobAction) return
  pending.value = true
  error.value = ''
  try {
    await props.jobAction({ action, storeId: child.storeId, jobId: child.id })
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed) {
      pending.value = false
      emit('changed')
    }
  }
}
async function organizeResolve(decision: 'retry' | 'skip') {
  const child = organizeJob.value
  if (!child || pending.value || !props.jobAction) return
  pending.value = true
  error.value = ''
  try {
    await props.jobAction({
      action: 'resolve-uncertain',
      storeId: child.storeId,
      jobId: child.id,
      decision,
    })
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed) {
      pending.value = false
      emit('changed')
    }
  }
}
watch(
  () => organizeJob.value?.status,
  (status) => {
    // 终态后下一次点击必须创建新任务；不能沿旧请求ID复用已失败费用。
    if (status && ['succeeded', 'failed', 'cancelled'].includes(status)) organizeRequestId = ''
  },
)
watch([() => props.jobId, () => organizeJob.value?.revision], () => void loadOrganizedText(), {
  immediate: true,
})
function canAdopt(questionId: string) {
  const question = view.value?.questions.find((item) => item.id === questionId)
  const draft = drafts.value[questionId]
  return (
    !!editable.value &&
    !activeAutoFill.value &&
    !organizeBusy.value &&
    !pending.value &&
    !!question?.suggestion &&
    !question.answer &&
    !!draft &&
    draft.decision === 'pending' &&
    !draft.text.trim()
  )
}
function adoptSuggestion(questionId: string) {
  if (!canAdopt(questionId)) return
  const suggestion = view.value?.questions.find(
    (question) => question.id === questionId,
  )?.suggestion
  const parsed = productHumanAnswerSchema.safeParse(
    suggestion && { questionId, decision: suggestion.decision, text: suggestion.text },
  )
  if (!parsed.success) {
    error.value = 'AI建议不符合回答结构，未采用，请核对原始资料。'
    return
  }
  drafts.value[questionId] = { decision: parsed.data.decision, text: parsed.data.text }
  notice.value = '已明确采用此AI建议到回答草稿，请核对后保存；尚未发布。'
}
async function childAction(input: KnowledgePipelineInput) {
  const child = autoFillJob.value
  if (
    pending.value ||
    !props.jobAction ||
    !child ||
    !('jobId' in input) ||
    input.jobId !== child.id ||
    input.storeId !== child.storeId ||
    !['pause', 'resume', 'cancel', 'retry-received', 'resolve-uncertain'].includes(input.action)
  )
    return
  pending.value = true
  error.value = ''
  try {
    await props.jobAction(input)
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed) {
      pending.value = false
      await refreshAutoFill()
      scheduleAutoFillPoll()
    }
  }
}
function saveAnswers(): Promise<void> {
  if (savePromise) return savePromise
  const current = view.value
  if (!dirty.value || !current) return Promise.resolve()
  if (activeAutoFill.value)
    return Promise.reject(Error('AI建议任务尚未结束，请先等待结束或取消任务，再保存回答'))
  if (organizeBusy.value)
    return Promise.reject(Error('知识库整理任务尚未结束，请等待或取消，再保存回答'))
  if (!editable.value || pending.value)
    return Promise.reject(Error('当前阶段不能保存回答，请先核对任务状态'))
  let answers: ProductHumanAnswer[]
  try {
    answers = current.questions.flatMap((question) => {
      const answer = drafts.value[question.id]
      return !answer || answer.decision === 'pending'
        ? []
        : [productHumanAnswerSchema.parse({ questionId: question.id, ...answer })]
    })
  } catch {
    error.value = '补充回答不能为空；无法确认时请明确选择保留未知。'
    return Promise.reject(Error(error.value))
  }
  if (!answers.length) return Promise.reject(Error('请先填写回答，或明确选择保留未知'))
  pending.value = true
  error.value = ''
  // 切页/关闭复用此免费保存，不调用补全；失败保留输入和原修订，不静默覆盖他人回答。
  savePromise = (async () => {
    const next = await props.save({
      expectedReviewRevision: current.reviewRevision,
      sourceFingerprint: current.sourceFingerprint,
      answers,
    })
    if (disposed) return
    apply(next)
    notice.value = '回答已保存在本机，尚未调用AI；正式商品知识未改变。'
    emit('changed')
  })()
    .catch((cause: unknown) => {
      if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
      throw cause
    })
    .finally(() => {
      pending.value = false
      savePromise = undefined
    })
  return savePromise
}
async function saveClicked() {
  try {
    await saveAnswers()
  } catch {
    /* 错误已经显示，草稿继续留在页面。 */
  }
}
async function completeAnswers() {
  const current = view.value
  if (organizeBusy.value) {
    error.value = '知识库整理任务尚未结束，请等待或取消，再保存回答'
    return
  }
  if (
    !current ||
    !editable.value ||
    pending.value ||
    activeAutoFill.value ||
    dirty.value ||
    !allAnswered.value
  )
    return
  pending.value = true
  error.value = ''
  // 不确定响应后再次明确点击仍使用同一请求ID，由主进程幂等，绝不自动重试付费操作。
  completionRequestId ||= crypto.randomUUID()
  try {
    await props.complete({
      expectedReviewRevision: current.reviewRevision,
      sourceFingerprint: current.sourceFingerprint,
      requestId: completionRequestId,
    })
    if (!disposed) {
      view.value = { ...current, phase: 'completing' }
      notice.value = '已提交AI补全，请查看实际任务进度；完成后仍须人工审核正式发布。'
      emit('changed')
    }
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!disposed) pending.value = false
  }
}
watch(
  () => props.revision,
  () => {
    if (!dirty.value && !pending.value) void reload()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  disposed = true
  readSerial++
  clearTimeout(autoFillTimer)
  assetReads.clear()
})
defineExpose({
  tryAutoFill,
  startOrganize,
  saveBeforeClose: async () => {
    if (savePromise) await savePromise
    else await saveAnswers()
  },
})
</script>

<template>
  <section class="product-questions" aria-label="集中人工补充">
    <header>
      <h3>集中人工补充</h3>
      <button :disabled="pending" @click="reload">
        {{ dirty ? '放弃未保存回答并重新载入' : '刷新问题' }}
      </button>
    </header>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <section
      v-if="organizeJob && organizeJob.status !== 'succeeded'"
      class="organize-progress"
      aria-label="知识库整理任务"
      role="status"
    >
      <strong>知识库整理 · {{ jobStatusLabel(organizeJob.status) }}</strong>
      <p v-if="organizeJob.error" role="alert">{{ organizeJob.error }}</p>
      <p v-else>已提交 {{ organizeSubmittedCalls }} 次模型请求。</p>
      <div class="organize-actions">
        <button
          v-if="organizeJob.status === 'paused'"
          :disabled="pending || !jobAction"
          @click="organizeAction('resume')"
        >
          继续整理
        </button>
        <button
          v-if="['queued', 'running'].includes(organizeJob.status)"
          :disabled="pending || !jobAction"
          @click="organizeAction('cancel')"
        >
          取消整理
        </button>
        <button
          v-if="organizeJob.status === 'failed'"
          :disabled="pending || !jobAction"
          @click="restartOrganize"
        >
          重新整理（计费）
        </button>
        <template v-if="organizeJob.status === 'needs-confirmation'">
          <button :disabled="pending || !jobAction" @click="organizeResolve('retry')">
            明确重试（会计费）
          </button>
          <button :disabled="pending || !jobAction" @click="organizeResolve('skip')">
            放弃本次结果
          </button>
        </template>
      </div>
      <p>整理结果只显示在输入框，不保存回答、不改变或发布知识。</p>
    </section>
    <template v-if="view">
      <section
        v-if="view.autoFill"
        class="auto-fill-progress"
        aria-label="AI建议任务进度"
        role="status"
      >
        <strong>{{ autoFillLabel }}</strong>
        <p>
          已处理 {{ view.autoFill.completedBatches }} / {{ view.autoFill.totalBatches }} 批 ·
          自动补齐累计提交 {{ view.autoFill.submittedCalls }} 次请求
        </p>
        <p class="auto-fill-result-counts">
          有效补齐建议 {{ view.autoFill.answerSuggestions ?? '未记录' }} 项 · 建议保留未知
          {{ view.autoFill.unknownSuggestions ?? '未记录' }} 项 · 未取得合格建议
          {{ view.autoFill.unresolvedQuestions ?? '未记录' }} 项
        </p>
        <p v-if="view.autoFill.error" role="alert">{{ view.autoFill.error }}</p>
        <p>
          结果仅为AI建议草稿，未经逐条采用不会变成人工回答；仍待人工的项目可在下方填写或明确保留未知。
        </p>
        <KnowledgeJobProgress
          v-if="autoFillJob"
          :job="autoFillJob"
          :pending="pending || !jobAction"
          suggestions-only
          compact
          @action="childAction"
        />
      </section>
      <p>
        资料已处理 {{ view.processedBatches }} / {{ view.totalBatches }} 批，<template
          v-if="mode === 'quick'"
          >快速模式未作独立校验</template
        ><template v-else>已通过独立校验 {{ view.passedBatches }} 批</template
        >。处理结束不代表知识已通过。
      </p>
      <p v-if="!view.collectionComplete">仍在处理资料；全部处理后再统一回答。</p>
      <p v-else-if="view.phase === 'completing'">
        AI补全已提交；保存回答不会发布，补全结果仍须审核。
      </p>
      <p v-else-if="view.phase === 'ready-for-review'">
        补全结果已生成，请人工核对草稿后正式发布。
      </p>
      <p>
        对照左侧图片和原文，在右侧逐项补充；无法确认可保留未知。保存不调用AI，提交后按问题、图片来源及SKU范围交给AI补全。
      </p>
      <article
        v-for="(question, index) in questionRows"
        :key="question.id"
        :data-question-id="question.id"
        class="product-question"
      >
        <h4>{{ index + 1 }}. {{ question.text }}</h4>
        <p>
          适用范围：{{
            question.skuIds.length ? `SKU ${question.skuIds.join('、')}` : '本商品通用'
          }}
        </p>
        <div class="question-workspace">
          <div class="question-evidence">
            <ul class="question-sources">
              <li
                v-for="(source, sourceIndex) in question.sources"
                :key="`${source.sourceId}:${sourceIndex}`"
                class="question-source"
              >
                <KnowledgeSourceImage
                  v-if="source.imageAssetId && loadAsset"
                  :asset-id="source.imageAssetId"
                  :load="loadQuestionAsset"
                  :label="source.imagePath || source.label"
                  inline
                />
                <p v-else-if="source.imagePath" class="question-image-unavailable">
                  原图片暂不可用，请查看来源核对。
                </p>
                <p class="question-source-label">{{ source.label || '原始资料' }}</p>
                <p v-if="source.imagePath" class="question-image-path">{{ source.imagePath }}</p>
                <button :disabled="pending" @click="emit('source', source.sourceId)">
                  查看来源
                </button>
                <p v-for="excerpt in source.excerpts" :key="excerpt" class="question-excerpt">
                  原文：{{ excerpt }}
                </p>
              </li>
            </ul>
            <details v-if="question.details.length">
              <summary>查看校验细节</summary>
              <p v-for="(detail, detailIndex) in question.details" :key="detailIndex">
                {{ detail }}
              </p>
            </details>
          </div>
          <div class="question-answer">
            <h5>第 {{ index + 1 }} 项人工补充</h5>
            <aside
              v-if="question.autoFillIssue && !question.answer"
              class="ai-answer-suggestion"
              aria-label="自动补齐待人工问题"
            >
              <strong>未取得合格建议，待人工补充</strong>
              <p>{{ question.autoFillIssue.reason }}</p>
              <p>请核对来源后自行填写或明确保留未知；此结果未替你确认答案。</p>
            </aside>
            <aside v-if="question.suggestion" class="ai-answer-suggestion" aria-label="AI建议草稿">
              <strong>AI建议草稿（未人工确认）</strong>
              <p v-if="question.suggestion.decision === 'keep-unknown'">
                现有资料仍不足，建议保留未知。
              </p>
              <p>{{ question.suggestion.text || '无法从现有资料确认，不能据此补成肯定事实。' }}</p>
              <p v-if="question.answer">已有已保存的人工回答，不会覆盖。</p>
              <button :disabled="!canAdopt(question.id)" @click="adoptSuggestion(question.id)">
                采用此建议
              </button>
            </aside>
            <p>回答会关联本项全部来源；不同图片或规格的差异请分别写明。</p>
            <label
              >处理方式<select
                v-if="drafts[question.id]"
                v-model="drafts[question.id]!.decision"
                :disabled="pending || !editable"
              >
                <option v-if="!question.answer" value="pending">请选择</option>
                <option value="answer">填写补充回答</option>
                <option value="keep-unknown">无法确认，保留未知</option>
              </select></label
            >
            <label
              >{{ drafts[question.id]?.decision === 'keep-unknown' ? '备注（可选）' : '补充回答'
              }}<textarea
                v-if="drafts[question.id]"
                :value="drafts[question.id]!.text"
                :disabled="pending || !editable"
                :aria-label="`第${index + 1}项${drafts[question.id]!.decision === 'keep-unknown' ? '未知备注' : '补充回答'}`"
                :placeholder="
                  drafts[question.id]!.decision === 'keep-unknown'
                    ? '可说明无法确认的原因，AI仍会保留未知'
                    : '填写图片对应的真实信息、适用条件或需要纠正的描述…'
                "
                @input="updateAnswer(question.id, $event)"
                maxlength="10000"
                rows="7"
              />
            </label>
            <span class="question-answer-state">{{
              question.answerSaved ? '已保存到本机' : '尚未保存'
            }}</span>
          </div>
        </div>
      </article>
      <p v-if="!view.questions.length">当前没有集中待答问题。</p>
      <div class="question-actions">
        <button :disabled="pending || activeAutoFill || !editable || !dirty" @click="saveClicked">
          保存回答（不调用AI）</button
        ><button
          :disabled="pending || activeAutoFill || !editable || dirty || !allAnswered"
          @click="completeAnswers"
        >
          提交已保存回答并AI补全（会计费）
        </button>
      </div>
      <p>AI补全及后续校验可能产生多次模型请求和费用；不保证一次通过，不会自动发布。</p>
    </template>
    <p v-else-if="pending">正在读取集中待答问题…</p>
  </section>
</template>

<style scoped>
.product-questions {
  margin-top: 18px;
  padding: 14px;
  border: 1px solid #dce5ff;
  border-radius: 8px;
  overflow-wrap: anywhere;
}
header,
.question-actions {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  align-items: center;
}
h3,
h4 {
  margin: 8px 0;
}
p,
li,
details {
  font-size: 13px;
  line-height: 1.6;
}
.product-question {
  padding: 12px 0;
  border-top: 1px solid #e0e7f2;
}
.question-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 34%);
  gap: 20px;
  align-items: start;
}
.auto-fill-progress,
.organize-progress,
.ai-answer-suggestion {
  margin: 12px 0;
  padding: 12px;
  border: 1px solid #dce5ff;
  border-radius: 8px;
  background: #f7f9ff;
}
.organize-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.question-evidence,
.question-answer {
  min-width: 0;
}
.question-sources {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr));
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.question-source {
  min-width: 0;
  padding: 12px;
  border: 1px solid #e0e7f2;
  border-radius: 8px;
  background: #fff;
}
.question-source-label {
  margin-bottom: 4px;
  font-weight: 600;
}
.question-image-path {
  margin: 4px 0 8px;
  color: #62728b;
  font-size: 12px;
}
.question-excerpt {
  white-space: pre-wrap;
}
.question-image-unavailable {
  padding: 20px 8px;
  background: #f5f7fb;
  color: #62728b;
  text-align: center;
}
.question-answer {
  position: sticky;
  top: 12px;
  padding: 16px;
  border: 1px solid #dce5ff;
  border-radius: 8px;
  background: #f7f9ff;
}
.question-answer h5 {
  margin: 0;
  font-size: 15px;
}
.question-answer p,
.question-answer-state {
  color: #62728b;
  font-size: 12px;
}
.question-answer-state {
  display: block;
  margin-top: 8px;
}
@media (max-width: 760px) {
  .question-workspace {
    grid-template-columns: minmax(0, 1fr);
  }
  .question-answer {
    position: static;
  }
}
label {
  display: flex;
  gap: 8px;
  flex-direction: column;
  margin-top: 10px;
  font-size: 13px;
}
textarea {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  resize: vertical;
}
select {
  max-width: 100%;
  align-self: flex-start;
}
[role='alert'] {
  color: #a23424;
}
</style>
