<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import type { LibraryAsset } from '@/shared/contracts/knowledge-client'
import { createKnowledgeClient } from '../manager-service'
const runtime = useRuntimeStore()
const client = computed(() => createKnowledgeClient(runtime.snapshot.workspaceId))
const rows = ref<LibraryAsset[]>([]),
  query = ref(''),
  page = ref(1),
  layout = ref('网格')
const error = ref(''),
  busy = ref(false),
  detail = ref<LibraryAsset>(),
  photo = ref('')
const previews = ref<Record<string, string>>({})
const filtered = computed(() =>
  rows.value.filter((r) => r.name.toLowerCase().includes(query.value.trim().toLowerCase())),
)
const visible = computed(() => filtered.value.slice((page.value - 1) * 12, page.value * 12))
watch(query, () => {
  page.value = 1
})
let loadId = 0
async function refresh() {
  const id = ++loadId
  try {
    const data = await client.value.library()
    if (id === loadId) {
      rows.value = data
      page.value = 1
    }
  } catch (e) {
    if (id === loadId) error.value = String(e)
  }
}
watch(
  client,
  () => {
    rows.value = []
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
    previews.value = {}
    for (const item of items) {
      if (!active) break
      if (!item.mimeType.startsWith('image/') || item.size > 20000000) continue
      try {
        const url = await client.value.asset(item.id)
        if (active) previews.value[item.id] = url
      } catch {
        /* Unsupported image formats retain their file label. */
      }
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
  <section class="library">
    <header>
      <h1>素材库</h1>
      <span>所有店铺共用 · {{ rows.length }} 个素材</span>
    </header>
    <div class="tools">
      <el-button type="primary" :disabled="busy" @click="action(client.importMedia, true)"
        >导入图片 / 视频</el-button
      >
      <el-button :disabled="busy" @click="action(client.openMediaFolder)">打开素材文件夹</el-button>
      <el-button :disabled="busy" @click="action(refresh)">刷新</el-button>
      <el-input v-model="query" clearable placeholder="搜索文件名" aria-label="搜索文件名" />
      <el-radio-group v-model="layout"
        ><el-radio-button label="网格" /><el-radio-button label="列表"
      /></el-radio-group>
    </div>
    <el-alert v-if="error" :title="error" type="error" />
    <p v-if="!visible.length">{{ query ? '没有匹配的素材' : '暂无素材' }}</p>
    <div :class="['items', { list: layout === '列表' }]">
      <button v-for="item in visible" :key="item.id" @click="inspect(item)">
        <img v-if="previews[item.id]" :src="previews[item.id]" alt="" /><span v-else class="file">{{
          item.mimeType.startsWith('video/') ? '视频' : '文件'
        }}</span>
        <strong :title="item.name">{{ item.name }}</strong
        ><small>{{ item.uses.length }} 处引用</small>
      </button>
    </div>
    <el-pagination
      v-if="filtered.length > 12"
      v-model:current-page="page"
      :page-size="12"
      :total="filtered.length"
      layout="prev, pager, next"
    />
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
  padding: 20px;
  overflow: auto;
}
.library header,
.tools {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.tools {
  margin-bottom: 18px;
}
.tools .el-input {
  max-width: 220px;
}
.items {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(155px, 1fr));
  gap: 12px;
}
.items button {
  display: grid;
  gap: 6px;
  text-align: left;
  min-width: 0;
  background: white;
  border: 1px solid #dce4ee;
  border-radius: 12px;
  padding: 10px;
  cursor: pointer;
  color: inherit;
}
.items img,
.file {
  width: 100%;
  height: 110px;
  object-fit: contain;
  background: #f3f6fa;
}
.file {
  display: grid;
  place-items: center;
}
.items strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.items small {
  color: #536b83;
}
.list {
  grid-template-columns: 1fr;
}
.list button {
  grid-template-columns: 48px 1fr auto;
  align-items: center;
}
.list img,
.list .file {
  height: 38px;
}
.preview {
  max-width: 100%;
  max-height: 46vh;
}
.library .el-pagination {
  margin-top: 16px;
}
</style>
