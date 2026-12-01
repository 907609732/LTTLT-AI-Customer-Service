<script setup lang="ts">
import type { KnowledgeProductCard, KnowledgeJob } from '@/shared/contracts/knowledge'
import { isRecoverableKnowledgeJob } from '@/shared/knowledge-progress'
import { sourceLabel } from '../manager-labels'
import type { KnowledgePipelineInput } from '@/shared/contracts/knowledge-pipeline'
import KnowledgeJobProgress from './KnowledgeJobProgress.vue'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'
import { ref } from 'vue'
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
function learningActive(row: KnowledgeProductCard) {
  const job = learningJob(row)
  return !!job && ['queued', 'running', 'paused', 'needs-confirmation'].includes(job.status)
}
function visibleImages(row: KnowledgeProductCard) {
  const ids = row.imageAssetIds?.length
    ? row.imageAssetIds
    : row.sourceSummary.thumbnailAssetId
      ? [row.sourceSummary.thumbnailAssetId]
      : []
  return [...new Set(ids)].slice(0, 3)
}
const emit = defineEmits<{
  'job-action': [input: KnowledgePipelineInput]
  select: [id: string, checked: boolean]
  edit: [row: KnowledgeProductCard, trigger?: HTMLElement]
  knowledge: [row: KnowledgeProductCard]
  training: [row: KnowledgeProductCard]
  learn: [row: KnowledgeProductCard]
  ocr: [row: KnowledgeProductCard]
  remove: [row: KnowledgeProductCard]
  sources: [row: KnowledgeProductCard]
  images: [row: KnowledgeProductCard]
  backup: [canonicalId: string]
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
  <article v-for="(row, index) in products" :key="row.binding.id" class="knowledge-card">
    <input
      type="checkbox"
      :aria-label="`选择${row.canonical.title}`"
      :checked="selection.includes(row.binding.id)"
      @change="emit('select', row.binding.id, ($event.target as HTMLInputElement).checked)"
    />
    <div class="knowledge-card-body">
      <div class="knowledge-card-heading">
        <b
          ><span class="knowledge-card-number">{{ page * 20 + index + 1 }}</span>
          {{ row.displayTitle || row.binding.title || row.canonical.title }}</b
        ><span class="badge">{{ row.binding.productId }}</span
        ><span class="badge">{{
          row.sourceSummary.kinds.map(sourceLabel).join(' / ') || '手工录入'
        }}</span>
      </div>
      <p class="knowledge-card-summary">
        {{ row.summary || '暂无商品文案摘要，点击编辑补充。' }}
      </p>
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
      <div class="knowledge-card-media">
        <KnowledgeThumbnail
          v-for="assetId in visibleImages(row)"
          :key="assetId"
          :asset-id="assetId"
          :load="loadAsset"
        /><span v-if="!visibleImages(row).length" class="knowledge-image-empty">暂无来源图片</span
        ><button
          class="knowledge-card-counts"
          data-testid="product-knowledge"
          @click="emit('knowledge', row)"
        >
          {{ row.approved }} 条已审核 · {{ row.drafts }} 条草稿 ›
        </button>
        <KnowledgeJobProgress
          v-if="learningJob(row)"
          :job="learningJob(row)!"
          :pending="pending"
          compact
          @action="(input) => emit('job-action', input)"
        />
      </div>
      <div
        v-if="row.sourceSummary.imageTraining?.length"
        class="knowledge-card-image-training"
        aria-label="商品图片学习状态"
      >
        <article v-for="image in row.sourceSummary.imageTraining" :key="image.sourceId">
          <KnowledgeThumbnail v-if="image.assetId" :asset-id="image.assetId" :load="loadAsset" />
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
    </div>
    <div class="knowledge-card-actions">
      <button @click="emit('ocr', row)">识别图片文字</button>
      <button :disabled="!canLearn || pending || learningActive(row)" @click="emit('learn', row)">
        开始学习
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
        {{ approving === row.binding.id ? '审核中…' : '通过审核' }}</button
      ><button
        v-else
        type="button"
        class="knowledge-card-approve"
        :class="{ done: row.approved > 0 }"
        data-testid="knowledge-card-approve"
        disabled
        :title="row.approved ? '没有待审核的草稿，已审核内容 AI 可检索' : '暂无可审核的草稿'"
      >
        {{ row.approved ? '已审核' : '无草稿' }}</button
      ><button @click="emit('backup', row.canonical.id)">同款备份</button
      ><button
        data-testid="product-edit"
        @click="emit('edit', row, $event.currentTarget as HTMLElement)"
      >
        编辑</button
      ><button data-testid="product-training" @click="emit('training', row)">AI训练场</button
      ><button class="danger" @click="emit('remove', row)">解除关联</button
      ><button @click="emit('sources', row)">原始资料</button
      ><button type="button" class="primary" @click="emit('images', row)">整理知识库</button>
    </div>
  </article>
</template>

<style scoped>
.knowledge-card-number {
  color: #8a94a6;
  font-variant-numeric: tabular-nums;
  margin-right: 4px;
}
.knowledge-card-summary {
  display: -webkit-box;
  margin: 7px 0 5px !important;
  overflow: hidden;
  color: #4b5563;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}
.knowledge-card-meta {
  display: block;
  margin-bottom: 6px;
}
/* 按钮组可整颗换行，避免入口挤出窄屏卡片。 */
.knowledge-card-actions {
  flex-wrap: wrap;
  max-width: 420px;
  flex: 0 1 auto;
}
.knowledge-card-actions button {
  flex: none;
  white-space: nowrap;
}
.knowledge-card-approve.done:disabled {
  opacity: 1;
  color: #67c23a;
  border-color: #c2e7b0;
  background: #f0f9eb;
}
.knowledge-card-media {
  flex-wrap: nowrap;
  gap: 8px;
  overflow-x: auto;
}
.knowledge-card-media > button {
  flex: none;
  white-space: nowrap;
}
.knowledge-card-counts {
  color: #2453e8 !important;
  border-radius: 16px !important;
}
.knowledge-image-empty {
  width: 80px;
  font-size: 12px;
  flex: none;
}
@media (max-width: 1100px) {
  .knowledge-card-media {
    flex-wrap: wrap;
    overflow-x: visible;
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
