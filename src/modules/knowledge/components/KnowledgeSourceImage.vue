<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { sourceFileLabel } from '@/shared/knowledge/source-locator-label'
import type { KnowledgeSourceLocator } from '@/shared/contracts/knowledge'
const props = defineProps<{
  assetId: string
  load: (id: string) => Promise<string>
  label?: string
  locator?: KnowledgeSourceLocator
  inline?: boolean
}>()
const image = ref(''),
  error = ref('')
const loading = ref(false)
const previewOpen = ref(false)
let loadSerial = 0
async function loadImage() {
  const serial = ++loadSerial
  loading.value = true
  error.value = ''
  try {
    const next = await props.load(props.assetId)
    if (serial === loadSerial) image.value = next
  } catch (cause) {
    if (serial === loadSerial) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (serial === loadSerial) loading.value = false
  }
}
async function open() {
  if (!image.value) await loadImage()
  if (image.value) previewOpen.value = true
}
function imageFailed() {
  image.value = ''
  error.value = '图片无法显示，请重新读取'
}
// 内联预览只通过模块传入的受限资产服务读取；切换来源或卸载后丢弃迟到图片。
watch(
  () => [props.assetId, props.load, props.inline],
  () => {
    loadSerial++
    image.value = ''
    error.value = ''
    loading.value = false
    previewOpen.value = false
    if (props.inline) void loadImage()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  loadSerial++
})
</script>
<template>
  <div v-if="inline" class="knowledge-inline-image">
    <button
      v-if="image"
      type="button"
      class="inline-image-button"
      :aria-label="`放大${label || '资料图片'}`"
      @click="open"
    >
      <img :src="image" :alt="label || '来源资料图片'" @error="imageFailed" />
      <span>点击放大</span>
    </button>
    <p v-else-if="loading" role="status">正在读取图片…</p>
    <template v-else>
      <p role="alert">{{ error || '图片暂不可用' }}</p>
      <button type="button" @click="loadImage">重新读取图片</button>
    </template>
  </div>
  <template v-else>
    <button type="button" :disabled="loading" @click="open">查看资料图片</button
    ><span v-if="error">{{ error }}</span>
  </template>
  <div v-if="previewOpen && image" class="knowledge-modal-backdrop">
    <section class="knowledge-modal" role="dialog" aria-label="来源图片预览">
      <p>{{ label || '资料图片' }} · {{ locator ? sourceFileLabel(locator) : '只读预览' }}</p>
      <img :src="image" alt="来源资料原图或页面分块" style="max-width: 100%; height: auto" />
      <footer><button type="button" @click="previewOpen = false">关闭图片</button></footer>
    </section>
  </div>
</template>

<style scoped>
.knowledge-inline-image {
  min-width: 0;
}
.inline-image-button {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  padding: 8px;
  background: #f5f7fb;
  border: 1px solid #e0e7f2;
  border-radius: 8px;
  cursor: zoom-in;
}
.inline-image-button img {
  display: block;
  width: 100%;
  height: 190px;
  object-fit: contain;
}
.inline-image-button span {
  margin-top: 6px;
  color: #62728b;
  font-size: 12px;
}
</style>
