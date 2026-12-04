<script setup lang="ts">
import type { KnowledgeProductCard, KnowledgeJob } from '@/shared/contracts/knowledge'
import { isRecoverableKnowledgeJob } from '@/shared/knowledge-progress'
import { sourceLabel } from '../manager-labels'
import type { KnowledgePipelineInput } from '@/shared/contracts/knowledge-pipeline'
import KnowledgeJobProgress from './KnowledgeJobProgress.vue'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'
import KnowledgeProductGallery from './KnowledgeProductGallery.vue'
import { computed, ref, useId } from 'vue'
const menuPrefix = useId()
const props = withDefaults(
  defineProps<{
    jobs?: KnowledgeJob[]
    pending?: boolean
    products: KnowledgeProductCard[]
    selection: string[]
    page: number
    /** 正在执行「通过审核」的商品 binding id，用于按钮 loading。 */
    approving?: string
    canLearn: boolean
    loadAsset(id: string): Promise<string>
  }>(),
  { jobs: () => [], pending: false, approving: '' },
)
function learningJob(row: KnowledgeProductCard) {
  return props.jobs
    .filter(
      (job) =>
        job.kind === 'learn' &&
        !job.payload?.automaticFill &&
        !job.payload?.organize &&
        job.storeId === row.binding.storeId &&
        Array.isArray(job.payload?.bindingIds) &&
        job.payload.bindingIds.includes(row.binding.id),
    )
    .sort(
      (a, b) =>
        Number(isRecoverableKnowledgeJob(b)) - Number(isRecoverableKnowledgeJob(a)) ||
        b.createdAt - a.createdAt,
    )[0]
}
function visibleImages(row: KnowledgeProductCard) {
  const ids = new Set(row.imageAssetIds?.slice(0, 6))
  if (row.sourceSummary.thumbnailAssetId) ids.add(row.sourceSummary.thumbnailAssetId)
  for (const image of row.sourceSummary.imageTraining ?? []) {
    if (ids.size >= 6) break
    if (image.assetId && image.status !== '下载失败') ids.add(image.assetId)
  }
  return [...ids].slice(0, 6).map((id, index) => ({ id, label: imageLabel(row, id, index) }))
}
function imageLabel(row: KnowledgeProductCard, id: string, index: number) {
  const image = row.sourceSummary.imageTraining?.find((item) => item.assetId === id)
  const groups: Record<string, string> = { carousel: '轮播图', detail: '详情图', sku: '规格图' }
  const position =
    image && groups[image.group]
      ? `${groups[image.group]} ${image.position}`
      : `商品图 ${index + 1}`
  return image?.status === '已审核' && image.description
    ? `${position} · ${image.description}`
    : `${productTitle(row)} · ${position}`
}
function productTitle(row: KnowledgeProductCard) {
  return row.displayTitle || row.binding.title || row.canonical.title
}
function hasDistinctCopy(row: KnowledgeProductCard) {
  const copy = row.summary?.trim()
  return !!copy && copy !== productTitle(row).trim()
}
const cards = computed(() =>
  props.products.map((row) => {
    const job = learningJob(row)
    // Finished draft generation already has a review link in the footer.
    const summarized = job?.status === 'succeeded' && row.drafts > 0 && !job.productLearningProgress
    return { row, images: visibleImages(row), job: summarized ? undefined : job }
  }),
)
const emit = defineEmits<{
  'job-action': [input: KnowledgePipelineInput]
  select: [id: string, checked: boolean]
  edit: [row: KnowledgeProductCard, trigger?: HTMLElement]
  knowledge: [row: KnowledgeProductCard]
  bindings: [row: KnowledgeProductCard]
  training: [row: KnowledgeProductCard]
  learn: [row: KnowledgeProductCard]
  ocr: [row: KnowledgeProductCard]
  remove: [row: KnowledgeProductCard]
  sources: [row: KnowledgeProductCard]
  backup: [canonicalId: string, bindingId: string]
  approve: [row: KnowledgeProductCard]
}>()
/** 训练描述默认折叠，避免长文案把整张商品卡撑高。 */
const expandedDescriptions = ref<string[]>([])
function descriptionExpanded(sourceId: string) {
  return expandedDescriptions.value.includes(sourceId)
}
function toggleDescription(sourceId: string) {
  expandedDescriptions.value = descriptionExpanded(sourceId)
    ? expandedDescriptions.value.filter((id) => id !== sourceId)
    : [...expandedDescriptions.value, sourceId]
}
</script>
<template>
  <article
    v-for="({ row, images, job }, index) in cards"
    :key="row.binding.id"
    class="knowledge-card"
  >
    <input
      type="checkbox"
      :aria-label="`选择${productTitle(row)}`"
      :checked="selection.includes(row.binding.id)"
      @change="emit('select', row.binding.id, ($event.target as HTMLInputElement).checked)"
    />
    <div class="knowledge-card-body">
      <div class="knowledge-card-heading">
        <b
          ><span class="knowledge-card-number">{{ page * 20 + index + 1 }}</span>
          {{ productTitle(row) }}</b
        >
        <span v-if="row.productSummary?.price" class="card-tag card-price" title="采集时的规格价格">
          {{ row.productSummary.priceExpired ? '历史价 ' : '' }}¥{{ row.productSummary.price
          }}<template v-if="row.productSummary.priceMax"
            >–¥{{ row.productSummary.priceMax }}</template
          >
        </span>
        <span v-if="row.binding.productId" class="card-tag card-id" title="商品 ID">{{
          row.binding.productId
        }}</span>
        <span class="card-tag">{{
          row.sourceSummary.kinds.map(sourceLabel).join(' / ') || '暂无来源'
        }}</span>
      </div>
      <p v-if="hasDistinctCopy(row)" class="knowledge-card-summary">
        <span>商品描述</span>{{ row.summary }}
      </p>
      <p v-else-if="row.productSummary?.specifications.length" class="knowledge-card-summary">
        <span>商品规格</span>{{ row.productSummary.specifications.join(' / ') }}
      </p>
      <div v-if="images.length || job" class="knowledge-card-media">
        <KnowledgeProductGallery :items="images" :load="loadAsset" />
        <KnowledgeJobProgress
          v-if="job"
          :job="job"
          :pending="pending"
          compact
          @action="(input) => emit('job-action', input)"
        />
      </div>
      <div class="knowledge-card-footer">
        <button
          type="button"
          class="knowledge-card-counts"
          data-testid="product-knowledge"
          @click="emit('knowledge', row)"
        >
          {{
            row.approved || row.drafts
              ? `${row.approved} 条已审核 · ${row.drafts} 条草稿`
              : '暂无知识点'
          }}
          <span aria-hidden="true">›</span>
        </button>
        <button
          type="button"
          class="knowledge-card-counts"
          :disabled="pending"
          @click="emit('bindings', row)"
        >
          关联其他店铺 <span aria-hidden="true">›</span>
        </button>
        <details class="card-facts">
          <summary>商品资料</summary>
          <small class="knowledge-muted knowledge-card-meta">
            共享商品：{{ row.canonical.title }} · 商品编码：{{
              row.productSummary?.code || row.canonical.code || '暂无编码'
            }}
            · {{ row.sources }} 份来源 · {{ row.productSummary?.skuCount ?? 0 }} 个SKU ·
            {{ row.productSummary?.specifications.join(' / ') || '规格未采集' }} ·
            {{
              row.productSummary?.capturedAt
                ? `${new Date(row.productSummary.capturedAt).toLocaleString()}采集 · ${row.productSummary.expired ? '已过期，需重新核对' : '有效至' + new Date(row.productSummary.expiresAt!).toLocaleString()}`
                : '未取得动态快照'
            }}
          </small>
          <details v-if="row.sourceSummary.imageTraining?.length">
            <summary>图片学习状态（{{ row.sourceSummary.imageTraining.length }}）</summary>
            <div class="knowledge-card-image-training" aria-label="商品图片学习状态">
              <article v-for="image in row.sourceSummary.imageTraining" :key="image.sourceId">
                <KnowledgeThumbnail
                  v-if="image.assetId"
                  :asset-id="image.assetId"
                  :load="loadAsset"
                />
                <span v-else class="knowledge-image-empty">图片下载失败</span>
                <small>{{ image.imagePath || `${image.group}第${image.position}张` }}</small>
                <small>{{ image.status }}</small>
                <template v-if="image.status === '已审核' && image.description">
                  <p
                    :class="[
                      'knowledge-image-description',
                      { expanded: descriptionExpanded(image.sourceId) },
                    ]"
                  >
                    {{ image.description }}
                  </p>
                  <button
                    v-if="image.description.length > 36"
                    type="button"
                    class="knowledge-image-description-toggle"
                    @click="toggleDescription(image.sourceId)"
                  >
                    {{ descriptionExpanded(image.sourceId) ? '收起' : '展开' }}
                  </button>
                </template>
              </article>
            </div>
          </details>
        </details>
        <small v-if="row.copyLength" class="card-copy-count"
          >AI上下文 · 说明 {{ row.copyLength }} 字</small
        >
      </div>
    </div>
    <div class="knowledge-card-actions">
      <button
        data-testid="product-edit"
        @click="emit('edit', row, $event.currentTarget as HTMLElement)"
      >
        编辑
      </button>
      <button
        v-if="row.drafts > 0"
        type="button"
        class="primary knowledge-card-approve"
        data-testid="knowledge-card-approve"
        :disabled="pending || approving === row.binding.id"
        :title="`把这件商品的 ${row.drafts} 条草稿（问答、资料、图片说明）审核发布，发布后 AI 客服即可检索`"
        @click="emit('approve', row)"
      >
        {{ approving === row.binding.id ? '审核中…' : '通过审核' }}
      </button>
      <button type="button" class="card-more" :popovertarget="`${menuPrefix}-${row.binding.id}`">
        更多
      </button>
      <div
        :id="`${menuPrefix}-${row.binding.id}`"
        popover="auto"
        class="card-extra-actions"
        aria-label="更多商品操作"
        @click.capture="
          ($event.target as HTMLElement).closest('button') &&
          ($event.currentTarget as HTMLElement).hidePopover?.()
        "
      >
        <button @click="emit('backup', row.canonical.id, row.binding.id)">同款备份</button>
        <button data-testid="product-training" @click="emit('training', row)">AI训练场</button>
      </div>
    </div>
  </article>
