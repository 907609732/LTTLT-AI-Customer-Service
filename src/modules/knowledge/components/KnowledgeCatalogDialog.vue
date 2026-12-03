<script setup lang="ts">
import { ref, watch } from 'vue'
import type { KnowledgeCatalogPage } from '@/shared/contracts/knowledge-pipeline'
import KnowledgeCatalogTable from './KnowledgeCatalogTable.vue'
const props = defineProps<{
  catalog: KnowledgeCatalogPage
  storeName: string
  search: string
  viewOnly?: boolean
  error?: string
  busy: boolean
  loadThumbnail?: (productId: string) => Promise<string>
}>()
const selected = defineModel<string[]>('selected', { required: true })
const all = defineModel<boolean>('all', { required: true })
const emit = defineEmits<{
  close: []
  retry: []
  search: [value: string]
  collect: []
}>()
const filter = ref(props.search)
watch(
  () => props.search,
  (value) => {
    filter.value = value
  },
)
</script>
<template>
  <div class="knowledge-modal-backdrop">
    <section
      class="knowledge-modal knowledge-catalog-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="viewOnly ? '在售商品目录' : '选择在售商品后采集'"
    >
      <h2>{{ viewOnly ? '在售商品目录' : '选择在售商品后采集' }}</h2>
      <p class="knowledge-muted">{{ storeName }} · 在售商品</p>
      <form class="catalog-search" @submit.prevent="emit('search', filter.trim())">
        <label for="catalog-search">搜索平台商品</label>
        <input
          id="catalog-search"
          v-model="filter"
          type="search"
          maxlength="1000"
          placeholder="输入名称、商品 ID 或商品编码"
          :disabled="busy"
        />
        <button type="submit" :disabled="busy">搜索</button>
      </form>
      <p>
        已读取 {{ catalog.items.length }} 件 · 筛选总量 {{ catalog.total ?? '未知'
        }}{{ busy && catalog.nextCursor ? ' · 正在读取后续页…' : '' }}
      </p>
      <p v-if="!viewOnly">已明确选择 {{ all ? catalog.total : selected.length }} 项</p>
      <label v-if="!viewOnly"
        ><input
          type="checkbox"
          v-model="all"
          :disabled="busy || !catalog.complete || catalog.total === null || catalog.total > 1000"
        />明确采集当前筛选全部 {{ catalog.total ?? '未知' }} 项</label
      >
      <p v-if="!viewOnly && (!catalog.complete || catalog.total === null)">
        全部筛选采集须先核对全部页及总量；可以逐项选择已核对商品。
      </p>
      <p v-else-if="!viewOnly && catalog.total !== null && catalog.total > 1000">
        单任务最多1000项，请明确分批选择。
      </p>
      <KnowledgeCatalogTable
        v-model:selected="selected"
        :catalog="catalog"
        :all="all"
        :view-only="viewOnly"
        :busy="busy"
        :load-thumbnail="loadThumbnail"
      />
      <p v-if="!catalog.items.length">已读取的目录中没有符合筛选的商品。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <footer>
        <button :disabled="busy && !catalog.nextCursor" @click="$emit('close')">
          {{ viewOnly ? '关闭' : '取消' }}
        </button>
        <button v-if="error" :disabled="busy" @click="$emit('retry')">重试读取</button>
        <button
          v-if="!viewOnly"
          class="primary"
          :disabled="busy || (!all && !selected.length)"
          @click="$emit('collect')"
        >
          导入所选 {{ all ? catalog.total : selected.length }} 项
        </button>
      </footer>
    </section>
  </div>
</template>
