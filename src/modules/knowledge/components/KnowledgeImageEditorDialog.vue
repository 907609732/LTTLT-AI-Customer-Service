<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'
import Xlian from './xlian/xlian.vue'
import { PRODUCT_TRAINING_PROMPT } from '@/shared/knowledge/product-training-input'
import type { ProductOrganizeRead } from '@/shared/contracts/knowledge-pipeline'
import type { PlatformImageNote, PlatformImageNoteSave } from '../platform-image-notes'

const props = defineProps<{
  images: PlatformImageNote[]
  loadAsset(id: string): Promise<string>
  saveDescription(item: PlatformImageNoteSave): Promise<{ saved: number }>
  trainImage(item: Omit<PlatformImageNoteSave, 'description'>): Promise<{ description: string }>
  readOnly?: boolean
  highlightedSourceId?: string
  trainingJson: string
  trainProduct(): Promise<{ content: string }>
  trainingReview(): Promise<ProductOrganizeRead>
  trainingSave(input: {
    expectedJobRevision: number
    text: string
  }): Promise<{ jobId: string; revision: number }>
  trainingApprove(): Promise<{
    jobId: string
    publishedVersionId: string
    previousPublishedVersionId: string | null
  }>
  trainingWithdraw(): Promise<{ jobId: string; withdrawn: true }>
}>()
const emit = defineEmits<{ changed: [] }>()

interface ImageDraft {
  sourceRevision: number
  text: string
  baseline: string
  saved: boolean
  error: string
  modelDescription?: string
}
const drafts = reactive(new Map<string, ImageDraft>())
const rows = computed(() =>
  props.images.flatMap((image) => {
    const draft = drafts.get(image.sourceId)
    return draft ? [{ image, draft }] : []
  }),
)
const saving = ref('')
const trainingImage = ref('')
const confirmingImage = ref('')
const hasUnsavedDescriptions = computed(() =>
  rows.value.some(({ draft }) => draft.text.trim() !== draft.baseline),
)

watch(
  () => props.images,
  (images) => {
    const active = new Set(images.map((image) => image.sourceId))
    for (const id of drafts.keys()) if (!active.has(id)) drafts.delete(id)
    for (const image of images) {
      const existing = drafts.get(image.sourceId)
      const unsaved = existing && existing.text.trim() !== existing.baseline
      if (existing?.sourceRevision === image.sourceRevision) {
        if (unsaved || saving.value === image.sourceId || trainingImage.value === image.sourceId)
          continue
      }
      drafts.set(image.sourceId, {
        sourceRevision: image.sourceRevision,
        text: unsaved ? existing.text : image.description,
        baseline: image.description,
        saved: false,
        error: unsaved ? '平台图片已更新，请核对图片后再保存说明。' : '',
        modelDescription:
          existing?.sourceRevision === image.sourceRevision ? existing.modelDescription : undefined,
      })
    }
  },
  { immediate: true },
)

const groupLabels: Record<string, string> = {
  carousel: '主图资料',
  detail: '详情页图片',
  sku: 'SKU 资料',
}
const imageLabel = (image: PlatformImageNote) =>
  [groupLabels[image.group] || '平台图片', image.skuId ? 'SKU ' + image.skuId : '']
    .filter(Boolean)
    .join(' · ')
function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .trim()
}

async function save(image: PlatformImageNote, draft: ImageDraft) {
  const description = draft.text.trim()
  if (
    props.readOnly ||
    saving.value ||
    trainingImage.value ||
    productTraining.value ||
    !image.assetId ||
    !description ||
    description === draft.baseline
  )
    return
  saving.value = image.sourceId
  draft.error = ''
  try {
    const result = await props.saveDescription({
      sourceId: image.sourceId,
      description,
      expectedSourceRevision: image.sourceRevision,
      expectedAssetId: image.assetId,
    })
    if (result.saved !== 1) throw Error('图片说明未保存，请重试。')
    draft.baseline = description
    draft.saved = true
  } catch (error) {
    draft.error = errorText(error) || '保存失败，请重试。'
  } finally {
    saving.value = ''
  }
}

async function train(image: PlatformImageNote, draft: ImageDraft) {
  if (
    props.readOnly ||
    saving.value ||
    trainingImage.value ||
    productTraining.value ||
    !image.assetId ||
    draft.text.trim() !== draft.baseline ||
    confirmingImage.value !== image.sourceId
  )
    return
  confirmingImage.value = ''
  trainingImage.value = image.sourceId
  draft.error = ''
  try {
    const result = await props.trainImage({
      sourceId: image.sourceId,
      expectedSourceRevision: image.sourceRevision,
      expectedAssetId: image.assetId,
    })
    if (drafts.get(image.sourceId) === draft) draft.modelDescription = result.description
  } catch (error) {
    draft.error = errorText(error) || '训练失败，请重试。'
  } finally {
    trainingImage.value = ''
  }
}

