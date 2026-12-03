<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import shortTakeoverPhrases from '../../../../vendor/lingtu-runtime/desk-v1/src/shared/manual-takeover-short-phrases.json'
import { factoryHandoffGroups, type HandoffGroup } from '@/shared/handoff-groups'

const props = defineProps<{
  modelValue: boolean
  manualKeywords: string[]
  manualEnabled: boolean
  groups: HandoffGroup[]
  busy: boolean
  enabled: boolean
  error: string
  deferred: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  apply: [HandoffGroup[], string[], boolean]
}>()
const rows = ref<Array<{ key: number; input: string; group: HandoffGroup }>>([])
const problem = ref('')
const manualWords = ref<string[]>([])
const manualOn = ref(false)
const manualInput = ref('')
const suggestions = [
  ...shortTakeoverPhrases,
  '我来帮您细看一下',
  '这边我替您再核一遍',
  '这个细节我帮您跟一下',
]
function addManual(text: string) {
  const word = text.trim()
  if (!word) return true
  if (manualWords.value.includes(word) || manualWords.value.length >= 100 || word.length > 30) {
    problem.value = manualWords.value.includes(word)
      ? '这个接管词已经添加。'
      : '最多可设置 100 个接管词，每个最多 30 字。'
    return false
  }
  manualWords.value.push(word)
  if (text === manualInput.value) manualInput.value = ''
  problem.value = ''
  return true
}
let seq = 0
function replace(groups: HandoffGroup[]) {
  rows.value = groups.map((group) => ({
    key: seq++,
    input: '',
    group: { ...group, words: [...group.words] },
  }))
  problem.value = ''
}
watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      replace(props.groups)
      manualWords.value = [...props.manualKeywords]
      manualOn.value = props.manualEnabled
      manualInput.value = ''
    }
  },
)
const count = computed(
  () => new Set(rows.value.filter((r) => r.group.enabled).flatMap((r) => r.group.words)).size,
)
function addWord(row: (typeof rows.value)[number]) {
  const word = row.input.trim()
  if (!word) return true
  if (word.length > 30 || row.group.words.includes(word)) {
    problem.value = word.length > 30 ? '每个关键词最多 30 个字。' : '这个词已在本组中。'
    return false
  }
  row.group.words.push(word)
  row.input = ''
  problem.value = ''
  return true
}
function apply() {
  for (const row of rows.value) {
    if (!addWord(row)) return
    if (!row.group.name.trim()) {
      problem.value = '请填写分组名称。'
      return
    }
  }
  if (!addManual(manualInput.value)) return
  emit(
    'apply',
    rows.value.map(({ group }) => ({
      ...group,
      name: group.name.trim(),
      words: [...group.words],
      reply: group.reply.trim(),
    })),
    [...manualWords.value],
    manualOn.value,
  )
}
</script>
<template>
  <el-dialog
    :model-value="modelValue"
    title="转人工关键词库"
    width="min(760px, 94vw)"
    align-center
    append-to-body
    class="handoff-library"
    modal-class="handoff-library-overlay"
    :z-index="6100"
    :close-on-click-modal="false"
    :close-on-press-escape="!busy"
    :show-close="!busy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <fieldset :disabled="busy" class="library-body">
      <section v-for="row in rows" :key="row.key" class="word-group">
        <header>
          <input
            v-model="row.group.enabled"
            type="checkbox"
            :aria-label="'启用' + row.group.name"
          />
          <input v-model="row.group.name" class="group-name" aria-label="分组名称" maxlength="40" />
          <small>{{ row.group.words.length }} 个词</small>
          <button type="button" class="delete" @click="rows.splice(rows.indexOf(row), 1)">
            删除分组
          </button>
        </header>
        <div class="tags">
          <span v-for="(word, index) in row.group.words" :key="word"
            >{{ word
            }}<button
              type="button"
              :aria-label="'删除关键词' + word"
              @click="row.group.words.splice(index, 1)"
            >
              ×
            </button></span
          >
        </div>
        <div class="add-row">
          <input
            v-model="row.input"
            placeholder="输入关键词，回车添加"
            :aria-label="'添加关键词到' + row.group.name"
            @keydown.enter.prevent="!$event.isComposing && addWord(row)"
          />
          <button type="button" @click="addWord(row)">添加关键词</button>
        </div>
        <label
          >命中时对买家说<textarea
            v-model="row.group.reply"
            rows="2"
            maxlength="500"
            placeholder="填写转人工时的回复"
          />
        </label>
      </section>
      <button
        type="button"
        class="add-group"
        @click="
          rows.push({
            key: seq++,
            input: '',
            group: { name: '新分组', enabled: true, words: [], reply: '' },
          })
        "
      >
        ＋ 添加分组
      </button>
      <section class="word-group manual-group">
        <header>
          <h3>客服接管关键词</h3>
          <el-switch v-model="manualOn" :disabled="busy" aria-label="启用客服接管关键词" />
        </header>
        <p>客服发出接管短语后，AI 暂停回复当前会话。推荐的短词需单独发送。</p>
        <div v-if="manualWords.length" class="tags">
          <span v-for="(word, i) in manualWords" :key="word"
            >{{ word
            }}<button
              type="button"
              :aria-label="'移除接管词' + word"
              @click="manualWords.splice(i, 1)"
            >
              ×
            </button></span
          >
        </div>
        <div class="add-row">
          <input
            v-model="manualInput"
            aria-label="客服接管关键词"
            placeholder="输入本店常用的接管短语"
            maxlength="30"
            @keydown.enter.prevent="!$event.isComposing && addManual(manualInput)"
          />
          <button type="button" @click="addManual(manualInput)">添加短语</button>
        </div>
        <div class="manual-suggestions">
          <small>推荐短语</small>
          <button
            v-for="phrase in suggestions"
            :key="phrase"
            type="button"
            :disabled="manualWords.includes(phrase)"
            @click="addManual(phrase)"
          >
            {{ manualWords.includes(phrase) ? '✓' : '＋' }} {{ phrase }}
          </button>
        </div>
      </section>
    </fieldset>
    <template #footer>
      <p v-if="problem || error" role="alert">{{ problem || error }}</p>
      <div class="library-footer">
        <el-button :disabled="busy" @click="replace(factoryHandoffGroups())"
          >恢复默认转人工词表</el-button
        >
        <small>{{ enabled ? '买家转人工 · ' + count + ' 个词' : '本店转人工关键词已关闭' }}</small>
        <el-button :disabled="busy" @click="emit('update:modelValue', false)">取消</el-button>
        <el-button type="primary" :loading="busy" @click="apply">{{
          deferred ? '应用到草稿' : '保存'
        }}</el-button>
      </div>
    </template>
  </el-dialog>
