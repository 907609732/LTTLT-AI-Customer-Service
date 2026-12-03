<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import type { LibraryAsset } from '@/shared/contracts/knowledge-client'
import { createKnowledgeClient } from '../manager-service'
const runtime = useRuntimeStore()
const client = computed(() => createKnowledgeClient(runtime.snapshot.workspaceId))
const batchSize = 12
const library = ref<HTMLElement>()
const sentinel = ref<HTMLElement>()
const rows = ref<LibraryAsset[]>([]),
  query = ref(''),
  limit = ref(batchSize),
  layout = ref('网格')
const mediaType = ref<'all' | 'image' | 'video'>('all')
const loading = ref(true)
const error = ref(''),
  busy = ref(false),
  detail = ref<LibraryAsset>(),
  photo = ref('')
const previews = ref<Record<string, string>>({})
const filtered = computed(() =>
  rows.value.filter(
    (item) =>
      (mediaType.value === 'all' || item.mimeType.startsWith(mediaType.value + '/')) &&
      item.name.toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
)
const visible = computed(() => filtered.value.slice(0, limit.value))
const hasMore = computed(() => limit.value < filtered.value.length)

function resetScroll() {
  limit.value = batchSize
  if (library.value) library.value.scrollTop = 0
}
watch([query, mediaType], resetScroll)

function loadMore() {
  if (hasMore.value) limit.value += batchSize
}

watch(
  [library, sentinel, limit],
  ([root, target], _, cleanup) => {
    if (!root || !target || !hasMore.value) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) loadMore()
      },
      { root, rootMargin: '0px 0px 180px 0px' },
    )
    observer.observe(target)
    cleanup(() => observer.disconnect())
  },
  { flush: 'post' },
)
let loadId = 0
async function refresh() {
  const id = ++loadId
  loading.value = true
  try {
    const data = await client.value.library()
    if (id === loadId) {
      rows.value = data
      resetScroll()
    }
  } catch (e) {
    if (id === loadId) error.value = String(e)
  } finally {
    if (id === loadId) loading.value = false
  }
}
const attemptedPreviews = new Set<string>()
watch(
  client,
  () => {
    rows.value = []
    previews.value = {}
    attemptedPreviews.clear()
    detail.value = undefined
    error.value = ''
    void refresh()
  },
  { immediate: true },
)
watch(
  visible,
  async (items, _, cleanup) => {
    let active = true
    cleanup(() => {
      active = false
    })
    for (const item of items) {
      if (!active) break
      if (
        attemptedPreviews.has(item.id) ||
        !item.mimeType.startsWith('image/') ||
        item.size > 20000000
      )
        continue
      try {
        const url = await client.value.asset(item.id)
        if (active) previews.value[item.id] = url
      } catch {
        /* Unsupported image formats retain their file label. */
      }
      if (active) attemptedPreviews.add(item.id)
    }
  },
  { immediate: true },
)
async function action(fn: () => Promise<unknown>, reload = false) {
  busy.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = String(e)
  } finally {
    if (reload) await refresh()
    busy.value = false
  }
}
function inspect(item: LibraryAsset) {
  detail.value = item
  photo.value = previews.value[item.id] || ''
}
</script>
<template>
  <section ref="library" class="library">
    <header>
      <h1>素材库</h1>
      <span>{{ rows.length }} 个素材 · 所有店铺共用</span>
    </header>
    <div class="tools">
      <el-button type="primary" :disabled="busy" @click="action(client.importMedia, true)"
        >上传图片 / 视频</el-button
      >
      <el-button :disabled="busy" @click="action(client.openMediaFolder)">打开素材文件夹</el-button>
      <el-button :disabled="busy" @click="action(refresh)">刷新</el-button>
    </div>
    <div class="filters">
      <el-radio-group v-model="mediaType" aria-label="素材类型">
        <el-radio-button label="all">全部</el-radio-button>
        <el-radio-button label="image">图片</el-radio-button>
        <el-radio-button label="video">视频</el-radio-button>
      </el-radio-group>
      <el-input v-model="query" clearable placeholder="搜索文件名" aria-label="搜索文件名" />
      <el-radio-group v-model="layout"
        ><el-radio-button label="网格" /><el-radio-button label="列表"
      /></el-radio-group>
    </div>
    <el-alert v-if="error" :title="error" type="error" />
    <div v-if="!error && !visible.length" class="empty">
      <strong>{{
        loading ? '正在读取素材…' : rows.length ? '没有匹配的素材' : '还没有素材'
      }}</strong>
      <p v-if="!loading && !rows.length">上传图片或视频后，可在知识库答案中引用。</p>
    </div>
    <div :class="['items', { list: layout === '列表' }]">
      <button v-for="item in visible" :key="item.id" @click="inspect(item)">
        <span class="cover">
          <img v-if="previews[item.id]" :src="previews[item.id]" alt="" />
          <span v-else class="file">{{
            item.mimeType.startsWith('video/') ? '视频' : '文件'
          }}</span>
          <span v-if="item.mimeType.startsWith('video/')" class="media-badge">视频</span>
        </span>
        <span class="card-info">
          <strong :title="item.name">{{ item.name }}</strong>
          <small>{{ item.uses.length ? item.uses.length + ' 处在用' : '未引用' }}</small>
        </span>
      </button>
    </div>
    <div v-if="hasMore" ref="sentinel" class="load-more">
      <el-button @click="loadMore">加载更多</el-button>
    </div>
    <el-dialog :model-value="!!detail" title="素材详情" @close="detail = undefined">
      <template v-if="detail"
        ><img
          v-if="photo || previews[detail.id]"
          class="preview"
          :src="photo || previews[detail.id]"
          alt="素材预览"
        />
        <h3>{{ detail.name }}</h3>
        <p>{{ detail.mimeType }} · {{ Math.ceil(detail.size / 1024) }} KB</p>
        <p>知识来源引用（{{ detail.uses.length }}）</p>
        <ul>
          <li v-for="(use, i) in detail.uses" :key="i">{{ use }}</li>
        </ul>
        <el-button :disabled="busy" @click="action(() => client.exportMedia(detail!.id))"
          >另存为</el-button
        ></template
      >
    </el-dialog>
  </section>
