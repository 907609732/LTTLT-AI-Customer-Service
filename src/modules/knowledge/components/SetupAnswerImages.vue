<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import KnowledgeProductImage from '@/shared/ui/ProductImage.vue'
import { createKnowledgeClient } from '../manager-service'
import type { LibraryAsset } from '@/shared/contracts/knowledge-client'

const props = defineProps<{ workspaceId: string }>()
const images = defineModel<string[]>({ required: true })
const choices = ref<LibraryAsset[]>([])
const opened = ref(false)
const busy = ref(false)
const error = ref('')
const query = ref('')
const page = ref(0)
const pageSize = 12
const filtered = computed(() =>
  choices.value.filter((asset) =>
    asset.name.toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
)
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const visible = computed(() =>
  filtered.value.slice(page.value * pageSize, (page.value + 1) * pageSize),
)
const client = computed(() => createKnowledgeClient(props.workspaceId))
watch(query, () => {
  page.value = 0
})
function toggle(id: string) {
  if (images.value.includes(id)) images.value = images.value.filter((selected) => selected !== id)
  else if (images.value.length < 20) images.value = [...images.value, id]
}
async function load(importFiles = false) {
  if (busy.value) return
  opened.value = true
  busy.value = true
  error.value = ''
  try {
    if (importFiles) await client.value.importMedia()
    choices.value = (await client.value.library()).filter((item) =>
      item.mimeType.startsWith('image/'),
    )
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section class="answer-images" aria-label="回答图片">
    <header>
      <strong>回答图片（{{ images.length }}/20）</strong>
      <el-button :aria-expanded="opened" @click="opened ? (opened = false) : load()">{{
        opened ? '收起图库' : '选择图片'
      }}</el-button>
    </header>
    <div v-if="images.length" class="grid" aria-label="已选图片">
      <button
        v-for="(id, index) in images"
        :key="id"
        type="button"
        class="tile selected"
        :aria-label="'移除第' + (index + 1) + '张回答图片'"
        @click="toggle(id)"
      >
        <KnowledgeProductImage
          :asset-id="id"
          :load-asset="client.asset"
          :alt="'回答图片 ' + (index + 1)"
        />
        <span class="badge" aria-hidden="true">×</span>
      </button>
    </div>
    <div v-if="opened" class="library">
      <header>
        <el-input
          v-model="query"
          clearable
          placeholder="搜索图片名称"
          aria-label="搜索图片名称"
        /><el-button :disabled="busy" @click="load(true)">导入图片</el-button>
      </header>
      <p v-if="error" role="alert">
        {{ error }} <button type="button" @click="load()">重试</button>
      </p>
      <p v-else-if="busy" role="status">正在读取图片…</p>
      <p v-else-if="!visible.length">{{ query ? '没有找到匹配的图片' : '素材库暂无图片' }}</p>
      <div v-else class="grid">
        <button
          v-for="asset in visible"
          :key="asset.id"
          type="button"
          class="tile"
          :class="{ selected: images.includes(asset.id) }"
          :title="asset.name"
          :aria-label="asset.name"
          :aria-pressed="images.includes(asset.id)"
          :disabled="images.length >= 20 && !images.includes(asset.id)"
          @click="toggle(asset.id)"
        >
          <KnowledgeProductImage
            :asset-id="asset.id"
            :load-asset="client.asset"
            :alt="asset.name"
          />
          <span v-if="images.includes(asset.id)" class="badge" aria-hidden="true">✓</span>
        </button>
      </div>
      <footer v-if="pages > 1">
        <el-button :disabled="!page" @click="page--">上一页</el-button>{{ page + 1 }} / {{ pages
        }}<el-button :disabled="page + 1 >= pages" @click="page++">下一页</el-button>
      </footer>
    </div>
  </section>
</template>
<style scoped>
.answer-images,
.library {
  display: grid;
  gap: 12px;
}
.answer-images {
  margin: 16px 0;
}
.library {
  padding: 12px;
  border: 1px solid #dbe2ec;
  border-radius: 8px;
}
header,
footer {
  display: flex;
  align-items: center;
  gap: 10px;
  justify-content: space-between;
}
footer {
  justify-content: center;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(70px, 1fr));
  gap: 8px;
}
.tile {
  position: relative;
  aspect-ratio: 1;
  padding: 2px;
  overflow: hidden;
  border: 1px solid #dbe2ec;
  background: white;
  border-radius: 7px;
  cursor: pointer;
}
.tile.selected,
.tile:hover {
  border-color: #3866ed;
}
.tile.selected {
  box-shadow: inset 0 0 0 1px #3866ed;
}
.tile:disabled {
  opacity: 0.5;
  cursor: default;
}
.badge {
  position: absolute;
  right: 3px;
  top: 3px;
  border-radius: 50%;
  background: #315cdb;
  color: white;
  width: 19px;
  line-height: 19px;
  text-align: center;
}
</style>
