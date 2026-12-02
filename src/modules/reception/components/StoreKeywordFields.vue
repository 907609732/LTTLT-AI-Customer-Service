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

import HandoffKeywordDialog from './HandoffKeywordDialog.vue'
import { activeHandoffWords, groupsForKeywords, type HandoffGroup } from '@/shared/handoff-groups'

function copyGroups(groups: HandoffGroup[]) {
  return groups.map((group) => ({ ...group, words: [...group.words] }))
}
const libraryOpen = ref(false)
const keywordGroups = ref<HandoffGroup[]>()
const props = defineProps<{ storeId: string; deferred?: ReceptionHandoff | null }>()
const emit = defineEmits<{ update: [value: ReceptionHandoff]; busy: [value: boolean] }>()
const runtime = useRuntimeStore()
const cache = useReceptionDraftCache()
const workspace = runtime.snapshot.workspaceId
const id = props.storeId
const key = 'shop-keywords'
const cached = cache.getSettings(workspace, id, key)?.shopKeywords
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
  keywordGroups.value = value.keywordGroups ? copyGroups(value.keywordGroups) : undefined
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
function nextValue(): ShopReceptionKeywords {
  return {
    handoffEnabled: form.value.handoffEnabled,
    keywords: lines(form.value.keywords),
    ...(keywordGroups.value ? { keywordGroups: copyGroups(keywordGroups.value) } : {}),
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
    JSON.stringify(a.keywordGroups) === JSON.stringify(b.keywordGroups) &&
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
  [stored, libraryOpen],
  ([v]) => {
    if (props.deferred?.local) {
      if (!baseline.value) load(props.deferred.local)
      return
    }
    if (
      !libraryOpen.value &&
      !pending.value &&
      (!baseline.value || equal(nextValue(), baseline.value))
    )
      load(v)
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
            // Copy nested group data before crossing the Electron IPC boundary.
            ...baseline.value,
            ...(baseline.value.keywordGroups
              ? { keywordGroups: copyGroups(baseline.value.keywordGroups) }
              : {}),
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
const dialogGroups = computed(() => groupsForKeywords(nextValue()))
async function applyGroups(
  groups: HandoffGroup[],
  manualKeywords = lines(form.value.manualKeywords),
  manualEnabled = form.value.manualEnabled,
) {
  const before = nextValue()
  form.value.manualEnabled = manualEnabled
  form.value.manualKeywords = manualKeywords.join('\n')
  if (JSON.stringify(groups) !== JSON.stringify(dialogGroups.value)) keywordGroups.value = groups
  form.value.keywords = activeHandoffWords(groups).join('\n')
  updateDraft()
  await save()
  if (!error.value) libraryOpen.value = false
  else {
    form.value.manualEnabled = before.manualEnabled
    form.value.manualKeywords = before.manualKeywords.join('\n')
    keywordGroups.value = before.keywordGroups
    form.value.keywords = before.keywords.join('\n')
  }
}
function openLibrary() {
  error.value = ''
  libraryOpen.value = true
}
</script>
<template>
  <section class="shop-keyword-fields">
    <div class="shop-keyword-card">
      <header>
        <div><strong>买家转人工</strong><small>买家发出关键词时转人工处理</small></div>
        <el-switch
          v-model="form.handoffEnabled"
          :disabled="!baseline || !runtime.available"
          class="keyword-switch-handoff"
          aria-label="启用本店转人工关键词"
          @change="toggleKeyword"
        />
      </header>
      <el-button
        class="library-entry"
        :disabled="!baseline || !runtime.available || pending"
        @click="openLibrary"
        >转人工关键词 <span aria-hidden="true">›</span></el-button
      >
    </div>
    <HandoffKeywordDialog
      v-if="baseline"
      v-model="libraryOpen"
      :groups="dialogGroups"
      :manual-keywords="lines(form.manualKeywords)"
      :manual-enabled="form.manualEnabled"
      :enabled="form.handoffEnabled"
      :busy="pending"
      :error="error"
      :deferred="!!deferred"
      @apply="applyGroups"
    />
    <p v-if="error && !libraryOpen" role="alert">
      {{ error }} <el-button size="small" @click="load(stored)">重新载入</el-button>
    </p>
    <p v-if="deferred" class="reception-deferred">导入的关键词将在最后一步保存到本店。</p>
  </section>
</template>
<style scoped>
.library-entry {
  color: #3455bc;
  font-weight: 650;
  height: 38px;
}
.library-entry span {
  margin-left: 8px;
}
.shop-keyword-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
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
