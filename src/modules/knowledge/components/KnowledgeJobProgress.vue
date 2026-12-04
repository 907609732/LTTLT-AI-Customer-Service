<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { KnowledgeJob } from '@/shared/contracts/knowledge'
import type {
  KnowledgePipelineInput,
  ProductOrganizeThinking,
} from '@/shared/contracts/knowledge-pipeline'
import { jobKindLabel, jobStatusLabel } from '../manager-labels'
import LearningRateLimitWait from './LearningRateLimitWait.vue'
import KnowledgeUncertainCall from './KnowledgeUncertainCall.vue'
import { knowledgeCollectionDiagnosticsSchema } from '@/shared/contracts/knowledge-pipeline'
import { productLearningProgressSchema } from '@/shared/contracts/product-knowledge'
const props = withDefaults(
  defineProps<{
    job: KnowledgeJob
    pending: boolean
    compact?: boolean
    canAutoFill?: boolean
    autoFillPending?: boolean
    canOrganize?: boolean
    organizePending?: boolean
    organizeThinking?: ProductOrganizeThinking
    suggestionsOnly?: boolean
  }>(),
  { compact: false, canAutoFill: undefined, canOrganize: undefined },
)
const emit = defineEmits<{
  action: [input: KnowledgePipelineInput]
  tryAutoFill: []
  organize: [thinking: ProductOrganizeThinking]
}>()
// 旧整理子任务没有冻结档位时按关闭显示；新选择只在用户点击开始时提交。
const thinkingLevel = ref<ProductOrganizeThinking>(props.organizeThinking ?? 'off')
watch(
  () => props.organizeThinking,
  (level) => {
    if (level) thinkingLevel.value = level
  },
)
function changeThinking(event: Event) {
  const value = event.target instanceof HTMLSelectElement ? event.target.value : ''
  if (value === 'high' || value === 'max' || value === 'off') thinkingLevel.value = value
}
const checkpoint = computed(() =>
  props.job.checkpoint && typeof props.job.checkpoint === 'object' ? props.job.checkpoint : {},
)
const payload = computed(() =>
  props.job.payload && typeof props.job.payload === 'object' ? props.job.payload : {},
)
const safeJob = computed(() => ({
  ...props.job,
  payload: payload.value,
  checkpoint: checkpoint.value,
}))
const active = computed(() => ['queued', 'running'].includes(props.job.status))
const productProgress = computed(() => {
  const parsed = productLearningProgressSchema.safeParse(props.job.productLearningProgress)
  return parsed.success ? parsed.data : undefined
})
// 复用成功只相信主进程校验后的DTO；payload声明、旧draftId或0计数本身均不是通过证据。
const reusedVersion = computed(() => {
  const version = productProgress.value?.reusedVersion
  return version &&
    props.job.status === 'succeeded' &&
    checkpoint.value.stage === 'done' &&
    payload.value.reusedVersionId === version.id &&
    checkpoint.value.draftId === version.id &&
    checkpoint.value.submittedCalls === 0
    ? version
    : undefined
})
const unverifiedReuse = computed(
  () =>
    props.job.status === 'succeeded' &&
    typeof payload.value.reusedVersionId === 'string' &&
    !!payload.value.reusedVersionId &&
    !reusedVersion.value,
)
const collectQuestions = computed(
  () =>
    payload.value.collectQuestions === true ||
    checkpoint.value.collectQuestions === true ||
    !!productProgress.value?.humanReview,
)
const humanAwaiting = computed(
  () =>
    props.job.status === 'paused' &&
    checkpoint.value.stage === 'human' &&
    checkpoint.value.state !== 'submitted' &&
    productProgress.value?.humanReview?.phase === 'awaiting-answers',
)
const canCollectQuestions = computed(() => {
  const metadata = checkpoint.value.responseMetadata
  const receivedStop =
    metadata &&
    typeof metadata === 'object' &&
    'finishReason' in metadata &&
    metadata.finishReason === 'stop'
  return (
    payload.value.productLearning === true &&
    payload.value.imagesOnly !== true &&
    !collectQuestions.value &&
    ['failed', 'paused'].includes(props.job.status) &&
    ['fusion', 'repair', 'validation'].includes(String(checkpoint.value.stage)) &&
    checkpoint.value.state !== 'submitted' &&
    !!productProgress.value?.fusion.current &&
    (checkpoint.value.state !== 'received' || receivedStop)
  )
})
// 只折叠已明确的知识质量失败；技术、来源、格式和未知结果仍直接显示，不能靠笼统“失败”吞错。
const deferredQualityDetail = computed(
  () =>
    canCollectQuestions.value &&
    [
      '独立校验仍未通过',
      '手动重生成后独立校验仍未通过',
      '程序完整性校验失败',
      '图片待核实限制未按unclear保留：',
    ].some((prefix) => props.job.error.startsWith(prefix)),
)
function elapsed(milliseconds: number | null) {
  if (milliseconds === null) return '尚未记录'
  const seconds = Math.floor(milliseconds / 1000)
  return seconds >= 60 ? `${Math.floor(seconds / 60)}分${seconds % 60}秒` : `${seconds}秒`
}
function phaseLabel(state: string) {
  return (
    { pending: '未开始', running: '进行中', complete: '已完成', blocked: '已停止，成果保留' }[
      state
    ] ?? '状态待核实'
  )
}
const unlimitedLearning = computed(
  () => payload.value.productLearning === true && payload.value.unlimitedCalls === true,
)
// 无限任务展示真实提交及重试数；估算步数不能冒充已经消耗的模型请求数。
const submittedCalls = computed(() =>
  typeof checkpoint.value.submittedCalls === 'number' ? checkpoint.value.submittedCalls : 0,
)
const submissionSummary = computed(() =>
  props.suggestionsOnly
    ? `本子任务已提交 ${submittedCalls.value} 次`
    : productProgress.value?.previousSubmittedCalls === undefined
      ? `已提交 ${submittedCalls.value} 次`
      : `本轮已提交 ${submittedCalls.value} 次 · 此前 ${productProgress.value.previousSubmittedCalls} 次 · 累计 ${submittedCalls.value + productProgress.value.previousSubmittedCalls} 次`,
)
const totalRetries = computed(() =>
  typeof checkpoint.value.totalRetries === 'number' ? checkpoint.value.totalRetries : 0,
)
const manualRegenerations = computed(() => {
  const value = productProgress.value?.manualRegenerations ?? checkpoint.value.manualRegenerations
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
})
const canRetryReceived = computed(
  () =>
    props.job.kind === 'learn' &&
    props.job.status === 'failed' &&
    checkpoint.value.state === 'received' &&
    !canCollectQuestions.value,
)
const batchRegeneration = computed(
  () =>
    payload.value.productLearning === true &&
    payload.value.imagesOnly !== true &&
    productProgress.value?.retryTarget === 'batch',
)
const manualJsonCorrection = computed(
  () =>
    payload.value.productLearning === true &&
    ['模型返回JSON不符合结构契约：', '模型未返回完整严格JSON'].some((prefix) =>
      props.job.error.startsWith(prefix),
    ),
)
// 仅已收到且主进程支持的引用错误使用纠正入口；未知提交仍走原结果确认流程。
const autoFillReferenceCorrection = computed(
  () =>
    !!payload.value.automaticFill &&
    checkpoint.value.stage === 'auto-fill' &&
    props.job.status === 'failed' &&
    checkpoint.value.state === 'received' &&
    [
      '自动补齐引用了未知或不适用的原料ID',
      '未知限制不能作为自动肯定答复的依据',
      '自动补齐引用契约未通过：',
    ].some((prefix) => props.job.error.startsWith(prefix)),
)
const retryLabel = computed(() =>
  autoFillReferenceCorrection.value
    ? '按具体引用约束修正（计费）'
    : manualJsonCorrection.value && checkpoint.value.stage === 'validation'
      ? '纠正校验返回格式（会计费）'
      : manualJsonCorrection.value && ['fusion', 'repair'].includes(String(checkpoint.value.stage))
        ? '纠正本批返回格式（会计费）'
        : batchRegeneration.value
          ? '修正并重新生成本批（会计费）'
          : productProgress.value?.retryTarget === 'received'
            ? '使用已返回结果继续'
            : productProgress.value?.retryTarget === 'check'
              ? '重新校验（会计费）'
              : props.compact
                ? '重试（计费）'
                : '重新生成本片段（会计费）',
)
const stageLabel = computed(() => {
  if (props.suggestionsOnly)
    return props.job.status === 'succeeded'
      ? typeof checkpoint.value.autoFillIssueCount === 'number' &&
        checkpoint.value.autoFillIssueCount > 0
        ? '自动补齐尝试结束，部分待人工'
        : '自动补齐尝试已结束，建议待人工确认'
      : `AI建议${jobStatusLabel(props.job.status)}`
  if (!payload.value.productLearning) return ''
  if (unverifiedReuse.value) return '复用结果待核实'
  if (reusedVersion.value)
    return reusedVersion.value.phase === 'published' ? '已复用正式版本' : '已复用，待审核'
  if (humanAwaiting.value) return '资料处理完成，待人工补充'
  // 检查点保留最后执行阶段；非运行状态不能继续显示“图片学习中”等进行时文案。
  if (props.job.status === 'needs-confirmation') return '学习等待确认'
  if (props.job.status === 'paused') return '学习已暂停'
  if (props.job.status === 'failed') return '学习失败'
  if (props.job.status === 'cancelled') return '学习已取消'
  if (props.job.status === 'succeeded') return payload.value.imagesOnly ? '图片学习完成' : '待审核'
  if (!active.value) return ''
  const labels: Record<string, string> = {
    image: '图片学习中',
    images: '图片学习中',
    fusion: '综合学习中',
    validation: '正在校验',
    repair: '正在修订',
    revisit: '图片复核中',
    complete: '待审核',
  }
  return labels[String(checkpoint.value.stage)] ?? ''
})
const diagnostics = computed(() => {
  const parsed = knowledgeCollectionDiagnosticsSchema.safeParse(checkpoint.value.diagnostics)
  return parsed.success ? parsed.data : []
})
const diagnosticStatus = { started: '开始', succeeded: '完成', failed: '失败', info: '说明' }
const canResume = computed(
  () =>
    (['paused', 'failed'].includes(props.job.status) ||
      (props.job.status === 'needs-confirmation' &&
        ['collect', 'daily-check'].includes(props.job.kind))) &&
    !(
      props.job.kind === 'learn' &&
      !unlimitedLearning.value &&
      props.job.progress.total !== null &&
      props.job.progress.completed >= props.job.progress.total
    ) &&
    checkpoint.value.state !== 'submitted' &&
    !canCollectQuestions.value &&
    !humanAwaiting.value &&
    checkpoint.value.stage !== 'human' &&
    !(
      props.job.kind === 'learn' &&
      props.job.status === 'failed' &&
      checkpoint.value.state === 'received'
    ),
)
function act(
  action: 'pause' | 'resume' | 'cancel' | 'retry-received' | 'product-collect-questions',
) {
  if (action === 'product-collect-questions') {
    if (!canCollectQuestions.value) return
    emit('action', {
      action,
      storeId: props.job.storeId,
      jobId: props.job.id,
      expectedRevision: props.job.revision,
    })
  } else emit('action', { action, storeId: props.job.storeId, jobId: props.job.id })
}
function resolve(decision: 'retry' | 'skip') {
  emit('action', {
    action: 'resolve-uncertain',
    storeId: props.job.storeId,
    jobId: props.job.id,
    decision,
  })
}
</script>
<template>
  <section
    class="knowledge-job-progress"
    :class="{ 'knowledge-job-progress--compact': compact }"
    :title="
      compact
        ? (deferredQualityDetail
            ? '本批疑问已保留，可继续处理其余资料，结束后统一补充'
            : collectQuestions && active
              ? `已收集${productProgress?.humanReview?.questionCount ?? 0}个问题，处理结束后统一补充`
              : job.error) ||
          (job.kind === 'learn'
            ? '处理文字、规格或图片，步数不代表商品数量；完成后请审核草稿。'
            : undefined)
        : undefined
    "
    :aria-label="`${jobKindLabel(job.kind)}进度`"
    :aria-busy="active"
    :data-status="job.status"
  >
    <p
      v-if="
        job.kind === 'learn' &&
        !unlimitedLearning &&
        job.status === 'failed' &&
        job.progress.total !== null &&
        job.progress.completed >= job.progress.total
      "
      class="progress-note"
    >
      资料已处理完但没有有效候选，请重新点击本商品的“开始学习”预览后再试。
    </p>
    <LearningRateLimitWait :job="job" />
    <div class="progress-heading" role="status">
      <span v-if="active" class="progress-spinner" aria-hidden="true" />
      <strong
        >{{ stageLabel || `${jobKindLabel(job.kind)}${jobStatusLabel(job.status)}`
        }}<template
          v-if="compact && job.kind === 'learn' && job.status === 'succeeded' && !stageLabel"
        >
          · 待审核</template
        ></strong
      >
      <span v-if="suggestionsOnly">{{ submissionSummary }}</span>
      <span v-else-if="unlimitedLearning"
        >{{ submissionSummary }} · 自动重试 {{ totalRetries }} 次 · 新版手动修正
        {{ manualRegenerations }} 次 · 不限次数</span
      >
      <span v-else
        >{{ job.progress.completed }} / {{ job.progress.total ?? '总量未知' }}
        {{ job.kind === 'learn' ? '资料步数' : '项' }}</span
      >
    </div>
    <p v-if="!compact && payload.productLearning && !unlimitedLearning" class="progress-note">
      {{ submissionSummary }} · 自动重试 {{ totalRetries }} 次 · 新版手动修正
      {{ manualRegenerations }} 次
    </p>
    <template v-if="productProgress && !suggestionsOnly">
      <p v-if="reusedVersion" class="progress-note" data-testid="learning-reused-result">
        复用已校验版本，本任务未重新融合/校验，新增请求0
      </p>
      <p v-else-if="unverifiedReuse" class="progress-note" data-testid="learning-reuse-unverified">
        复用版本或当前来源尚未核实，请刷新状态或重新学习。
      </p>
      <p class="progress-note" data-testid="learning-image-counts">
        独立图片 {{ productProgress.images.completed }} / {{ productProgress.images.total }} 已完成
        · 对应 {{ productProgress.images.sourcePositionsTotal }} 个来源位置
        <template v-if="productProgress.images.duplicateSourcePositions"
          >（相同图片复用 {{ productProgress.images.duplicateSourcePositions }} 个位置）</template
        >
      </p>
      <progress
        :value="productProgress.images.completed"
        :max="Math.max(1, productProgress.images.total)"
        aria-label="图片理解完成进度"
      />
      <div v-if="!compact" class="learning-stages" aria-label="商品学习阶段">
        <div>
          <strong>图片理解</strong
          ><span>{{ productProgress.images.completed }} / {{ productProgress.images.total }}</span
          ><small>已覆盖 {{ productProgress.images.sourcePositionsCovered }} 个来源位置</small>
        </div>
        <div>
          <strong>综合整理</strong>
          <template v-if="reusedVersion">
            <span>复用已校验知识</span><small>本任务未重新融合</small>
          </template>
          <template v-else>
            <span v-if="productProgress.fusion.current"
              >第 {{ productProgress.fusion.current }} / {{ productProgress.fusion.total }} 批 ·
              {{ phaseLabel(productProgress.fusion.status) }}</span
            ><span v-else>{{ phaseLabel(productProgress.fusion.status) }}</span
            ><small v-if="productProgress.fusion.processed !== undefined"
              >资料处理 {{ productProgress.fusion.processed }} /
              {{ productProgress.fusion.total }} 批，处理不代表校验通过</small
            ><small v-else
              >已生成候选 {{ productProgress.fusion.completed }} /
              {{ productProgress.fusion.total }} 批</small
            >
          </template>
        </div>
        <template v-if="!payload.imagesOnly">
          <div>
            <strong>独立校验</strong>
            <template v-if="reusedVersion"
              ><span>复用版本，本任务未重新校验</span
              ><small
                >原版本独立校验 {{ reusedVersion.independentChecks }} 次（历史记录）</small
              ></template
            >
            <span v-else-if="payload.mode === 'quick'">快速模式未作独立校验</span>
            <template v-else>
              <span>{{ phaseLabel(productProgress.validation.status) }}</span>
              <!-- 已生成候选、已通过批次和检查次数来自不同字段，不能相互替代。 -->
              <small v-if="productProgress.validation.passedBatches === undefined">
                已通过批次未记录
              </small>
              <small v-else-if="productProgress.fusion.total">
                已通过独立校验 {{ productProgress.validation.passedBatches }} /
                {{ productProgress.fusion.total }} 批
              </small>
              <small v-if="productProgress.validation.completed">
                已记录 {{ productProgress.validation.completed }} 次检查，不代表通过或模型请求总数
              </small>
            </template>
          </div>
          <div>
            <strong>人工审核</strong>
            <span v-if="reusedVersion?.phase === 'published'">已复用正式版本</span>
            <span
              v-else-if="
                job.status === 'succeeded' && productProgress.review.status === 'pending-review'
              "
            >
              待审核
            </span>
            <span v-else-if="humanAwaiting">待人工补充</span>
            <span v-else>尚未到待审核</span>
          </div>
        </template>
      </div>
      <p v-else-if="productProgress.fusion.current" class="progress-note">
        综合第 {{ productProgress.fusion.current }} / {{ productProgress.fusion.total }} 批 · 校验{{
          phaseLabel(productProgress.validation.status)
        }}
      </p>
      <p v-if="!compact && productProgress.images.current" class="progress-note">
        {{ active ? '当前图片' : '上次处理图片' }}：{{ productProgress.images.current.imagePath }} ·
        第 {{ productProgress.images.current.imageIndex }} / {{ productProgress.images.total }} 张 ·
        片段 {{ productProgress.images.current.regionIndex }} /
        {{ productProgress.images.current.regionCount }}
      </p>
      <p v-if="!compact" class="progress-note">
        {{ productProgress.previousSubmittedCalls === undefined ? '累计模型等待' : '本轮模型等待' }}
        {{ elapsed(productProgress.modelElapsedMs)
        }}<template v-if="active">（不含当前尚未返回的请求）</template>
        <template v-if="productProgress.currentOutputTokens">
          · 本片段输出预算 {{ productProgress.currentOutputTokens }} token</template
        >
      </p>
      <p
        v-if="!compact && ['failed', 'paused', 'needs-confirmation'].includes(job.status)"
        class="progress-note"
      >
        已完成的图片与阶段结果已保留。下面可查看各张图片结果；未完成的综合与校验不会冒充待审核整包。
      </p>
    </template>
    <p v-if="productProgress?.humanReview" class="progress-note" data-testid="human-review-counts">
      已收集 {{ productProgress.humanReview.questionCount }} 个待补充问题，已保存
      {{ productProgress.humanReview.answeredCount }} 个回答。<template
        v-if="productProgress.humanReview.phase === 'collecting'"
        >先处理全部资料，结束后统一补充。</template
      >
    </p>
    <!-- 有安全图片进度时不叠加无值总进度，避免失败任务仍呈现运行中动画。 -->
    <progress
      v-if="!productProgress && !suggestionsOnly"
      :value="unlimitedLearning || job.progress.total === null ? undefined : job.progress.completed"
      :max="Math.max(1, job.progress.total ?? 1)"
      :aria-label="`${jobKindLabel(job.kind)}资料处理进度`"
    />
    <p v-if="!compact && job.kind === 'learn' && active" class="progress-note">
      {{
        unlimitedLearning
          ? '非流式请求持续等待，可手动暂停或取消；连接中断、结果未知不自动重发。'
          : '正在处理文字、规格或图片，步数不代表商品数量。'
      }}
    </p>
    <p
      v-if="
        !compact &&
        job.error &&
        !deferredQualityDetail &&
        (!collectQuestions ||
          ['failed', 'needs-confirmation'].includes(job.status) ||
          checkpoint.state === 'submitted' ||
          (!active && checkpoint.stage !== 'human'))
      "
      class="progress-note"
    >
      {{ job.error }}
    </p>
    <template v-if="!compact && deferredQualityDetail">
      <p class="progress-note">本批疑问已保留，可继续处理其余资料，结束后统一补充。</p>
      <details class="progress-note">
        <summary>查看本批校验细节</summary>
        <p>{{ job.error }}</p>
      </details>
    </template>
    <details
      v-if="!compact && ['collect', 'daily-check'].includes(job.kind)"
      class="collection-diagnostics"
    >
      <summary>查看采集诊断日志（{{ diagnostics.length }} 条）</summary>
      <p v-if="!diagnostics.length" class="progress-note">
        旧任务未记录详细日志。点击“继续”后记录新的采集步骤和具体失败原因。
      </p>
      <template v-else>
        <p class="progress-note">最近 80 条，随本任务保留。仅记录采集步骤和脱敏错误。</p>
        <ol aria-label="采集诊断日志">
          <li v-for="(entry, index) in diagnostics" :key="index" :data-level="entry.status">
            <time>{{ new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false }) }}</time>
            <strong>{{ entry.step }} · {{ diagnosticStatus[entry.status] }}</strong>
            <span v-if="entry.path">{{ entry.path }}</span>
            <pre>{{ entry.message }}</pre>
          </li>
        </ol>
      </template>
    </details>
    <p
      v-if="!compact && !suggestionsOnly && job.kind === 'learn' && job.status === 'succeeded'"
      class="progress-note"
    >
      学习处理已结束，请到“待审核”核对生成的草稿，审核通过后供 AI 使用。
    </p>
    <details
      v-if="
        compact &&
        job.kind === 'learn' &&
        job.status === 'needs-confirmation' &&
        checkpoint.state === 'submitted'
      "
      class="progress-recovery"
    >
      <summary>处理</summary>
      <div class="progress-recovery-content">
        <KnowledgeUncertainCall :job="safeJob" :pending="pending" @resolve="resolve" />
      </div>
    </details>
    <KnowledgeUncertainCall
      v-if="!compact && job.kind === 'learn'"
      :job="safeJob"
      :pending="pending"
      @resolve="resolve"
    />
    <div class="progress-actions">
      <button
        v-if="canCollectQuestions"
        :disabled="pending"
        @click="act('product-collect-questions')"
      >
        继续处理剩余资料，最后统一补充
      </button>
      <button v-if="job.status === 'running'" :disabled="pending" @click="act('pause')">
        暂停
      </button>
      <button v-if="canResume" :disabled="pending" @click="act('resume')">继续</button>
      <button
        v-if="canRetryReceived"
        :disabled="pending"
        :title="
          autoFillReferenceCorrection
            ? '先在本机重验已有返回，合格不重发；不合格时仅明确提交1次带具体引用约束的纠正请求，会计费，仍无合格建议的项目留待人工。'
            : manualJsonCorrection
              ? '本次仅提交1个带具体约束的JSON或字段结构纠正请求，会计费；仍错则停止反馈。'
              : batchRegeneration
                ? '保留已完成图片和此前已完成批次；本批重新生成后仍需校验，可能再次失败。'
                : undefined
        "
        @click="act('retry-received')"
      >
        {{ retryLabel }}
      </button>
      <button
        v-if="!['succeeded', 'cancelled', 'failed'].includes(job.status)"
        :disabled="pending"
        @click="act('cancel')"
      >
        取消
      </button>
      <button
        v-if="humanAwaiting && canAutoFill !== undefined"
        :disabled="pending || autoFillPending || !canAutoFill"
        @click="emit('tryAutoFill')"
      >
        尝试自动补齐
      </button>
      <button
        v-if="humanAwaiting && canOrganize !== undefined"
        class="primary"
        :disabled="pending || organizePending || !canOrganize"
        title="把当前已处理的图片理解、综合候选、问题与AI建议发送给模型并计费；结果只显示在输入框，不保存回答、不发布知识。"
        @click="emit('organize', thinkingLevel)"
      >
        开始整理知识库
      </button>
      <label
        v-if="humanAwaiting && canOrganize !== undefined"
        class="organize-thinking"
        title="本次整理请求的思考范围：高/最大会计费更多、耗时更长；关闭沿用当前本机禁思考协议。"
      >
        思考范围
        <select
          :value="thinkingLevel"
          :disabled="pending || organizePending || !canOrganize"
          aria-label="思考范围"
          @change="changeThinking"
        >
          <option value="high">高</option>
          <option value="max">最大</option>
          <option value="off">关闭</option>
        </select>
      </label>
    </div>
    <p v-if="!compact && humanAwaiting && canAutoFill !== undefined" class="progress-note">
      会调用模型并计费，只生成AI建议草稿；逐条采用后才可保存，不覆盖已有回答，不会自动发布。
    </p>
    <p v-if="!compact && humanAwaiting && canOrganize !== undefined" class="progress-note">
      会把当前图片理解、综合候选、待补充问题及AI建议发送给模型并计费；结果只显示在输入框，不保存回答、不改变或发布知识。
    </p>
    <p v-if="!compact && canCollectQuestions" class="progress-note">
      保留已完成图片、批次和实际费用记录。继续处理及校验仍会计费；知识疑问集中到最后回答，技术故障仍会停止，不会自动发布。
    </p>
    <p v-if="canRetryReceived && autoFillReferenceCorrection" class="progress-note">
      先在本机重验已有返回，合格不重发；不合格时仅提交1次带具体引用约束的纠正请求，会计费。仍无合格建议的项目保留待人工，不保证补齐成功。
    </p>
    <p
      v-else-if="!compact && canRetryReceived && productProgress?.retryTarget === 'received'"
      class="progress-note"
    >
      在本机整理已有返回，不重复生成本批；本机核验不通过会停止。后续独立校验及剩余批次仍会计费，未通过不能发布。
    </p>
    <p v-else-if="!compact && canRetryReceived && manualJsonCorrection" class="progress-note">
      本次仅提交1个带具体约束的JSON或字段结构纠正请求，会计费；仍有返回异常则停止反馈，不追加纠正循环。不会自动发布。
    </p>
    <p v-else-if="!compact && canRetryReceived && batchRegeneration" class="progress-note">
      已完成的图片和此前已完成批次会保留。此操作修正并重新生成当前批次<template
        v-if="payload.mode !== 'quick'"
        >，可能包含生成与独立校验两个模型请求</template
      >；启用自动重试时，JSON语法或字段结构错误会带具体约束自动纠正1次，纠正请求会计费，再错反馈。其他明确返回异常按安全策略最多3次；已知截断无安全扩容空间不原样重发。不保证一次通过，不会自动发布。
    </p>
    <p
      v-else-if="!compact && canRetryReceived && productProgress?.retryTarget === 'check'"
      class="progress-note"
    >
      此处只重新运行跨批独立校验，不重新生成已完成批次；启用自动重试时，JSON语法或字段结构错误会带具体约束自动纠正1次，纠正请求会计费，再错反馈。其他明确返回异常按安全策略最多3次；已知截断无安全扩容空间不原样重发。不保证通过，不会自动发布。
    </p>
  </section>
