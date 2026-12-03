<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue'
import type { LibraryAsset } from '@/shared/contracts/knowledge-client'
import { createKnowledgeClient } from '../manager-service'
import type { SetupFaqFields } from '../setup-faq-drafts'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'

const props = defineProps<{ draft: SetupFaqFields; workspace: string }>()
const client = createKnowledgeClient(props.workspace)
const choices = ref<LibraryAsset[]>()
const busy = ref(false)
const error = ref('')
let mounted = true
onBeforeUnmount(() => {
  mounted = false
})
async function choose(importFirst = false) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (importFirst) await client.importMedia()
    if (!mounted) return
    const assets = await client.library()
    if (mounted) choices.value = assets.filter((asset) => asset.mimeType.startsWith('image/'))
  } catch (e) {
    if (mounted) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="faq-fields">
    <label
      >相似问法<el-input
        v-model="draft.keywords"
        type="textarea"
        :rows="2"
        placeholder="每行填写一种问法"
        :aria-label="draft.question + '的相似问法'"
    /></label>
    <details>
      <summary>更多问答设置</summary>
      <label>问题<el-input v-model="draft.question" maxlength="4000" aria-label="问题" /></label>
      <label
        >问题分类<el-input v-model="draft.category" maxlength="200" aria-label="问题分类"
      /></label>
      <el-checkbox v-model="draft.matchEnabled">参与匹配</el-checkbox>
      <div v-for="(id, index) in draft.answerImageIds" :key="id">
        <KnowledgeThumbnail :asset-id="id" :load="client.asset" />
        <el-button @click="draft.answerImageIds.splice(index, 1)">移除图片</el-button>
      </div>
      <div>
        <el-button :disabled="busy" @click="choices ? (choices = undefined) : choose()"
          >选择回复图片</el-button
        >
      </div>
      <div v-if="choices">
        <el-button :disabled="busy" @click="choose(true)">从电脑导入</el-button>
        <span v-if="!choices.length">素材库暂无图片</span>
        <el-button
          v-for="asset in choices"
          :key="asset.id"
          :disabled="draft.answerImageIds.includes(asset.id) || draft.answerImageIds.length >= 20"
          @click="draft.answerImageIds.push(asset.id)"
          >{{ asset.name }}</el-button
        >
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
    </details>
  </div>
</template>
<style scoped>
.faq-fields {
  min-width: 0;
  margin-top: 10px;
}
label {
  display: grid;
  gap: 5px;
  font-size: 14px;
}
details {
  margin-top: 8px;
}
summary {
  cursor: pointer;
  color: #506388;
  font-size: 13px;
}
details label,
details button {
  margin-top: 8px;
}
</style>
