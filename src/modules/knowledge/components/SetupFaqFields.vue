<script setup lang="ts">
import { computed, ref } from 'vue'
import { parseSetupFaqKeywords } from '../setup-faq-drafts'

defineProps<{ question: string }>()
const keywordText = defineModel<string>('keywords', { required: true })
const input = ref('')
const keywords = computed(() => parseSetupFaqKeywords(keywordText.value))
const candidate = computed(() => input.value.trim())
const atLimit = computed(() => keywords.value.length >= 100)
const canAdd = computed(
  () => candidate.value.length > 0 && !atLimit.value && !keywords.value.includes(candidate.value),
)

function addKeyword(event?: KeyboardEvent) {
  if (event?.isComposing || event?.keyCode === 229) return
  event?.preventDefault()
  if (!canAdd.value) return
  keywordText.value = [...keywords.value, candidate.value].join('\n')
  input.value = ''
}

function removeKeyword(keyword: string) {
  keywordText.value = keywords.value.filter((item) => item !== keyword).join('\n')
}
</script>

<template>
  <div class="faq-fields">
    <span class="faq-fields-label">相似问法（{{ keywords.length }}）</span>
    <div class="faq-editor">
      <ul v-if="keywords.length" class="faq-keywords">
        <li v-for="keyword in keywords" :key="keyword" class="faq-keyword">
          <span>{{ keyword }}</span>
          <button
            type="button"
            class="faq-keyword-remove"
            :aria-label="'移除问法：' + keyword"
            @click="removeKeyword(keyword)"
          >
            <span aria-hidden="true">×</span>
          </button>
        </li>
      </ul>
      <div class="faq-keyword-input">
        <el-input
          v-model="input"
          maxlength="200"
          :disabled="atLimit"
          :placeholder="atLimit ? '相似问法最多 100 条' : '输入一种问法，按回车添加'"
          :aria-label="question + '的相似问法'"
          @keydown.enter="addKeyword"
        />
        <el-button :disabled="!canAdd" aria-label="添加相似问法" @click="addKeyword()"
          >添加</el-button
        >
      </div>
    </div>
  </div>
</template>

<style scoped>
.faq-fields {
  display: grid;
  gap: 8px;
  min-width: 0;
  margin-top: 10px;
}
.faq-editor {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.faq-fields-label {
  font-size: 14px;
}
.faq-keywords {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.faq-keyword {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 4px 2px 10px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.faq-keyword-remove {
  flex: 0 0 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--el-text-color-regular);
  font: inherit;
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
}
.faq-keyword-remove:hover,
.faq-keyword-remove:focus-visible {
  background: var(--el-fill-color-dark);
  color: var(--el-text-color-primary);
}
.faq-keyword-input {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}
</style>
