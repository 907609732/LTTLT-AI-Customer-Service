<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, onMounted } from 'vue'
import { Goods } from '@element-plus/icons-vue'
import { priorityReasons } from '../priority'
import { readUiPreference, writeUiPreference } from '@/shared/platform/ui-preferences'
import { AddShopDialog, useStoreProductCatalog } from '@/modules/shops'
import { platformBrand } from '@/shared/ui/platform-brand'
import { describeMessageLink, messageLinkPreview } from '@/shared/ui/message-link'
import { buildQcProductIndex, qcConversationProduct } from '../qc-products'
import QcTurns from './QcTurns.vue'
import {
  defaults,
  dateLabel,
  shiftDay,
  windowBounds,
  restoreFilters,
  persistFilters,
} from '../filters'
import ProductSelect from '@/shared/ui/ProductSelect.vue'
import RuntimePanel from '@/shared/ui/RuntimePanel.vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useTask } from '@/shared/ui/use-task'
import { qualitySchema, type QualityRecord } from '@/shared/contracts/backend'
const props = defineProps<{ storeId?: string }>()
const runtime = useRuntimeStore(),
  task = useTask()
const selected = ref<QualityRecord | null>(null),
  status = ref<'pending' | 'passed' | 'problem'>('pending'),
  note = ref('')
const shop = ref('')
const catalog = useStoreProductCatalog(shop)
const catalogById = computed(
  () => new Map(catalog.products.value.map((item) => [item.productId, item])),
)
const productIndex = computed(() => buildQcProductIndex(runtime.snapshot.review))
const addingShop = ref(false)
const draft = ref(defaults()),
  filters = ref(defaults()),
  page = ref(1)