function prepareClose() {
  if (
    saving.value ||
    trainingImage.value ||
    productTraining.value ||
    trainingSaving.value ||
    trainingApproving.value
  )
    throw Error('正在处理详情页资料，请完成后再离开。')
  if (
    (hasUnsavedDescriptions.value || trainingDirty.value) &&
    !window.confirm('详情页资料有未保存的修改。放弃修改并离开？')
  )
    throw Error('请先保存详情页资料。')
}
defineExpose({ prepareClose })

const previewOpen = ref(false)
const trainingJsonText = computed(() => props.trainingJson?.trim() ?? '')
const trainingPrompt = PRODUCT_TRAINING_PROMPT
const productTraining = ref(false)
const productResult = ref('')
const productError = ref('')
// 训练稿审核：AI原文保存后由 xlian 展示，保存修改/通过审核/撤回均写回主进程。
const trainingHasResult = ref(false)
const trainingText = ref('')
const trainingApproved = ref(false)
const trainingRevision = ref(0)
const trainingSaving = ref(false)
const trainingApproving = ref(false)
const trainingDirty = ref(false)
const trainingNotice = ref('')
const trainingError = ref('')
function openTrainingPreview() {
  if (previewOpen.value || hasUnsavedDescriptions.value || saving.value || trainingImage.value)
    return
  productResult.value = ''
  productError.value = ''
  previewOpen.value = true
  void loadTrainingReview()
}
function closeTrainingPreview() {
  if (productTraining.value || trainingSaving.value || trainingApproving.value) return
  if (trainingDirty.value && !window.confirm('训练稿有未保存的修改。放弃修改并收起？')) return
  resetTrainingReview()
  previewOpen.value = false
}
function resetTrainingReview() {
  trainingHasResult.value = false
  trainingText.value = ''
  trainingApproved.value = false
  trainingRevision.value = 0
  trainingSaving.value = false
  trainingApproving.value = false
  trainingDirty.value = false
  trainingNotice.value = ''
  trainingError.value = ''
}
/** 打开预览时先读已保存训练稿；读取失败只提示，不伪造空正文。 */
async function loadTrainingReview() {
  try {
    const result = await props.trainingReview()
    if (
      !result.jobId ||
      result.status !== 'succeeded' ||
      !result.text.trim() ||
      result.revision === null
    ) {
      resetTrainingReview()
      return
    }
    trainingText.value = result.text
    trainingApproved.value = result.approved
    trainingRevision.value = result.revision
    trainingHasResult.value = true
    trainingDirty.value = false
  } catch (error) {
    trainingError.value = errorText(error)
  }
}
async function saveTrainingText() {
  if (
    !trainingDirty.value ||
    trainingSaving.value ||
    trainingApproving.value ||
    trainingApproved.value ||
    props.readOnly
  )
    return
  if (!trainingRevision.value) {
    trainingError.value = '训练稿版本未知，请重新打开训练结果后再保存'
    return
  }
  trainingSaving.value = true
  trainingError.value = ''
  try {
    const result = await props.trainingSave({
      expectedJobRevision: trainingRevision.value,
      text: trainingText.value,
    })
    trainingRevision.value = result.revision
    trainingDirty.value = false
    trainingNotice.value = '已保存修改；尚未发布，点击“通过审核”后按当前正文发布。'
    emit('changed')
  } catch (error) {
    trainingError.value = errorText(error)
  } finally {
    trainingSaving.value = false
  }
}
async function toggleTrainingApproval() {
  if (props.readOnly || trainingApproving.value || trainingSaving.value || trainingDirty.value)
    return
  if (!trainingHasResult.value) return
  trainingApproving.value = true
  trainingError.value = ''
  try {
    if (trainingApproved.value) {
      await props.trainingWithdraw()
      trainingApproved.value = false
      trainingNotice.value = '已撤回本次训练正式包；该商品不会回退使用旧商品知识。'
    } else {
      const result = await props.trainingApprove()
      trainingApproved.value = true
      trainingNotice.value = result.previousPublishedVersionId
        ? '已通过审核并发布为正式商品知识，替换了上一正式包；撤回只撤回本次正式包。'
        : '已通过审核并发布为正式商品知识；接待与试问将按该正式包回答。'
    }
    if (props.trainingReview) {
      try {
        const next = await props.trainingReview()
        if (next.jobId && next.status === 'succeeded' && next.revision !== null)
          trainingRevision.value = next.revision
      } catch {
        // 审核/撤回本身已成功；版本刷新失败只让下一次保存报冲突。
      }
    }
    emit('changed')
  } catch (error) {
    trainingError.value = errorText(error)
  } finally {
    trainingApproving.value = false
  }
}
async function runProductTraining() {
  if (
    props.readOnly ||
    productTraining.value ||
    trainingImage.value ||
    !trainingJsonText.value ||
    saving.value ||
    hasUnsavedDescriptions.value
  )
    return
  productTraining.value = true
  productError.value = ''
  try {
    const result = await props.trainProduct()
    productResult.value = result.content
    await loadTrainingReview()
  } catch (error) {
    productError.value = errorText(error) || '训练失败，请稍后重试'
  } finally {
    productTraining.value = false
  }
}
</script>

