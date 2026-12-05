<script setup lang="ts">
import type { KnowledgeJob } from '@/shared/contracts/knowledge'
import { readUiPreference } from '@/shared/platform/ui-preferences'
import { ref, watch } from 'vue'
import { createKnowledgeClient, openKnowledgeManager } from '@/modules/knowledge'
import AppActionButton from '@/shared/ui/AppActionButton.vue'
const props = defineProps<{
  storeId: string
  workspaceId: string
  showTask?: boolean
  catalogState?: 'pending' | 'imported'
  collectionOnly?: boolean
  requireSavedProducts?: boolean
}>()
const emit = defineEmits<{ 'open-products': [] }>()
const liveJob = ref<KnowledgeJob>()
const completed = ref(false)
const existing = ref(false)
const checking = ref(false)
const readCount = ref(0)
const error = ref('')
watch(
  () =>
    [
      props.workspaceId,
      props.storeId,
      props.showTask,
      props.catalogState,
      props.collectionOnly,
      props.requireSavedProducts,
    ] as const,
  async ([workspaceId, storeId, showTask, catalogState], _, cleanup) => {
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    liveJob.value = undefined
    cleanup(() => {
      clearTimeout(timer)
      current = false
    })
    completed.value = false
    existing.value = !showTask && catalogState === 'imported'
    readCount.value = 0
    checking.value = false
    error.value = ''
    if (!storeId || !workspaceId || showTask) return
    checking.value = true
    async function refresh() {
      try {
        if (!catalogState && !props.requireSavedProducts)
          readCount.value =
            Number(
              readUiPreference(
                'onboarding-catalog-count:' + JSON.stringify([workspaceId, storeId]),
              ),
            ) || 0
        const client = createKnowledgeClient(workspaceId)
        // 读取与学习独立：读取页只恢复商品入库状态，不展示或续接学习任务。
        if (props.collectionOnly) {
          if (!catalogState) {
            const products = await client.query({
              type: 'products',
              page: { storeId, offset: 0, limit: 1 },
            })
            if (current)
              existing.value = products.items.some((item) => item.binding?.storeId === storeId)
          }
          return
        }
        let hasCompleted = false
        for (let offset = 0; current; offset += 100) {
          const page = await client.query({ type: 'jobs', page: { storeId, offset, limit: 100 } })
          if (!current) return
          const learning = page.items.filter(
            (job) => job.storeId === storeId && job.kind === 'learn',
          )
          const active = learning.find((job) => job.status === 'running' || job.status === 'queued')
          if (active) {
            liveJob.value = active
            timer = setTimeout(refresh, 1500)
            return
          }
          if (learning.some((job) => job.status === 'succeeded')) hasCompleted = true
          if (!page.items.length || offset + page.items.length >= page.total) break
        }
        liveJob.value = undefined
        completed.value = hasCompleted
        if (hasCompleted) return
        if (!catalogState && current) {
          const products = await client.query({
            type: 'products',
            page: { storeId, offset: 0, limit: 1 },
          })
          if (current)
            existing.value = products.items.some((item) => item.binding?.storeId === storeId)
        }
      } catch {
        if (current && liveJob.value) timer = setTimeout(refresh, 3000)
      } finally {
        if (current) checking.value = false
      }
    }
    await refresh()
  },
  { immediate: true },
)
async function openProducts() {
  if (props.collectionOnly) {
    emit('open-products')
    return
  }
  try {
    await openKnowledgeManager(props.storeId, { tab: 'products' })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}
</script>
<template>
  <p v-if="checking" role="status">正在查看商品进度…</p>
  <section v-else-if="liveJob" class="result">
    <h2>{{ liveJob.status === 'queued' ? '等待学习' : '学习进行中' }}</h2>
    <progress
      :value="liveJob.progress.total ? liveJob.progress.completed : undefined"
      :max="liveJob.progress.total || 1"
      aria-label="商品学习进度"
    />
    <p>{{ liveJob.progress.completed }} / {{ liveJob.progress.total ?? '—' }} 资料步数</p>
    <div class="actions">
      <AppActionButton @click="openProducts">前往知识库</AppActionButton><slot name="continue" />
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
  <section
    v-else-if="completed || existing || readCount || !$slots.default"
    :class="{ result: completed || existing || readCount }"
  >
    <div v-if="completed || existing || readCount" class="catalog-ring" aria-hidden="true">
      <svg viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="44" />
        <circle class="arc" cx="50" cy="50" r="44" pathLength="1" stroke-dasharray="1" />
      </svg>
      <span class="check">✓</span>
    </div>
    <h2>{{ collectionOnly ? '读取商品' : '导入商品与学习' }}</h2>
    <p v-if="completed">已完成初次学习，请到知识库训练商品。</p>
    <p v-else-if="existing">商品资料已入库，可在知识库选择商品学习。</p>
    <p v-else-if="readCount">已读取 {{ readCount }} 件商品，可前往知识库继续导入。</p>
    <div class="actions">
      <AppActionButton @click="openProducts">{{
        collectionOnly
          ? '前往商品学习页'
          : completed || existing || readCount
            ? '前往知识库'
            : '导入商品与学习'
      }}</AppActionButton>
      <slot v-if="completed || existing || readCount" name="continue" />
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
  <slot v-else />
</template>

<style scoped src="./catalog-ring.css"></style>
<style scoped>
.result {
  min-height: min(62vh, 560px);
  box-sizing: border-box;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 14px;
  padding: 28px 20px;
  text-align: center;
  background: white;
  border: 1px solid #dbe4f5;
  border-radius: 12px;
}
.result h2,
.result p {
  margin: 0;
}
.result p {
  color: #566781;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
}
.check {
  color: #486cf0;
  font-size: 56px;
  line-height: 1;
}
@media (prefers-reduced-motion: no-preference) {
  .result .arc {
    animation: fill-ring 0.5s ease-out both;
  }
  .check {
    animation: reveal-check 0.18s 0.5s ease-out both;
  }
}
@keyframes fill-ring {
  from {
    stroke-dashoffset: 1;
  }
  to {
    stroke-dashoffset: 0;
  }
}
@keyframes reveal-check {
  from {
    opacity: 0;
    transform: scale(0.85);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}
</style>