const today = () => dateLabel(new Date())
function showLastMonth() {
  draft.value = { ...filters.value, days: 30 }
  search()
}
function search() {
  if (
    draft.value.days === -1 &&
    (!draft.value.from ||
      !draft.value.to ||
      draft.value.from > draft.value.to ||
      draft.value.to > today() ||
      draft.value.to > shiftDay(draft.value.from, 89))
  ) {
    task.error.value = '请选择不超过 90 天的日期范围，结束日期最晚为今天'
    return
  }
  task.error.value = ''
  filters.value = { ...draft.value }
  page.value = 1
  persistFilters(shop.value, filters.value)
}
function reset() {
  draft.value = defaults()
  search()
}
watch(
  () => draft.value.days,
  (d) => {
    if (d === -1 && !draft.value.from) {
      draft.value.from = shiftDay(today(), -6)
      draft.value.to = today()
    }
  },
)
watch(
  [
    () => runtime.snapshot.workspaceId,
    () => runtime.snapshot.stores.map((s) => s.id),
    () => props.storeId,
  ],
  ([ws, ids, pinnedStore], previous) => {
    if (pinnedStore !== undefined) {
      shop.value = ids.includes(pinnedStore) ? pinnedStore : ''
      return
    }
    if (previous?.[0] === ws && ids.includes(shop.value)) return
    const last = readUiPreference('lingtu:qc:shop') || ''
    shop.value = ids.includes(last)
      ? last
      : ids.includes(runtime.selectedStoreId)
        ? runtime.selectedStoreId
        : ids[0] || ''
  },
  { immediate: true },
)
watch(
  [shop, () => runtime.snapshot.workspaceId],
  ([id]) => {
    selected.value = null
    filters.value = restoreFilters(id)
    draft.value = { ...filters.value }
    page.value = 1
    if (id && props.storeId === undefined) writeUiPreference('lingtu:qc:shop', id)
  },
  { immediate: true },
)
const productOptions = computed(() => {
  const options = new Map<
    string,
    { value: string; title: string; subtitle: string; imageUrl?: string }
  >()
  for (const row of rows.value) {
    if (!row.productKey) continue
    options.set(row.productKey, {
      value: row.productKey,
      title: row.product || row.productKey,
      subtitle: row.productKey,
      imageUrl: row.linked?.imageUrl || options.get(row.productKey)?.imageUrl,
    })
  }
  for (const product of catalog.products.value)
    options.set(product.productId, {
      value: product.productId,
      title: product.title || product.productId,
      subtitle: product.productId,
      imageUrl: product.imageUrl || options.get(product.productId)?.imageUrl,
    })
  return [...options.values()]
})
const rows = computed(() => {
  const storePlatform = runtime.snapshot.stores.find((store) => store.id === shop.value)?.platform
  const conversations = new Map(
    runtime.snapshot.conversations.filter((c) => c.storeId === shop.value).map((c) => [c.uid, c]),
  )
  return runtime.snapshot.quality
    .filter((q) => q.storeId === shop.value)
    .map((q) => {
      const chat = conversations.get(q.uid)
      const list = [...(chat?.messages || [])].sort((a, b) => a.ts - b.ts)
      const ai = list.filter((m) => m.replySource === 'ai').length
      const human = list.filter((m) => m.replySource === 'human').length
      const linked = qcConversationProduct(
        productIndex.value,
        q.storeId,
        q.uid,
        list,
        storePlatform ?? q.platform,
      )
      const catalogItem = linked?.productId ? catalogById.value.get(linked.productId) : undefined
      const product =
        linked?.title ||
        catalogItem?.title ||
        (linked?.productId ? '商品编号 ' + linked.productId : '') ||
        list.find(
          (m) => ['product', 'goods'].includes(m.type || '') && !describeMessageLink(m.content),
        )?.content ||
        ''
      const start = list[0]?.ts || 0
      const end = list.at(-1)?.ts || 0
      return {
        q,
        list,
        ai,
        human,
        product,
        linked,
        catalogItem,
        productKey: linked?.productId || product,
        start,
        end,
        first: list.find((m) => m.from === 'buyer')?.content || '',
        reviewed: q.status !== 'pending' || Boolean(q.markedReviewed),
        reasons: priorityReasons(list, q.riskSignals),
      }
    })
    .sort((a, b) => b.end - a.end)
})
const visible = computed(() => {
  const f = filters.value
  const [from, to] = windowBounds(f)
  return rows.value.filter(
    (r) =>
      r.end >= from &&
      r.start < to &&
      r.q.name.includes(f.buyer.trim()) &&
      (!f.keyword.trim() || r.list.some((m) => m.content.includes(f.keyword.trim()))) &&
      (!f.product || r.productKey === f.product) &&
      (!f.priority || r.reasons.length > 0) &&
      (!f.source || (f.source === 'ai' ? r.ai : r.human)) &&
      (!f.state || f.state === (r.q.turnState || (r.reviewed ? 'done' : 'pending'))),
  )
})
const detail = computed(() => rows.value.find((r) => r.q.id === selected.value?.id))
const detailShop = computed(() => runtime.snapshot.stores.find((store) => store.id === shop.value))
const detailProduct = computed(() => {
  const row = detail.value
  if (!row?.product && !row?.linked?.productId) return null
  const id = row.linked?.productId
  const item = row.catalogItem
  return {
    id,
    title: row.linked?.title || item?.title || (!id ? row.product : ''),
    imageUrl: row.linked?.imageUrl || item?.imageUrl,
    price: item?.price,
  }
})
const failedProductImage = ref('')
const turnEditing = ref(false)
function resetDetailScroll() {
  if (detailBody.value) detailBody.value.scrollTop = 0
  failedProductImage.value = ''
  turnEditing.value = false
}
const detailBody = ref<HTMLElement>()
watch(() => selected.value?.id, resetDetailScroll, { flush: 'post' })

const time = (ts: number) =>
  ts
    ? new Date(ts).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—'