<template>
  <section class="platform-learning-materials" aria-label="详情页资料">
    <header class="platform-learning-heading">
      <h3>详情页资料</h3>
      <button
        v-if="trainingJson"
        type="button"
        :disabled="Boolean(saving || trainingImage) || hasUnsavedDescriptions"
        @click="openTrainingPreview"
      >
        整件商品快速训练
      </button>
    </header>
    <p v-if="!rows.length" class="knowledge-muted">暂无平台图片资料。</p>
    <article
      v-for="({ image, draft }, index) in rows"
      :key="image.sourceId"
      class="platform-image-card"
      :class="{ 'platform-image-highlighted': image.sourceId === highlightedSourceId }"
    >
      <div class="platform-image-preview">
        <KnowledgeThumbnail v-if="image.assetId" :asset-id="image.assetId" :load="loadAsset" />
        <span v-else>图片不可用</span>
      </div>
      <div class="platform-image-fields">
        <div class="platform-image-meta">
          <b>{{ index + 1 }}. {{ imageLabel(image) }}</b>
          <span v-if="image.imagePath" class="platform-image-path">{{ image.imagePath }}</span>
          <span class="platform-image-status">{{
            draft.saved
              ? '已审核'
              : draft.modelDescription && image.status === '暂未进行AI训练'
                ? '已理解，待审核'
                : image.status
          }}</span>
        </div>
        <div class="platform-image-edit">
          <textarea
            v-model="draft.text"
            :aria-label="'第 ' + (index + 1) + ' 张图片的训练说明'"
            maxlength="30000"
            rows="2"
            placeholder="输入训练状态、图片卖点或文字说明"
            :disabled="
              readOnly ||
              !image.assetId ||
              saving === image.sourceId ||
              trainingImage === image.sourceId
            "
          />
          <button
            type="button"
            class="primary"
            :disabled="
              readOnly ||
              Boolean(saving) ||
              Boolean(trainingImage) ||
              productTraining ||
              !image.assetId ||
              !draft.text.trim() ||
              draft.text.trim() === draft.baseline
            "
            @click="save(image, draft)"
          >
            {{ saving === image.sourceId ? '保存中…' : '保存' }}
          </button>
          <button
            type="button"
            :disabled="
              readOnly ||
              Boolean(saving || trainingImage) ||
              productTraining ||
              !image.assetId ||
              draft.text.trim() !== draft.baseline
            "
            @click="confirmingImage = image.sourceId"
          >
            {{ trainingImage === image.sourceId ? '训练中…' : '单独训练' }}
          </button>
        </div>
        <div v-if="confirmingImage === image.sourceId" class="platform-image-confirm">
          <span>将使用此图进行 AI 训练，可能产生费用。</span>
          <button type="button" class="primary" @click="train(image, draft)">确认训练</button>
          <button type="button" @click="confirmingImage = ''">取消</button>
        </div>
        <details
          v-if="image.modelDescription || draft.modelDescription"
          class="platform-image-result"
        >
          <summary>查看 AI 训练结果</summary>
          <p>{{ image.modelDescription || draft.modelDescription }}</p>
          <button
            type="button"
            :disabled="
              readOnly || Boolean(saving || trainingImage) || draft.text.trim() !== draft.baseline
            "
            @click="draft.text = image.modelDescription || draft.modelDescription || ''"
          >
            填入说明
          </button>
        </details>
        <p v-if="draft.error || image.error" class="knowledge-alert error" role="alert">
          {{ draft.error || image.error }}
        </p>
        <small v-else-if="draft.saved && draft.text.trim() === draft.baseline" role="status"
          >已保存</small
        >
      </div>
    </article>
    <section v-if="previewOpen" class="kie-preview" aria-label="训练资料预览">
      <header class="kie-preview-head">
        <div class="kie-preview-title">
          <h3>整件商品训练资料</h3>
          <p>
            提示词与商品 JSON
            会一并发送给模型；训练出的知识库会保存为待审核稿，可在此保存修改、通过或撤回审核。
          </p>
        </div>
        <button type="button" @click="closeTrainingPreview">收起</button>
      </header>
      <div v-if="trainingJsonText" class="kie-preview-body">
        <section class="kie-preview-block">
          <h4>提示词</h4>
          <pre class="kie-preview-pre">{{ trainingPrompt }}</pre>
        </section>
        <section class="kie-preview-block">
          <h4>商品知识库 JSON</h4>
          <pre class="kie-preview-pre">{{ trainingJsonText }}</pre>
        </section>
        <section class="kie-preview-block">
          <h4>训练完成的 AI 知识库</h4>
          <Xlian
            v-if="trainingHasResult"
            :text="trainingText"
            :approved="trainingApproved"
            :has-result="trainingHasResult"
            :saving="trainingSaving"
            :approving="trainingApproving"
            :dirty="trainingDirty"
            :read-only="readOnly"
            close-label="收起训练结果"
            :error="trainingError || productError"
            :notice="trainingNotice"
            @update:text="trainingText = $event"
            @dirty="trainingDirty = true"
            @save="saveTrainingText"
            @toggle-approval="toggleTrainingApproval"
            @close="closeTrainingPreview"
          />
          <pre v-else-if="productResult" class="kie-preview-pre kie-preview-result">{{
            productResult
          }}</pre>
          <p v-else-if="productTraining" class="kie-preview-placeholder">正在请求模型，请稍候…</p>
          <p v-else-if="productError" class="kie-preview-error" role="alert">
            {{ productError }}
          </p>
          <p v-else class="kie-preview-placeholder">
            点击「开始训练」后，模型返回的知识库会显示在这里。
          </p>
        </section>
      </div>
      <p v-else class="kie-preview-empty">
        暂无可用于训练的原始资料；请先在商品卡补充采集平台资料后再开始训练。
      </p>
      <footer class="kie-preview-foot">
        <span class="kie-preview-warn">输入预算无上限；将调用一次模型，可能产生费用。</span>
        <div class="kie-preview-actions">
          <button @click="closeTrainingPreview">取消</button>
          <button
            class="kie-primary"
            :disabled="
              readOnly ||
              !trainingJsonText ||
              productTraining ||
              Boolean(trainingImage) ||
              Boolean(saving) ||
              hasUnsavedDescriptions
            "
            @click="runProductTraining"
          >
            {{ productTraining ? '训练中…' : '开始训练' }}
          </button>
        </div>
      </footer>
    </section>
  </section>