</template>
<style scoped>
.knowledge-job-progress {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 8px;
  background: #f4f7ff;
  border: 1px solid #dce5ff;
}
.progress-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
}
.progress-heading > span:last-child {
  color: #56627a;
  margin-left: auto;
}
progress {
  display: block;
  width: 100%;
  height: 8px;
  margin-top: 10px;
  accent-color: #3466ed;
}
.progress-note {
  margin: 8px 0 0;
  font-size: 12px;
  color: #526078;
  overflow-wrap: anywhere;
}
.learning-stages {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}
.learning-stages > div {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 10px;
  border: 1px solid #dce5ff;
  border-radius: 6px;
  min-width: 0;
  overflow-wrap: anywhere;
  background: white;
}
.learning-stages small {
  color: #526078;
}
.collection-diagnostics {
  margin-top: 10px;
  font-size: 12px;
}
.collection-diagnostics summary {
  cursor: pointer;
  color: #245dd9;
}
.collection-diagnostics ol {
  max-height: 260px;
  overflow: auto;
  padding-left: 24px;
}
.collection-diagnostics li {
  padding: 6px 0;
  border-bottom: 1px solid #dce5ff;
}
.collection-diagnostics time,
.collection-diagnostics strong,
.collection-diagnostics span {
  margin-right: 8px;
}
.collection-diagnostics pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 4px 0;
  font: inherit;
}
.collection-diagnostics [data-level='failed'] {
  color: #a13420;
}
.progress-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.progress-actions:has(button) {
  margin-top: 10px;
}
.organize-thinking {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: #4b5563;
}
.organize-thinking select {
  padding: 1px 4px;
  font-size: 12px;
}
.progress-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid #cbd8ff;
  border-top-color: #3466ed;
  border-radius: 50%;
  animation: knowledge-spin 0.8s linear infinite;
}
[data-status='failed'],
[data-status='needs-confirmation'] {
  background: #fff8f2;
  border-color: #f3d4af;
}
.knowledge-job-progress--compact {
  display: inline-flex;
  align-items: center;
  flex: 0 1 auto;
  min-width: 0;
  gap: 6px;
  height: 24px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  white-space: nowrap;
  position: relative;
}
.knowledge-job-progress--compact .progress-heading {
  gap: 6px;
  flex-wrap: nowrap;
  font-size: 12px;
}
.knowledge-job-progress--compact strong {
  font-weight: 500;
}
.knowledge-job-progress--compact progress {
  width: 80px;
  min-width: 40px;
  height: 5px;
  margin: 0;
}
.knowledge-job-progress--compact .progress-spinner {
  width: 10px;
  height: 10px;
  flex: none;
}
.knowledge-job-progress--compact .progress-actions {
  flex-wrap: nowrap;
  gap: 4px;
  margin: 0;
}
.knowledge-job-progress--compact button,
.progress-recovery summary {
  font-size: 12px;
  padding: 1px 6px;
  line-height: 20px;
  cursor: pointer;
}
.progress-recovery-content {
  position: absolute;
  z-index: 3;
  top: 28px;
  right: 0;
  width: 310px;
  padding: 12px;
  white-space: normal;
  background: #fff;
  border: 1px solid #dce5ff;
  border-radius: 6px;
  box-shadow: 0 4px 16px #15265420;
}
@keyframes knowledge-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .progress-spinner {
    animation-duration: 2s;
  }
}
</style>
