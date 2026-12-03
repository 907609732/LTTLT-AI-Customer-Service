<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { KnowledgeJob } from '@/shared/contracts/knowledge'
const props = defineProps<{ job?: Pick<KnowledgeJob, 'status' | 'checkpoint'> }>()
const deadline = computed(() => {
  const value = props.job?.checkpoint?.rateLimitRetryAt
  return props.job?.status === 'running' && typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined
})
const now = ref(Date.now())
watch(
  deadline,
  (value, _, cleanup) => {
    if (value === undefined) return
    now.value = Date.now()
    const timer = setInterval(() => {
      now.value = Date.now()
    }, 250)
    cleanup(() => clearInterval(timer))
  },
  { immediate: true },
)
const seconds = computed(() =>
  Math.max(0, Math.ceil(((deadline.value ?? now.value) - now.value) / 1000)),
)
</script>
<template>
  <div v-if="deadline !== undefined">
    <span role="timer">{{
      seconds ? `服务限流，${seconds} 秒后自动继续` : '服务限流，正在等待重新提交'
    }}</span>
    <slot />
  </div>
</template>
