<script setup lang="ts">
import { computed } from 'vue'
import type { KnowledgeCatalogPage } from '@/shared/contracts/knowledge-pipeline'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'
const props = defineProps<{
  catalog: KnowledgeCatalogPage
  all?: boolean
  viewOnly?: boolean
  busy: boolean
  loadThumbnail?: (productId: string) => Promise<string>
}>()
const selected = defineModel<string[]>('selected', { required: true })
const pageIds = computed(() => props.catalog.items.map(({ productId }) => productId))
const pageSelected = computed(() => pageIds.value.filter((id) => selected.value.includes(id)))
const allOnPage = computed(
  () => pageIds.value.length > 0 && pageSelected.value.length === pageIds.value.length,
)
function selectPage(event: Event) {
  if ((event.target as HTMLInputElement).checked)
    selected.value = [...new Set([...selected.value, ...pageIds.value])]
  else selected.value = selected.value.filter((id) => !pageIds.value.includes(id))
}
</script>
<template>
  <div class="knowledge-catalog-table-scroll">
    <table class="knowledge-catalog-table">
      <thead>
        <tr>
          <th v-if="!viewOnly" class="catalog-select">
            <input
              type="checkbox"
              aria-label="选择本页商品"
              :checked="all || allOnPage"
              :indeterminate="!all && !allOnPage && pageSelected.length > 0"
              :disabled="busy || all || !pageIds.length"
              @change="selectPage"
            />
          </th>
          <th>商品图片</th>
          <th>商品名称</th>
          <th>商品 ID</th>
          <th>商品编码</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="item in catalog.items"
          :key="catalog.scopeToken + ':' + item.productId"
          :class="{ selected: !viewOnly && (all || selected.includes(item.productId)) }"
        >
          <td v-if="!viewOnly">
            <input
              v-if="all"
              type="checkbox"
              :aria-label="'选择商品 ' + item.title"
              checked
              disabled
            />
            <input
              v-else
              type="checkbox"
              :aria-label="'选择商品 ' + item.title"
              :value="item.productId"
              v-model="selected"
              :disabled="busy || all"
            />
          </td>
          <td>
            <KnowledgeThumbnail
              v-if="item.hasThumbnail && loadThumbnail"
              :asset-id="item.productId"
              :load="loadThumbnail"
            /><span v-else class="catalog-no-image">暂无图片</span>
          </td>
          <td class="catalog-product-title">
            {{ item.title }}
            <span v-if="item.imported" class="catalog-imported">已入库</span>
          </td>
          <td class="catalog-product-id">{{ item.productId }}</td>
          <td class="catalog-product-code">
            {{ item.merchantCode === undefined ? '未读取' : item.merchantCode || '暂无编码' }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
<style scoped>
.catalog-imported {
  color: #37604a;
  font-size: 12px;
  margin-inline-start: 6px;
  white-space: nowrap;
}
.knowledge-catalog-table-scroll {
  overflow: auto;
  max-height: min(56vh, 560px);
  border: 1px solid var(--km-border);
  border-radius: 8px;
  margin: 16px 0;
}
.knowledge-catalog-table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}
.knowledge-catalog-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: #f5f8ff;
  color: #64748b;
  font-weight: 500;
  white-space: nowrap;
}
.knowledge-catalog-table th,
.knowledge-catalog-table td {
  padding: 12px;
  border-bottom: 1px solid var(--km-border);
  vertical-align: middle;
}
.knowledge-catalog-table tr:last-child td {
  border-bottom: 0;
}
.knowledge-catalog-table td {
  padding: 10px 12px;
}
.knowledge-catalog-table .knowledge-thumbnail {
  vertical-align: middle;
}
.knowledge-catalog-table .selected td {
  background: #f0f5ff;
}
.catalog-select {
  width: 48px;
}
.catalog-product-title {
  min-width: 180px;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.catalog-product-id,
.catalog-product-code {
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  min-width: 120px;
}
.catalog-no-image {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  font-size: 12px;
  background: #f4f6fa;
  color: #64748b;
  border-radius: 6px;
}
</style>