const paged = computed(() => visible.value.slice((page.value - 1) * 20, page.value * 20))
watch(
  () => visible.value.length,
  (n) => {
    page.value = Math.min(page.value, Math.max(1, Math.ceil(n / 20)))
  },
)
const detailIds = ref<string[]>([])
const index = computed(() => detailIds.value.indexOf(selected.value?.id || ''))
function move(delta: number) {
  if (turnEditing.value) return
  const row = rows.value.find((r) => r.q.id === detailIds.value[index.value + delta])
  if (row) edit(row.q, false)
}
function keyboard(e: KeyboardEvent) {
  if (
    !selected.value ||
    turnEditing.value ||
    e.defaultPrevented ||
    (e.target instanceof Element &&
      e.target.closest('input,textarea,select,[contenteditable=true],[role=combobox]'))
  )
    return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    move(e.key === 'ArrowDown' ? 1 : -1)
  }
}
onMounted(() => document.addEventListener('keydown', keyboard))
onBeforeUnmount(() => document.removeEventListener('keydown', keyboard))
async function markAll() {
  await task.run(async () => {
    const result = await runtime.run({ action: 'mark-shop-reviewed', storeId: shop.value })
    task.message.value = result.message
  })
}
function openTableRow(row: { q: QualityRecord }) {
  edit(row.q)
}
const marking = new Set<string>()
async function markViewed(row: QualityRecord) {
  const workspace = runtime.snapshot.workspaceId
  const key = JSON.stringify([workspace, row.storeId, row.id])
  if (marking.has(key)) return
  marking.add(key)
  try {
    await runtime.run({
      action: 'mark-one-reviewed',
      storeId: row.storeId,
      conversationId: row.uid,
      values: { id: row.id },
    })
  } catch (error) {
    if (runtime.snapshot.workspaceId === workspace && shop.value === row.storeId)
      task.error.value = error instanceof Error ? error.message : '标记已检失败，请重新打开对话'
  } finally {
    marking.delete(key)
  }
}
function edit(row: QualityRecord, capture = true) {
  if (capture) detailIds.value = paged.value.map((r) => r.q.id)
  selected.value = qualitySchema.parse(row)
  status.value = row.status
  note.value = row.note
  if (!row.markedReviewed && row.status === 'pending') void markViewed(row)
}
async function review() {
  await task.run(async () => {
    if (!selected.value) throw new Error('请选择质检记录')
    const row = selected.value
    const result = await runtime.run({
      action: 'review-conversation',
      values: { id: row.id, version: row.version, status: status.value, note: note.value },
    })
    selected.value = null
    task.message.value = result.message
  })
}
</script>
<template>
  <RuntimePanel
    class="qc-workspace"
    :title="props.storeId === undefined ? '对话质检' : ''"
    :error="task.error.value"
    :message="task.message.value"
  >
    <AddShopDialog v-if="addingShop" v-model="addingShop" />
    <el-tabs v-if="storeId === undefined && runtime.snapshot.stores.length" v-model="shop"
      ><el-tab-pane
        v-for="s in runtime.snapshot.stores"
        :key="s.id"
        :name="s.id"
        :label="s.storeName"
        ><template #label
          ><span class="qc-tab"
            ><img :src="platformBrand(s.platform).icon" alt="" />{{ s.storeName }}</span
          ></template
        ></el-tab-pane
      ></el-tabs
    >
    <section class="qc-surface" aria-label="筛选对话">
      <form class="qc-filters" @submit.prevent="search">
        <label
          >买家昵称<el-input v-model="draft.buyer" placeholder="输入买家昵称" clearable
        /></label>
        <label
          >内容关键词<el-input v-model="draft.keyword" placeholder="例如：退货、尺码" clearable
        /></label>
        <label
          >商品<ProductSelect
            v-model="draft.product"
            label="筛选商品"
            empty-label="全部"
            :options="productOptions"
        /></label>
        <label
          >对话时间<el-select v-model="draft.days"
            ><el-option
              v-for="n in [1, 7, 30, -1]"
              :key="n"
              :value="n"
              :label="n === -1 ? '自定义' : n === 1 ? '今天' : '近' + n + '天'" /></el-select
        ></label>
        <template v-if="draft.days === -1"
          ><label
            >开始日期<input type="date" v-model="draft.from" :max="draft.to || today()" /></label
          ><label
            >结束日期<input
              type="date"
              v-model="draft.to"
              :min="draft.from"
              :max="today()" /></label
        ></template>
        <label
          >回复来源<el-select v-model="draft.source"
            ><el-option label="全部" value="" /><el-option label="AI" value="ai" /><el-option
              label="人工"
              value="human" /></el-select
        ></label>
        <label
          >质检状态<el-select v-model="draft.state"
            ><el-option label="全部" value="" /><el-option
              label="未质检"
              value="pending" /><el-option label="已质检" value="done" /><el-option
              label="已改写"
              value="edited" /><el-option label="已补充答案" value="saved" /></el-select
        ></label>
        <div class="qc-priority">
          <span>只看建议优先</span><el-switch v-model="draft.priority" aria-label="只看建议优先" />
        </div>
        <div class="qc-filter-actions">
          <el-button native-type="submit" type="primary">搜索</el-button
          ><el-button @click="reset">重置</el-button>
        </div>
      </form>
    </section>
    <section class="qc-surface qc-records">
      <div class="qc-list-head">
        <h3>
          对话记录 <small>共 {{ visible.length }} 条</small>
        </h3>
        <el-button
          :disabled="!visible.length || task.pending.value"
          title="标记当前店铺全部对话，包括筛选范围外的记录"
          @click="markAll"
          >全部已检</el-button
        >
      </div>
      <el-table
        @row-click="openTableRow"
        :data="paged"
        row-key="q.id"
        empty-text="没有符合条件的对话"
      >
        <el-table-column prop="q.name" label="买家" min-width="136" show-overflow-tooltip
          ><template #default="{ row }"
            ><span class="qc-buyer"
              ><i aria-hidden="true">{{ Array.from(String(row.q.name || row.q.uid))[0] }}</i
              >{{ row.q.name || row.q.uid }}</span
            ></template
          ></el-table-column
        ><el-table-column label="商品" min-width="230" show-overflow-tooltip
          ><template #default="{ row }">{{
            row.product || '未识别商品'
          }}</template></el-table-column
        >
        <el-table-column prop="first" label="买家首句" min-width="225" show-overflow-tooltip />
        <el-table-column label="对话时间" min-width="160"
          ><template #default="{ row }"
            >{{ time(row.start) }} – {{ time(row.end) }}</template
          ></el-table-column
        >
        <el-table-column label="消息数" width="70" align="center"
          ><template #default="{ row }">{{ row.list.length }}</template></el-table-column
        >
        <el-table-column label="回复" width="88"
          ><template #default="{ row }">{{
            [row.ai ? 'AI ' + row.ai : '', row.human ? '人工 ' + row.human : '']
              .filter(Boolean)
              .join(' / ') || '—'
          }}</template></el-table-column
        >
        <el-table-column label="质检状态" width="112"
          ><template #default="{ row }"
            ><span
              class="qc-status"
              :class="{ pending: !row.reviewed, problem: row.q.status === 'problem' }"
              >{{
                row.q.turnState === 'saved'
                  ? '已补充答案'
                  : row.q.turnState === 'edited'
                    ? '已改写'
                    : !row.reviewed
                      ? '未质检'
                      : row.q.status === 'problem'
                        ? '已质检 · 有问题'
                        : '已质检'
              }}</span
            ></template
          ></el-table-column
        >
        <el-table-column label="操作" width="112" align="center" class-name="qc-action-cell"
          ><template #default="{ row }"
            ><el-button link @click.stop="edit(row.q)">查看对话</el-button></template
          ></el-table-column
        >
        <template #empty
          ><div v-if="!runtime.snapshot.stores.length" class="qc-empty">
            <strong>还没有店铺</strong
            ><el-button type="primary" @click="addingShop = true">添加店铺</el-button>
          </div>
          <div v-else>没有符合条件的对话</div>
          <el-button v-if="shop && filters.days !== 30" link @click="showLastMonth"
            >看近 30 天</el-button
          ><el-button v-if="shop" link @click="reset">重置筛选</el-button></template
        >
      </el-table>
      <el-pagination
        v-if="visible.length > 20"
        v-model:current-page="page"
        :page-size="20"
        :total="visible.length"
        layout="total, prev, pager, next"
      />
    </section>
    <el-dialog
      :model-value="Boolean(selected)"
      title="对话详情"
      class="qc-detail-dialog"
      width="820px"
      align-center
      append-to-body
      :close-on-click-modal="!turnEditing"
      :close-on-press-escape="!turnEditing"
      :show-close="!turnEditing"
      @update:model-value="$event || turnEditing || (selected = null)"
    >
      <div v-if="selected" class="qc-detail-content">
        <div class="qc-detail-summary">
          <div class="qc-detail-meta">
            <span v-if="detailShop">{{ detailShop.storeName }} · </span>
            <strong>{{ selected.name || selected.uid }}</strong>
            <span v-if="detail?.start"> · {{ new Date(detail.start).toLocaleString() }}</span>
          </div>
          <section class="qc-detail-product" aria-label="当前商品">
            <img
              v-if="detailProduct?.imageUrl && detailProduct.imageUrl !== failedProductImage"
              :src="detailProduct.imageUrl"
              alt=""
              referrerpolicy="no-referrer"
              @error="failedProductImage = detailProduct.imageUrl || ''"
            />
            <div v-else class="qc-detail-product-placeholder" aria-hidden="true"><Goods /></div>
            <div class="qc-detail-product-info">
              <span>当前商品</span>
              <b v-if="detailProduct?.title" :title="detailProduct.title">{{
                detailProduct.title
              }}</b>
              <b v-else-if="detailProduct?.id">商品编号 {{ detailProduct.id }}</b>
              <span v-else>未识别到商品</span>
              <span v-if="detailProduct?.title && detailProduct.id"
                >商品编号 {{ detailProduct.id }}</span
              >
            </div>
            <b v-if="detailProduct?.price" class="qc-detail-price">{{ detailProduct.price }}</b>
          </section>
        </div>
        <div ref="detailBody" class="qc-detail-log">
          <p v-if="detail?.reasons.length">建议优先查看：{{ detail.reasons.join('、') }}</p>
          <el-alert
            v-if="task.error.value"
            :title="task.error.value"
            type="error"
            :closable="false"
          />
          <QcTurns
            v-if="detail"
            :key="detail.q.id"
            :record="detail.q"
            :messages="detail.list"
            :catalog="catalog.products.value"
            @editing="turnEditing = $event"
          />
          <div
            v-for="event in selected.events"
            :key="event.code + event.buyerMessage"
            class="runtime-card"
          >
            <b>{{ event.code }} · {{ event.delivery }}</b>
            <p>{{ messageLinkPreview(event.buyerMessage) }}</p>
            <p>{{ messageLinkPreview(event.reply) }}</p>
          </div>
          <details class="qc-detail-review" :key="selected.id">
            <summary>质检状态与备注</summary>
            <form class="runtime-form" @submit.prevent="review">
              <label>
                质检状态
                <el-select v-model="status">
                  <el-option value="pending" label="待检查" />
                  <el-option value="passed" label="通过" />
                  <el-option value="problem" label="存在问题" />
                </el-select>
              </label>
              <label>质检备注<el-input v-model="note" type="textarea" maxlength="2000" /></label>
              <el-button native-type="submit" :loading="task.pending.value">保存质检</el-button>
            </form>
          </details>
        </div>
      </div>
      <template #footer>
        <div v-if="selected" class="qc-detail-nav">
          <el-button :disabled="turnEditing || index <= 0" @click="move(-1)">上一条</el-button>
          <el-button
            :disabled="turnEditing || index < 0 || index >= detailIds.length - 1"
            @click="move(1)"
            >下一条</el-button
          >
          <el-button
            class="qc-detail-close"
            type="primary"
            :disabled="turnEditing"
            @click="selected = null"
            >关闭</el-button
          >
        </div>
      </template>
    </el-dialog>
  </RuntimePanel>