</template>
<style scoped>
.manual-group {
  margin-top: 18px;
}
.manual-group header {
  justify-content: space-between;
}
.manual-group h3 {
  margin: 0;
  font-size: 16px;
}
.manual-group p {
  margin: 6px 0 12px;
  color: #52647a;
}
.manual-suggestions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
  margin-top: 12px;
}
.library-body .manual-suggestions button {
  border-radius: 16px;
  padding: 4px 9px;
  font-size: 13px;
  color: #3859a5;
}
.manual-suggestions button:disabled {
  opacity: 0.6;
  cursor: default;
}

:global(.el-dialog.handoff-library) {
  border-radius: 16px;
  padding: 20px;
  font-family: 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif;
}
:global(.handoff-library .el-dialog__title) {
  font-size: 20px;
  font-weight: 700;
  color: #202e45;
}
.library-body {
  font-size: 15px;
}
.library-footer :deep(.el-button) {
  font-weight: 600;
}

.library-body {
  border: 0;
  margin: 0;
  padding: 2px 6px 2px 2px;
  min-width: 0;
  max-height: min(62vh, 620px);
  overflow-y: auto;
}
.word-group {
  padding: 16px;
  border: 1px solid #dce2ec;
  border-radius: 14px;
  background: #f7f8fb;
  margin-bottom: 12px;
  color: #223047;
}
.word-group header,
.add-row,
.library-footer,
.tags {
  display: flex;
  align-items: center;
  gap: 8px;
}
.word-group small,
.library-footer small {
  white-space: nowrap;
  color: #516078;
}
.word-group input:not([type='checkbox']),
.word-group textarea {
  box-sizing: border-box;
  background: white;
  border: 1px solid #c9d2df;
  border-radius: 8px;
  color: inherit;
  padding: 8px 10px;
  font: inherit;
  min-width: 0;
}
.word-group input:not([type='checkbox']) {
  flex: 1;
}
.group-name {
  font-weight: 650 !important;
}
.word-group input[type='checkbox'] {
  width: 17px;
  height: 17px;
  accent-color: #4667ed;
}
.library-body button {
  cursor: pointer;
  font: inherit;
  color: #34455d;
  background: white;
  border: 1px solid #ccd5e2;
  border-radius: 8px;
  padding: 7px 10px;
}
.library-body .delete {
  color: #af3636;
}
.tags {
  flex-wrap: wrap;
  margin: 12px 0;
}
.tags span {
  display: inline-flex;
  align-items: center;
  background: #e9edf5;
  border-radius: 20px;
  padding: 4px 7px 4px 11px;
}
.library-body .tags button {
  background: none;
  border: none;
  padding: 1px 5px;
  font-size: 16px;
}
.word-group label {
  display: grid;
  gap: 6px;
  margin-top: 12px;
  font-weight: 600;
}
.word-group textarea {
  resize: vertical;
  font-weight: 400;
}
.library-body .add-group {
  width: 100%;
  color: #3454c8;
  border-style: dashed;
}
.library-footer {
  flex-wrap: wrap;
}
.library-footer small {
  margin-left: auto;
}
.library-footer :deep(.el-button) {
  margin-left: 0;
}
p[role='alert'] {
  color: #b03e32;
}
</style>
