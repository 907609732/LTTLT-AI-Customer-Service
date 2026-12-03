<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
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
const closeButton = ref<HTMLButtonElement>()
let opener: HTMLElement | undefined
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
async function open(event: MouseEvent) {
  const target = event.currentTarget
  if (!image.value) await loadImage()
  if (!image.value) return
  opener = target instanceof HTMLElement ? target : undefined
  previewOpen.value = true
  await nextTick()
  closeButton.value?.focus({ preventScroll: true })
}
async function close() {
  previewOpen.value = false
  const target = opener
  opener = undefined
  await nextTick()
  if (target?.isConnected) target.focus({ preventScroll: true })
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
  <div
    v-if="previewOpen && image"
    class="source-image-preview-backdrop"
    @click.self="close"
  >
    <section
      class="source-image-preview"
      role="dialog"
      aria-modal="true"
      aria-label="来源图片预览"
      @keydown.esc.stop.prevent="close"
    >
      <header>
        <p>{{ label || '资料图片' }} · {{ locator ? sourceFileLabel(locator) : '只读预览' }}</p>
        <button ref="closeButton" type="button" @click="close">关闭图片</button>
      </header>
      <div class="source-image-preview-body" tabindex="0" aria-label="图片滚动区域">
        <img :src="image" alt="来源资料原图或页面分块" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.source-image-preview-backdrop {
  position: fixed;
  inset: var(--titlebar-height, 52px) 0 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: #0f17244d;
}
.source-image-preview {
  display: flex;
  flex-direction: column;
  width: min(100%, 850px);
  max-height: 100%;
  min-height: 0;
  overflow: hidden;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 25px 80px #0f17244d;
}
.source-image-preview header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid #dcdfe6;
}
.source-image-preview header p {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}
.source-image-preview header button {
  flex: none;
}
.source-image-preview-body {
  min-height: 0;
  overflow: auto;
  padding: 12px 16px;
}
.source-image-preview-body img {
  display: block;
  max-width: 100%;
  height: auto;
  margin: auto;
}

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
