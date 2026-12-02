<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useRuntimeStore } from '@/shared/state/runtime'
import { describeReplyPacing, sameReplyPacing, REPLY_PACING_OPTIONS } from '@/shared/reply-pacing'
import {
  defaultReplyPacing,
  replyPacingSchema,
  type ReplyPacing,
  type ReplyPacingMode,
} from '@/shared/contracts/backend'

const props = defineProps<{
  compact?: boolean
  storeId?: string
  deferred?: ReplyPacing
  deferredBaseline?: ReplyPacing
}>()
const emit = defineEmits<{
  confirmed: [pacing: ReplyPacing, written: boolean]
  busy: [value: boolean]
}>()
const runtime = useRuntimeStore()
const pacingMode = ref<ReplyPacingMode>(defaultReplyPacing.mode)
const pacingMin = ref<number | null>(),
  pacingMax = ref<number | null>()
const busy = ref(false),
  dirty = ref(false),
  error = ref('')
const actualPacing = computed(
  () => (props.storeId && runtime.snapshot.pacingByStore[props.storeId]) || defaultReplyPacing,
)
const pacingCustom = computed(() => pacingMode.value === 'custom')
const baseline = ref<ReplyPacing>({ ...defaultReplyPacing })
const desired = computed(() => {
  const result = replyPacingSchema.safeParse({
    mode: pacingMode.value,
    customMinSeconds: pacingCustom.value
      ? (pacingMin.value ?? null)
      : baseline.value.customMinSeconds,
    customMaxSeconds: pacingCustom.value
      ? (pacingMax.value ?? null)
      : baseline.value.customMaxSeconds,
  })
  return result.success ? result.data : undefined
})
const pacingRangeInvalid = computed(() => pacingCustom.value && !desired.value)
interface PacingQueue {
  workspace: string
  storeId: string
  expected: ReplyPacing
  latest?: ReplyPacing
}
let active: PacingQueue | undefined
function display(pacing: ReplyPacing) {
  pacingMode.value = pacing.mode
  pacingMin.value = pacing.customMinSeconds
  pacingMax.value = pacing.customMaxSeconds
}
function load() {
  baseline.value = { ...(props.deferredBaseline ?? actualPacing.value) }
  display(props.deferred ?? actualPacing.value)
  dirty.value = false
  error.value = ''
}
function reset() {
  active = undefined
  busy.value = false
  emit('busy', false)
  load()
}
watch([() => runtime.snapshot.workspaceId, () => props.storeId], reset, {
  immediate: true,
  flush: 'sync',
})
watch([actualPacing, () => props.deferred, () => props.deferredBaseline], () => {
  if (!dirty.value && !busy.value) load()
})
onBeforeUnmount(() => {
  active = undefined
  emit('busy', false)
})
function reloadPacing() {
  baseline.value = { ...actualPacing.value }
  display(actualPacing.value)
  dirty.value = false
  error.value = ''
  emit('confirmed', { ...actualPacing.value }, false)
}
async function savePacing() {
  if (!props.storeId || !runtime.available) return
  dirty.value = true
  if (active) {
    active.latest = desired.value
    return
  }
  if (!desired.value) return
  const queue: PacingQueue = {
    workspace: runtime.snapshot.workspaceId,
    storeId: props.storeId,
    expected: { ...baseline.value },
    latest: desired.value,
  }
  active = queue
  busy.value = true
  emit('busy', true)
  try {
    await nextTick()
    let wrote = false
    while (queue.latest && queue.workspace === runtime.snapshot.workspaceId) {
      const next = queue.latest
      queue.latest = undefined
      const storePacing = runtime.snapshot.pacingByStore[queue.storeId] ?? defaultReplyPacing
      if (
        !sameReplyPacing(next, queue.expected) ||
        (!wrote && !sameReplyPacing(next, storePacing))
      ) {
        const result = await runtime.run({
          action: 'save-config',
          screenId: 'REPLY_PACING',
          storeId: queue.storeId,
          values: { ...next, expected: queue.expected },
        })
        const written = replyPacingSchema.safeParse(result.data.pacing)
        if (result.status !== 'ok' || !written.success || !sameReplyPacing(written.data, next))
          throw Error('未能确认本店回复间隔，请重新载入已保存设置')
        wrote = true
      }
      queue.expected = next
      if (active === queue) {
        baseline.value = next
        emit('confirmed', { ...next }, wrote)
      }
    }
    if (active === queue && desired.value && sameReplyPacing(desired.value, queue.expected)) {
      dirty.value = false
      error.value = ''
      if (wrote) ElMessage.success('回复间隔已保存')
    }
  } catch (cause) {
    if (active === queue) error.value = cause instanceof Error ? cause.message : '回复间隔保存失败'
  } finally {
    if (active === queue) {
      active = undefined
      busy.value = false
      emit('busy', false)
    }
  }
}
</script>
<template>
  <section class="reply-pacing-settings" aria-label="AI 回复间隔">
    <form class="runtime-form reply-pacing" @submit.prevent="savePacing">
      <label class="pacing-label" for="reply-pacing-mode">回复间隔</label>
      <el-select
        id="reply-pacing-mode"
        :teleported="false"
        :model-value="pacingMode"
        aria-label="回复间隔模式"
        size="small"
        :disabled="!runtime.available || !storeId"
        @update:model-value="
          (value: ReplyPacingMode) => {
            pacingMode = value
            savePacing()
          }
        "
      >
        <el-option
          v-for="option in REPLY_PACING_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <span v-if="pacingCustom" class="pacing-range">
        <el-input-number
          :model-value="pacingMin"
          aria-label="随机间隔下限（秒）"
          size="small"
          :min="1"
          :max="3600"
          :step="1"
          :precision="0"
          :disabled="!runtime.available || !storeId"
          @update:model-value="
            (value: number | undefined) => {
              pacingMin = value
              savePacing()
            }
          "
        /><span class="pacing-sep">～</span
        ><el-input-number
          :model-value="pacingMax"
          aria-label="随机间隔上限（秒）"
          size="small"
          :min="1"
          :max="3600"
          :step="1"
          :precision="0"
          :disabled="!runtime.available || !storeId"
          @update:model-value="
            (value: number | undefined) => {
              pacingMax = value
              savePacing()
            }
          "
        /><span class="pacing-unit">秒</span>
      </span>
      <p class="pacing-current" :title="'当前已保存：' + describeReplyPacing(actualPacing)">
        {{
          busy
            ? '保存中…'
            : deferred && !sameReplyPacing(deferred, actualPacing)
              ? '复用的间隔将在最后一步保存'
              : storeId
                ? '仅当前店铺生效'
                : '请先选择店铺'
        }}
      </p>
    </form>
    <p v-if="!compact" class="pacing-hint">
      同一买家的连续回复按所选间隔调度；模型生成和审核耗时另计。
    </p>
    <p v-if="error || pacingRangeInvalid" class="pacing-error" role="alert">
      {{ pacingRangeInvalid ? '请输入 1～3600 的整数秒，且下限不能大于上限' : error }}
      <el-button
        v-if="error"
        size="small"
        text
        :disabled="busy"
        aria-label="重新载入已保存设置"
        @click="reloadPacing"
        >重新载入已保存设置</el-button
      >
    </p>
  </section>
</template>

<style scoped>
.reply-pacing-settings {
  margin: 12px 0;
}
.reply-pacing {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin: 0;
}
.pacing-label {
  font-size: 13px;
  white-space: nowrap;
}
.reply-pacing :deep(.el-select) {
  width: 168px;
}
.reply-pacing :deep(.el-input-number) {
  width: 96px;
}
.pacing-sep,
.pacing-unit {
  font-size: 13px;
}
/* 起止输入与单位作为一组换行，窄容器里不把“～”或“秒”拆到另一行。 */
.pacing-range {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.pacing-current {
  margin: 0;
  font-size: 12px;
  color: #71819a;
  line-height: 1.5;
  min-width: 0;
}
.pacing-hint {
  margin: 6px 0 0;
  font-size: 12px;
  color: #71819a;
  line-height: 1.5;
}
.reply-pacing-settings > p.pacing-error {
  margin: 6px 0 0;
  font-size: 12px;
}
.pacing-error {
  color: #c45656;
}
</style>
