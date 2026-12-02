<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useReceptionDraftCache } from '../draft-cache'
import { useRuntimeStore } from '@/shared/state/runtime'
import {
  SHOP_RECEPTION_KEYWORDS_SCREEN,
  type ShopReceptionKeywords,
} from '@/shared/contracts/backend'
import type { ReceptionHandoff } from '../setup'

const props = defineProps<{ storeId: string; deferred?: ReceptionHandoff | null }>()
const emit = defineEmits<{ update: [value: ReceptionHandoff]; busy: [value: boolean] }>()
const runtime = useRuntimeStore()
const cache = useReceptionDraftCache()
const workspace = runtime.snapshot.workspaceId
const id = props.storeId
const key = 'shop-keywords'
const cached = cache.getSettings(workspace, id, key)?.shopKeywords
const fields = [
  {
    kind: 'keywords',
    toggle: 'handoffEnabled',
    title: '转人工关键词',
    hint: '买家发出后转人工处理',
  },
  {
    kind: 'manualKeywords',
    toggle: 'manualEnabled',
    title: '客服接管关键词',
    hint: '客服发出后暂停当前会话 AI',
  },
] as const
const stored = computed(() => runtime.snapshot.receptionKeywordsByStore?.[props.storeId])
const form = ref({ keywords: '', manualKeywords: '', handoffEnabled: true, manualEnabled: true })
const baseline = ref<ShopReceptionKeywords>()
const pending = ref(false)
const error = ref('')
let active = true
onBeforeUnmount(() => {
  if (!props.deferred && baseline.value) {
    const next = nextValue()
    cache.putSettings(
      workspace,
      id,
      key,
      equal(next, baseline.value)
        ? {}
        : { shopKeywords: { draft: next, expected: baseline.value } },
    )
  }
  active = false
  if (pending.value) emit('busy', false)
})
function load(value: ShopReceptionKeywords | undefined) {
  if (!value) return
  baseline.value = {
    ...value,
    keywords: [...value.keywords],
    manualKeywords: [...value.manualKeywords],
  }
  form.value = {
    ...value,
    keywords: value.keywords.join('\n'),
    manualKeywords: value.manualKeywords.join('\n'),
  }
  error.value = ''
}
function lines(text: string) {
  return [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ]
}
function nextValue() {
  return {
    handoffEnabled: form.value.handoffEnabled,
    keywords: lines(form.value.keywords),
    manualEnabled: form.value.manualEnabled,
    manualKeywords: lines(form.value.manualKeywords),
  }
}
function equal(a?: ShopReceptionKeywords, b?: ShopReceptionKeywords) {
  return (
    !!a &&
    !!b &&
    a.handoffEnabled === b.handoffEnabled &&
    a.manualEnabled === b.manualEnabled &&
    JSON.stringify(a.keywords) === JSON.stringify(b.keywords) &&
    JSON.stringify(a.manualKeywords) === JSON.stringify(b.manualKeywords)
  )
}
watch(
  () => props.deferred?.local,
  (v) => {
    if (v && !equal(nextValue(), v)) load(v)
  },
  { immediate: true },
)
watch(
  stored,
  (v) => {
    if (props.deferred?.local) {
      if (!baseline.value) load(props.deferred.local)
      return
    }
    if (!pending.value && (!baseline.value || equal(nextValue(), baseline.value))) load(v)
  },
  { immediate: true },
)
function updateDraft() {
  const next = nextValue()
  if (props.deferred) emit('update', { inherited: false, keywords: next.keywords, local: next })
}
if (!props.deferred && cached) {
  load(cached.draft)
  baseline.value = cached.expected
}
function toggleKeyword() {
  updateDraft()
  void save()
}
let queued: ShopReceptionKeywords | undefined
async function save() {
  if (props.deferred || !baseline.value) return
  queued = nextValue()
  if (pending.value) return
  pending.value = true
  emit('busy', true)
  error.value = ''
  try {
    while (active && queued && baseline.value) {
      const next = queued
      queued = undefined
      if (equal(next, baseline.value)) continue
      const result = await runtime.run({
        action: 'save-config',
        screenId: SHOP_RECEPTION_KEYWORDS_SCREEN,
        storeId: id,
        values: {
          expected: {
            ...baseline.value,
            keywords: [...baseline.value.keywords],
            manualKeywords: [...baseline.value.manualKeywords],
          },
          next,
        },
      })
      if (!active || workspace !== runtime.snapshot.workspaceId || id !== props.storeId) return
      if (result.status !== 'ok' || !equal(stored.value, next))
        throw Error('保存后回读不一致，请重新载入确认')
      baseline.value = next
      if (equal(nextValue(), next)) load(next)
      ElMessage.success('保存成功')
    }
  } catch (cause) {
    queued = undefined
    if (active) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (active) {
      pending.value = false
      emit('busy', false)
    }
  }
}
</script>
<template>
  <section class="shop-keyword-fields">
    <div v-for="field in fields" :key="field.kind" class="shop-keyword-card">
      <header>
        <div>
          <strong>{{ field.title }}</strong
          ><small>{{ field.hint }}</small>
        </div>
        <el-switch
          v-model="form[field.toggle]"
          :disabled="!baseline || !runtime.available"
          :class="field.kind === 'keywords' ? 'keyword-switch-handoff' : 'keyword-switch-manual'"
          :aria-label="'启用本店' + field.title"
          @change="toggleKeyword"
        />
      </header>
      <el-input
        v-model="form[field.kind]"
        :disabled="!baseline || !runtime.available"
        type="textarea"
        :rows="3"
        :aria-label="field.title"
        placeholder="每行一个关键词"
        @input="updateDraft"
        @blur="save"
      />
    </div>
    <p v-if="error" role="alert">
      {{ error }} <el-button size="small" @click="load(stored)">重新载入</el-button>
    </p>
    <p v-if="deferred" class="reception-deferred">导入的关键词将在最后一步保存到本店。</p>
  </section>
</template>
<style scoped>
.shop-keyword-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
@container shop-guide (max-width: 580px) {
  .shop-keyword-fields {
    grid-template-columns: 1fr;
  }
}
.shop-keyword-card {
  border: 1px solid #e3e8ef;
  border-radius: 8px;
  background: #fafbfd;
  padding: 12px;
}
.shop-keyword-card header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
}
.shop-keyword-card small {
  display: block;
  color: #71819a;
  margin-top: 4px;
}
.shop-keyword-fields p {
  grid-column: 1/-1;
  margin: 0;
}
</style>