</template>

<style scoped>
.platform-learning-materials {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.platform-learning-heading,
.platform-image-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
}
.platform-learning-heading {
  justify-content: space-between;
}
.platform-learning-heading h3,
.kie-preview h3,
.kie-preview h4 {
  margin: 0;
}
.platform-image-card,
.kie-preview {
  padding: 12px;
  border: 1px solid var(--ui-border, #e5e7eb);
  border-radius: 10px;
  background: #fff;
}
.platform-image-card {
  display: grid;
  grid-template-columns: clamp(56px, 10vw, 92px) minmax(0, 1fr);
  gap: 12px;
}
.platform-image-highlighted {
  border-color: #96acf4;
}
.platform-image-preview {
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  align-self: start;
  background: #f5f7fb;
  border-radius: 8px;
  overflow: hidden;
  color: #6b7280;
  font-size: 12px;
}
.platform-image-preview :deep(.knowledge-thumbnail) {
  width: 100%;
  height: 100%;
  margin: 0;
}
.platform-image-preview :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.platform-image-fields {
  display: grid;
  align-content: start;
  gap: 7px;
  min-width: 0;
}
.platform-image-meta {
  font-size: 13px;
}
.platform-image-path {
  color: #5f6b7a;
  overflow-wrap: anywhere;
  min-width: 0;
}
.platform-image-status {
  color: #315bcc;
  background: #eef3ff;
  padding: 1px 6px;
  border-radius: 4px;
  white-space: nowrap;
}
.platform-image-edit {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: start;
  gap: 8px;
}
.platform-image-edit textarea {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 54px;
  padding: 8px;
  border: 1px solid #dce2ea;
  border-radius: 6px;
  color: inherit;
  font: inherit;
  resize: vertical;
}
.platform-image-edit button {
  white-space: nowrap;
}
.platform-image-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.platform-image-result p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 600px) {
  .platform-image-edit {
    grid-template-columns: 1fr auto;
  }
  .platform-image-edit textarea {
    grid-column: 1 / -1;
  }
}
.platform-image-fields p {
  margin: 0;
}
.kie-preview {
  display: grid;
  gap: 12px;
}
.kie-preview-head,
.kie-preview-foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: start;
  gap: 8px;
}
.kie-preview-head p {
  margin: 6px 0 0;
}
.kie-preview-body {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.kie-preview-pre {
  max-height: 240px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.kie-preview-actions {
  display: flex;
  gap: 8px;
}
</style>