</template>

<style scoped>
summary {
  cursor: pointer;
  color: #526075;
  font-size: 13px;
}
summary:focus-visible {
  outline: 2px solid var(--km-accent, #4063e8);
  outline-offset: 2px;
}
.knowledge-card {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  column-gap: 14px;
  padding: 14px 18px;
  border-radius: 16px;
  background: var(--km-card, white);
  box-shadow: 0 2px 6px rgb(37 34 28 / 4%);
  container-type: inline-size;
}
.knowledge-card > input {
  margin: 6px 0 0;
}
.knowledge-card-body {
  padding-left: 23px;
}
.knowledge-card-heading {
  position: relative;
  gap: 4px 8px;
  align-items: center;
  min-height: 28px;
  line-height: 1.4;
}
.knowledge-card-heading b {
  font-size: 15px;
  color: #212738;
}
.knowledge-card-number {
  position: absolute;
  right: calc(100% + 7px);
  top: 6px;
  color: #77808c;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.card-tag {
  padding: 1px 8px;
  color: #5b5a58;
  background: #f2f1ee;
  border-radius: 999px;
  font-size: 12px;
}
.card-id {
  font-family: Consolas, monospace;
  overflow-wrap: anywhere;
}
.card-price {
  color: #3454c8;
  background: #edf1ff;
  font-weight: 600;
}
.knowledge-card-body .knowledge-card-summary {
  display: -webkit-box;
  margin: 5px 0 0;
  overflow: hidden;
  color: #505a67;
  font-size: 13px;
  line-height: 1.55;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}
.knowledge-card-summary span {
  margin-right: 7px;
  color: #6d7481;
}
.knowledge-card-media {
  gap: 5px;
  margin-top: 8px;
  flex-wrap: wrap;
}
.knowledge-card-media :deep(.knowledge-thumbnail) {
  width: 46px;
  height: 46px;
  border-radius: 8px;
  padding: 0;
  cursor: zoom-in;
}
.knowledge-card-media :deep(button.knowledge-thumbnail:enabled:hover) {
  border-color: var(--km-accent);
  box-shadow: 0 0 0 2px #e3e9ff;
}
.knowledge-card-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin-top: 8px;
}
.card-facts[open] {
  flex-basis: 100%;
  min-width: 0;
  order: 1;
}
.card-copy-count {
  font-size: 12px;
  color: var(--km-muted);
}
.knowledge-card-footer > button.knowledge-card-counts {
  background: #eff3ff;
  border: 1px solid #d2dcf7;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 23px;
  border-radius: 999px;
  padding: 1px 9px;
  font-size: 12px;
  color: #3654bb;
  font-weight: 600;
}
.card-facts > summary {
  width: fit-content;
  padding: 0 8px;
  border: 1px solid var(--km-border);
  border-radius: 99px;
  line-height: 21px;
  font-size: 12px;
}
.knowledge-card-meta {
  display: block;
  margin: 4px 0;
}
.knowledge-card-actions {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: max-content;
  gap: 6px;
  align-items: start;
  justify-content: end;
  margin: 0;
  width: auto;
  max-width: none;
}
.knowledge-card-actions button,
.knowledge-card-actions .card-more {
  min-height: 28px;
  border-radius: 8px;
  padding: 3px 10px;
  font-size: 13px;
  line-height: 20px;
}
.knowledge-card-actions > button:not(.primary) {
  background: #fff;
  border: 1px solid var(--km-border);
}
.knowledge-card-actions > button:not(.primary):enabled:hover,
.knowledge-card-footer > button.knowledge-card-counts:enabled:hover {
  background: #e8eeff;
  border-color: #a8b9ed;
}
.knowledge-card-actions .card-more {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--km-border);
  list-style: none;
}
.card-more::after {
  content: '';
  width: 6px;
  height: 6px;
  border: solid currentColor;
  border-width: 0 1.5px 1.5px 0;
  transform: translateY(-2px) rotate(45deg);
}
.knowledge-card-actions:has(:popover-open) .card-more::after {
  transform: translateY(2px) rotate(225deg);
}
.knowledge-card-actions:has(:popover-open) .card-more,
.card-more:hover {
  background: #f4f5fb;
}
.card-extra-actions {
  position: fixed;
  inset: auto;
  position-area: bottom span-left;
  position-try-fallbacks: flip-block;
  justify-self: end;
  min-width: 132px;
  margin: 4px 0;
  gap: 2px;
  padding: 4px;
  border: 1px solid var(--km-border);
  border-radius: 9px;
  color: inherit;
  background: white;
  box-shadow: 0 6px 22px rgb(32 36 58 / 14%);
}
.card-extra-actions:popover-open {
  display: grid;
}
.card-extra-actions button {
  border-color: transparent;
  text-align: left;
}
.card-extra-actions button.primary {
  background: white;
  color: #314fbd;
  border-color: transparent;
}
.card-extra-actions button:enabled:hover,
.card-extra-actions button:focus-visible {
  background: #eff3ff;
  color: #314fbd;
}
.knowledge-image-empty {
  font-size: 12px;
}
@container (max-width: 520px) {
  .knowledge-card-body {
    grid-column: 2 / -1;
    padding-left: 17px;
  }
  .knowledge-card-actions {
    grid-column: 2 / -1;
    justify-content: start;
    margin: 8px 0 0 17px;
  }
}
/*
 * 图片条是唯一允许横向滚动的区域。若允许在条内拖选文字，按住左键往旁边拖时
 * Chromium 会为扩展选区自动横向滚动它（实测一次拖动滚出 2800px+），表现为内容被拖走、往旁边扩展。
 * 条内只有文件名/状态短标签，禁止拖选与图片原生拖拽；滚动条、滚轮和触控板横滑照常可用。
 */
.knowledge-card-image-training {
  display: flex;
  flex-wrap: nowrap;
  gap: 10px;
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior-x: contain;
  padding: 6px 0;
  user-select: none;
  -webkit-user-select: none;
}
.knowledge-card-image-training :deep(img) {
  -webkit-user-drag: none;
}
.knowledge-card-image-training article {
  display: flex;
  flex: 0 0 104px;
  flex-direction: column;
  gap: 3px;
  overflow: hidden;
}
.knowledge-card-image-training small,
.knowledge-card-image-training p {
  overflow-wrap: anywhere;
  font-size: 11px;
}
.knowledge-card-image-training .knowledge-image-description {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}
.knowledge-card-image-training .knowledge-image-description.expanded {
  display: block;
  overflow: visible;
  -webkit-line-clamp: unset;
}
.knowledge-card-image-training .knowledge-image-description-toggle {
  min-height: 0;
  padding: 0;
  font-size: 11px;
  color: var(--km-muted, #606266);
  background: transparent;
  border: 0;
  border-radius: 0;
}
.knowledge-card-image-training .knowledge-image-description-toggle:hover {
  color: #2864e8;
  background: transparent;
}
</style>