</template>

<style scoped>
.qc-detail-meta {
  margin-bottom: 11px;
  color: #536174;
  overflow-wrap: anywhere;
}
.qc-detail-meta strong {
  font-weight: 600;
}
.qc-detail-product {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 11px 13px;
  border: 1px solid #dce2e9;
  border-radius: 14px;
  background: #f8fafd;
}
.qc-detail-product img,
.qc-detail-product-placeholder {
  width: clamp(40px, 7vw, 58px);
  aspect-ratio: 1;
  border-radius: 8px;
  object-fit: cover;
}
.qc-detail-product-placeholder {
  display: grid;
  place-items: center;
  color: #395caa;
  background: #e9effa;
}
.qc-detail-product-placeholder svg {
  width: 22px;
}
.qc-detail-product-info {
  grid-column: 2;
  display: grid;
  gap: 6px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.qc-detail-product-info b {
  color: #202c38;
  font-size: 16px;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.qc-detail-product-info span {
  color: #59697a;
  font-size: 12px;
}
.qc-detail-product-info span:first-child {
  font-weight: 600;
}
.qc-detail-price {
  grid-column: 3;
  max-width: 10ch;
  color: #202c38;
  font-size: 17px;
  overflow-wrap: anywhere;
}
.qc-detail-review {
  margin-top: 22px;
  padding-top: 12px;
  border-top: 1px solid #e3e9f0;
}
.qc-detail-review summary {
  cursor: pointer;
  color: #425773;
}
.qc-detail-review form {
  margin-top: 12px;
}
.qc-detail-nav {
  display: flex;
  gap: 8px;
}
.qc-detail-nav .el-button {
  height: 38px;
  margin: 0;
  padding: 0 14px;
  border-radius: 9px;
  font-weight: 600;
}
.qc-detail-nav .el-button:not(.qc-detail-close) {
  --el-button-bg-color: #eef1f5;
  --el-button-border-color: transparent;
  --el-button-hover-bg-color: #e5ecf6;
  --el-button-hover-border-color: transparent;
  --el-button-disabled-bg-color: #f5f6f8;
  --el-button-disabled-border-color: transparent;
}
.qc-detail-nav .el-button:first-child::before,
.qc-detail-nav .el-button:nth-child(2)::after {
  content: '';
  width: 5px;
  height: 5px;
  border: solid currentColor;
  border-width: 1.5px 1.5px 0 0;
}
.qc-detail-nav .el-button:first-child::before {
  margin-right: 8px;
  transform: rotate(-135deg);
}
.qc-detail-nav .el-button:nth-child(2)::after {
  margin-left: 8px;
  transform: rotate(45deg);
}
.qc-detail-nav .qc-detail-close {
  margin-left: auto;
  padding-inline: 18px;
}
.qc-workspace {
  background: #f5f6f4;
  color: #202c38;
  padding: clamp(16px, 2vw, 30px);
  container-type: inline-size;
}
.qc-workspace :deep(.runtime-page__head) {
  margin-bottom: 12px;
}
.qc-workspace :deep(.el-tabs__nav-wrap::after) {
  display: none;
}
.qc-workspace :deep(.el-tabs__active-bar) {
  display: none;
}
.qc-workspace :deep(.el-tabs__item) {
  padding: 0 15px !important;
  border: 1px solid #dce2e8;
  border-radius: 10px;
  background: white;
  height: 38px;
  margin-right: 7px;
}
.qc-workspace :deep(.el-tabs__item.is-active) {
  background: #eaf1ff;
  color: #2453d8;
  border-color: #9bb7fa;
}
.qc-tab,
.qc-list-head,
.qc-filter-actions {
  display: flex;
  align-items: center;
  gap: 9px;
}
.qc-tab img {
  width: 19px;
  height: 19px;
  object-fit: contain;
}
.qc-surface {
  background: white;
  border: 1px solid #dfe4e8;
  border-radius: 16px;
  padding: 20px;
  margin: 0 0 16px;
  box-shadow: 0 2px 8px #29323d08;
}
.qc-surface h2,
.qc-list-head h3 {
  font-size: 18px;
  color: #202c38;
  margin: 0;
}
.qc-list-head {
  justify-content: space-between;
  margin-bottom: 16px;
}
.qc-filters {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 12px;
  margin-top: 16px;
}
.qc-filters > label {
  display: grid;
  gap: 6px;
  color: #48566a;
  font-size: 13px;
  min-width: 0;
}
.qc-filters :deep(.el-select) {
  width: 100%;
}
.qc-filter-actions {
  grid-column: 1/-1;
  justify-content: flex-end;
}
.qc-filter-actions :deep(.el-checkbox) {
  margin-right: auto;
}
.qc-filter-actions :deep(.el-button) {
  margin: 0;
}
.qc-records :deep(.el-table) {
  --el-table-header-bg-color: #f4f6f9;
  --el-table-row-hover-bg-color: #f2f6ff;
  --el-table-border-color: #e8edf1;
}
.qc-records :deep(.el-table__cell) {
  padding: 12px 0;
}
.qc-records :deep(.qc-action-cell .cell) {
  padding-inline: 8px;
}
.qc-records :deep(.qc-action-cell .el-button) {
  padding-inline: 4px;
}
.qc-records :deep(.el-table__row) {
  cursor: pointer;
}
.qc-status {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 6px;
  background: #e9f5ef;
  color: #267052;
  white-space: nowrap;
}
.qc-status.pending {
  background: #fff3d9;
  color: #815b11;
}
.qc-status.problem {
  background: #fceae8;
  color: #9a382d;
}
.qc-empty {
  display: grid;
  justify-items: center;
  gap: 12px;
  padding: 28px 0;
  line-height: 1.6;
}
.qc-empty strong {
  font-weight: 600;
  color: #59697a;
}
@container (max-width:1080px) {
  .qc-filters {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@container (max-width:600px) {
  .qc-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .qc-surface {
    padding: 12px;
  }
}

.qc-workspace :deep(.runtime-page__head h1) {
  font-size: 26px;
  letter-spacing: -0.025em;
  color: #172438;
}
.qc-workspace :deep(.el-tabs__item) {
  border: 0;
  border-radius: 0;
  background: transparent;
  height: 46px;
  color: #626975;
}
.qc-workspace :deep(.el-tabs__item.is-active) {
  background: transparent;
  color: #183c74;
  font-weight: 700;
}
.qc-workspace :deep(.el-tabs__active-bar) {
  display: block;
  background: #3676e8;
  height: 3px;
}
.qc-workspace :deep(.el-tabs__nav-wrap) {
  border-bottom: 1px solid #dce1e5;
}
.qc-filters {
  margin: 0;
  grid-template-columns: repeat(6, minmax(0, 1fr)) minmax(90px, 0.8fr);
  column-gap: 16px;
}
.qc-priority {
  display: grid;
  gap: 6px;
  align-content: start;
  font-size: 13px;
  font-weight: 600;
  color: #354358;
}
.qc-filters > label {
  font-weight: 600;
  color: #354358;
}
.qc-filters :deep(.el-input__wrapper),
.qc-filters :deep(.el-select__wrapper) {
  background: #f2f4f6;
  box-shadow: none;
  border-radius: 8px;
  min-height: 38px;
}
.qc-filters :deep(.el-input__wrapper:focus-within),
.qc-filters :deep(.el-select__wrapper:focus-within) {
  outline: 2px solid #4979d0;
}
.qc-records {
  padding: 0;
  overflow: hidden;
}
.qc-records > .qc-list-head {
  margin: 0;
  padding: 15px 20px;
}
.qc-list-head h3 small {
  font-size: 13px;
  font-weight: 400;
  color: #657488;
  margin-left: 6px;
}
.qc-records :deep(.el-table__cell) {
  padding: 13px 0;
}
.qc-records :deep(.el-pagination) {
  padding: 10px 18px;
}
.qc-buyer {
  white-space: nowrap;
}
.qc-buyer i {
  display: inline-grid;
  place-items: center;
  vertical-align: middle;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  margin-right: 8px;
  background: #eaf0fb;
  color: #315ea7;
  font-style: normal;
  font-weight: 600;
}
.qc-status.pending {
  background: #f0f1f2;
  color: #565e67;
}
.qc-status {
  border-radius: 20px;
}
@container (max-width:1000px) {
  .qc-filters {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
@container (max-width:620px) {
  .qc-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>

<style>
.qc-detail-dialog.el-dialog {
  --qc-detail-inset: clamp(16px, 3vw, 28px);
  width: min(820px, calc(100% - 24px));
  height: min(88dvh, 780px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0;
  border-radius: 14px;
}
.qc-detail-dialog .el-dialog__header {
  flex-shrink: 0;
  padding: 17px var(--qc-detail-inset);
  text-align: center;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.qc-detail-dialog .el-dialog__title {
  font-size: 18px;
  font-weight: 700;
}
.qc-detail-dialog .el-dialog__body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  padding: 0;
}
.qc-detail-content {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
}
.qc-detail-summary {
  flex: 0 0 auto;
  padding: 14px var(--qc-detail-inset);
  border-bottom: 1px solid #e6ebf3;
}
.qc-detail-log {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 16px var(--qc-detail-inset) 24px;
}
.qc-detail-dialog .el-dialog__footer {
  flex-shrink: 0;
  padding: 14px var(--qc-detail-inset);
  border-top: 1px solid var(--el-border-color-lighter);
}
</style>
