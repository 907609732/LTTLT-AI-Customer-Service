<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, Link, Picture } from '@element-plus/icons-vue'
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
  detail = ref<LibraryAsset>()
const saveError = ref('')
const saving = ref(false)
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
function fileFormat(mimeType: string) {
  const subtype = mimeType.split('/')[1]
  if (subtype === 'quicktime') return 'MOV'
  return subtype?.toUpperCase() || '文件'
}

function referenceLabel(use: string) {
  const image = /^平台商品图片学习资料：(carousel|detail|sku):(\d+):(.*)$/.exec(use)
  if (!image) return use
  const group = image[1] === 'carousel' ? '轮播图' : image[1] === 'detail' ? '详情图' : '规格图'
  return [group, `第 ${image[2]} 张`, image[3]].filter(Boolean).join(' · ')
}

function inspect(item: LibraryAsset) {
  saveError.value = ''
  detail.value = item
}

async function saveDetail() {
  const item = detail.value
  if (!item || saving.value) return
  saving.value = true
  saveError.value = ''
  try {
    await client.value.exportMedia(item.id)
  } catch (cause) {
    if (detail.value === item) saveError.value = String(cause)
  } finally {
    saving.value = false
  }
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
    <el-dialog
      :model-value="!!detail"
      class="media-detail-dialog"
      title="素材详情"
      width="min(960px, calc(100vw - 32px))"
      align-center
      append-to-body
      @update:model-value="detail = undefined"
    >
      <div v-if="detail" :key="detail.id" class="media-detail">
        <div class="detail-preview">
          <img v-if="previews[detail.id]" :src="previews[detail.id]" :alt="detail.name" />
          <div v-else class="preview-placeholder">
            <el-icon :size="30" aria-hidden="true"><Picture /></el-icon>
            <span>{{
              detail.mimeType.startsWith('video/') ? '视频可另存后播放' : '暂无预览'
            }}</span>
          </div>
        </div>
        <div class="detail-sidebar">
          <div class="detail-info">
            <h3>{{ detail.name }}</h3>
            <p class="detail-meta">
              <span class="detail-format">{{ fileFormat(detail.mimeType) }}</span>
              <span>{{ Math.ceil(detail.size / 1024) }} KB</span>
            </p>
            <section class="detail-references" aria-label="引用记录">
              <h4>
                引用记录 <span>{{ detail.uses.length }}</span>
              </h4>
              <ul v-if="detail.uses.length">
                <li v-for="(use, index) in detail.uses" :key="index">
                  <el-icon aria-hidden="true"><Link /></el-icon>
                  <span>{{ referenceLabel(use) }}</span>
                </li>
              </ul>
              <p v-else>暂未被引用</p>
            </section>
          </div>
          <footer class="detail-actions">
            <el-alert v-if="saveError" :title="saveError" type="error" :closable="false" />
            <el-button type="primary" :icon="Download" :loading="saving" @click="saveDetail">
              另存为
            </el-button>
          </footer>
        </div>
      </div>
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
:global(.media-detail-dialog) {
  --el-dialog-padding-primary: 0px;
  overflow: hidden;
  border-radius: 16px;
}
:global(.media-detail-dialog .el-dialog__header) {
  padding: 17px 56px 17px 22px;
  border-bottom: 1px solid #e3e9f2;
}
:global(.media-detail-dialog .el-dialog__title) {
  color: #18253b;
  font-weight: 650;
}
:global(.media-detail-dialog .el-dialog__headerbtn) {
  top: 0;
  right: 5px;
}
.media-detail {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(270px, 34%);
  height: min(540px, calc(100vh - 128px));
  background: #fff;
  color: #18253b;
}
.detail-preview {
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  min-height: 0;
  place-items: center;
  padding: clamp(12px, 2vw, 24px);
  background: #edf2f8;
}
.detail-preview img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 6px;
  box-shadow: 0 2px 12px #18253b18;
}
.preview-placeholder {
  display: grid;
  justify-items: center;
  gap: 10px;
  color: #536983;
}
.detail-sidebar {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  border-left: 1px solid #e3e9f2;
}
.detail-info {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 22px;
}
.detail-info h3 {
  margin: 0;
  font-size: 18px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.detail-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 10px 0 0;
  color: #536983;
  font-size: 13px;
}
.detail-format {
  padding: 2px 7px;
  border-radius: 5px;
  background: #eaf2ff;
  color: #24568e;
  font-weight: 600;
}
.detail-references {
  margin-top: 22px;
  padding-top: 18px;
  border-top: 1px solid #e3e9f2;
}
.detail-references h4 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 14px;
}
.detail-references h4 span {
  color: #536983;
  font-variant-numeric: tabular-nums;
}
.detail-references ul {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.detail-references li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 6px;
  background: #f4f7fb;
  color: #354c69;
  overflow-wrap: anywhere;
}
.detail-references li .el-icon {
  flex: none;
  align-self: start;
  margin-top: 3px;
}
.detail-references p {
  margin: 0;
  color: #536983;
}
.detail-actions {
  display: grid;
  gap: 10px;
  padding: 14px 22px;
  border-top: 1px solid #e3e9f2;
}
.detail-actions .el-button {
  justify-self: end;
}
@media (max-width: 700px) {
  .media-detail {
    grid-template-columns: 1fr;
    grid-template-rows: min(36vh, 300px) minmax(0, 1fr);
  }
  .detail-sidebar {
    border-top: 1px solid #e3e9f2;
    border-left: 0;
  }
  .detail-info {
    padding: 14px 18px;
  }
  .detail-actions {
    padding: 10px 18px;
  }
}
.load-more {
  display: flex;
  justify-content: center;
  padding: 16px 0 0;
}
</style>