</template>
<style scoped>
.library {
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  padding: 22px clamp(16px, 3vw, 38px) 28px;
  overflow: auto;
  background: #f5f7fa;
  color: #18253b;
}
header,
.tools,
.filters {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
header {
  justify-content: space-between;
}
header h1 {
  margin: 0 0 12px;
  font-size: 23px;
}
header span {
  color: #58677c;
}
.tools,
.filters {
  margin-bottom: 16px;
}
.tools :deep(.el-button + .el-button) {
  margin-left: 0;
}
.filters {
  padding: 10px;
  border: 1px solid #e0e6ef;
  background: white;
  border-radius: 10px;
}
.filters .el-input {
  flex: 1;
  min-width: 155px;
}
.empty {
  padding: 38px 16px;
  border: 1px dashed #c9d4e4;
  border-radius: 12px;
  text-align: center;
  color: #52657f;
}
.items {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(155px, 1fr));
  gap: 14px;
}
.items button {
  display: grid;
  text-align: left;
  min-width: 0;
  overflow: hidden;
  background: white;
  border: 1px solid #dce4ee;
  border-radius: 12px;
  padding: 0;
  cursor: pointer;
  color: inherit;
}
.items button:hover {
  border-color: #5276dc;
}
.items button:focus-visible {
  outline: 2px solid #345ae8;
  outline-offset: 2px;
}
.cover {
  position: relative;
  display: block;
  aspect-ratio: 5 / 4;
  background: #e9eff8;
}
.cover img,
.file {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.file {
  display: grid;
  place-items: center;
  color: #52657f;
}
.media-badge {
  position: absolute;
  right: 8px;
  bottom: 8px;
  color: white;
  background: #1e2c45;
  border-radius: 5px;
  padding: 2px 5px;
}
.card-info {
  display: grid;
  gap: 6px;
  padding: 9px 11px 11px;
  min-width: 0;
}
.card-info strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.card-info small {
  justify-self: start;
  padding: 2px 7px;
  border-radius: 999px;
  background: #edf2fa;
  color: #415b81;
}
.list {
  grid-template-columns: 1fr;
  gap: 6px;
}
.list button {
  grid-template-columns: 62px 1fr;
  align-items: center;
}
.list .media-badge {
  display: none;
}
.preview {
  max-width: 100%;
  max-height: 46vh;
}
.load-more {
  display: flex;
  justify-content: center;
  padding: 16px 0 0;
}
</style>
