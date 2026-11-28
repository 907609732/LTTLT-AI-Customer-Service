<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { KnowledgeCatalogPage } from '@/shared/contracts/knowledge-pipeline'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'
const props = defineProps<{
  catalog: KnowledgeCatalogPage
  storeName: string
  search: string
  busy: boolean
  loadThumbnail?: (productId: string) => Promise<string>
}>()
const selected = defineModel<string[]>('selected', { required: true })
const all = defineModel<boolean>('all', { required: true })
const emit = defineEmits<{
  close: []
  next: [cursor: string]
  search: [value: string]
  collect: []
}>()
const filter = ref(props.search)
watch(() => props.search, (value) => { filter.value = value })
const pageIds = computed(() => props.catalog.items.map(({ productId }) => productId))
const pageSelected = computed(() => pageIds.value.filter((id) => selected.value.includes(id)))
const allOnPage = computed(() => pageIds.value.length > 0 && pageSelected.value.length === pageIds.value.length)
function selectPage(event: Event) {
  if ((event.target as HTMLInputElement).checked)
    selected.value = [...new Set([...selected.value, ...pageIds.value])]
  else selected.value = selected.value.filter((id) => !pageIds.value.includes(id))
}
</script>
<template>
  <div class="knowledge-modal-backdrop">
    <section
      class="knowledge-modal knowledge-catalog-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="选择在售商品后采集"
    >
      <h2>选择在售商品后采集</h2>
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
        {{ catalog.range }} · 筛选总量 {{ catalog.total ?? '未知' }}
      </p>
      <p>
        已明确选择 {{ all ? catalog.total : selected.length }} 项（含其他目录页的选择）
      </p>
      <label
        ><input
          type="checkbox"
          v-model="all"
          :disabled="busy || !catalog.complete || catalog.total === null || catalog.total > 1000"
        />明确采集当前筛选全部 {{ catalog.total ?? '未知' }} 项</label
      >
      <p v-if="!catalog.complete || catalog.total === null">
        全部筛选采集须先核对全部页及总量；可以逐项选择已核对商品。
      </p>
      <p v-else-if="catalog.total > 1000">单任务最多1000项，请明确分批选择。</p>
      <div class="knowledge-catalog-table-scroll">
        <table class="knowledge-catalog-table">
          <thead>
            <tr>
              <th class="catalog-select">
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
              :class="{ selected: all || selected.includes(item.productId) }"
            >
              <td>
                <input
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
      <p v-if="!catalog.items.length">
        当前核对页没有符合筛选的商品。{{ catalog.nextCursor ? '可继续读取下一页。' : '' }}
      </p>
      <footer>
        <button :disabled="busy" @click="$emit('close')">取消</button
        ><button
          v-if="catalog.nextCursor"
          :disabled="busy"
          @click="$emit('next', catalog.nextCursor)"
        >
          下一页目录</button
        ><button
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
