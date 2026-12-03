<script setup lang="ts">
import { nextTick, ref, shallowRef } from 'vue'
import { ElImageViewer } from 'element-plus'
import 'element-plus/theme-chalk/el-image-viewer.css'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'

const props = defineProps<{
  items: { id: string; label: string }[]
  load(id: string): Promise<string>
}>()
const thumbnails = ref<InstanceType<typeof KnowledgeThumbnail>[]>([])
const preview = shallowRef<{
  urls: string[]
  labels: string[]
  start: number
  trigger: HTMLElement
}>()
const current = ref(0)
function open(id: string, trigger: HTMLElement) {
  // Template ref arrays do not guarantee DOM order. Use the card's source order.
  const loaded = new Map(thumbnails.value.map((item) => [item.$props.assetId, item.previewUrl]))
  const available = props.items.flatMap((item) => {
    const url = loaded.get(item.id)
    return url ? [{ ...item, url }] : []
  })
  const start = available.findIndex((item) => item.id === id)
  if (start < 0) return
  current.value = start
  preview.value = {
    urls: available.map((item) => item.url),
    labels: available.map((item) => item.label),
    start,
    trigger,
  }
}
async function close() {
  const trigger = preview.value?.trigger
  preview.value = undefined
  await nextTick()
  if (trigger?.isConnected) trigger.focus({ preventScroll: true })
}
</script>
<template>
  <KnowledgeThumbnail
    v-for="item in items"
    :key="item.id"
    ref="thumbnails"
    :asset-id="item.id"
    :load="load"
    :preview-label="item.label"
    @preview="open"
  />
  <ElImageViewer
    v-if="preview"
    :url-list="preview.urls"
    :initial-index="preview.start"
    teleported
    hide-on-click-modal
    @switch="current = $event"
    @close="close"
  >
    <span class="gallery-caption" aria-live="polite">
      {{ current + 1 }} / {{ preview.urls.length }}&emsp;{{ preview.labels[current] }}
    </span>
  </ElImageViewer>
</template>
<style scoped>
.gallery-caption {
  position: absolute;
  top: 18px;
  left: 50%;
  transform: translateX(-50%);
  max-width: min(76%, 72ch);
  padding: 5px 12px;
  border-radius: 12px;
  color: white;
  background: rgb(25 29 37 / 85%);
  font-size: 13px;
  text-align: center;
  overflow-wrap: anywhere;
  pointer-events: none;
}
</style>
