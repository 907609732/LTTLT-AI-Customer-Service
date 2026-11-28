<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'
import Xlian from './xlian/xlian.vue'
import { PRODUCT_TRAINING_PROMPT } from '@/shared/knowledge/product-training-input'
import type { ProductOrganizeRead } from '@/shared/contracts/knowledge-pipeline'

/** Card-level image projection; bytes stay in the asset service. */
interface ImageTrainingRow {
  sourceId: string
  assetId: string | null
  imagePath: string | null
  status: string
  description: string
  group: string
  position: number
}
interface DraftImage {
  key: string
  sourceId: string
  assetId: string | null
  filename: string
  originalFilename: string
  status: string
  description: string
  error: string
}
const DEFAULT_STATUS = '暂未进行AI训练'
const QUICK_STATUSES = ['暂未进行AI训练', '已人工标注', '图片理解完成', '忽略不训练'] as const
const props = defineProps<{
  title: string
  images: ImageTrainingRow[]
  loadAsset(id: string): Promise<string>
  saveDescriptions(items: { sourceId: string; description: string }[]): Promise<{ saved: number }>
  trainImage(sourceId: string): Promise<{ description: string }>
  /** 整件商品训练输入 JSON；由外层合并原始资料生成，缺失时预览提示暂无资料。 */
  trainingJson?: string
  /** 把提示词与训练 JSON 发给模型，返回 AI 生成的知识库文本；不落库。 */
  trainProduct?(): Promise<{ content: string }>
  /** 读取当前商品最近一次训练稿及审核状态；训练结果不随图片保存写入知识库。 */
  trainingReview?(): Promise<ProductOrganizeRead>
  trainingSave?(input: {
    expectedJobRevision: number
    text: string
  }): Promise<{ jobId: string; revision: number }>
  trainingApprove?(): Promise<{
    jobId: string
    publishedVersionId: string
    previousPublishedVersionId: string | null
  }>
  trainingWithdraw?(): Promise<{ jobId: string; withdrawn: true }>
}>()
const emit = defineEmits<{ close: []; training: []; changed: [] }>()
/**
 * 训练说明可以直接写入知识库；图片上传、文件名修改与状态标签仍是本地界面，
 * 未接入的能力点击时明确提示，不伪造写入成功。
 */
const draft = ref<DraftImage[]>(
  props.images.map((image, index) => ({
    key: `${image.sourceId}-${index}`,
    sourceId: image.sourceId,
    assetId: image.assetId,
    filename: image.imagePath ?? '',
    originalFilename: image.imagePath ?? '',
    status: image.status,
    description: image.description === DEFAULT_STATUS ? '' : image.description,
    error: '',
  })),
)
// 跳转前保留人工尚未保存的说明；已写入的单图理解不重复当作人工修改。
const savedDescriptions = ref(
  new Map(draft.value.map((image) => [image.sourceId, image.description])),
)
const hasUnsavedDescriptions = computed(() =>
  draft.value.some(
    (image) => image.description.trim() !== savedDescriptions.value.get(image.sourceId)?.trim(),
  ),
)
const batchText = ref('')
const notice = ref('')
const saving = ref(false)
const trainingKey = ref('')
const confirmKey = ref('')
const expandedKey = ref('')
const expandedText = ref('')
// 整件商品训练前的资料预览：先展示提示词与合并后的训练 JSON，发送模型后展示返回知识库。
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
const expandedImage = computed(() => draft.value.find((image) => image.key === expandedKey.value))
function openExpand(image: DraftImage) {
  if (trainingKey.value === image.key) return
  expandedKey.value = image.key
  expandedText.value = image.description
}
function applyExpand() {
  if (expandedImage.value) expandedImage.value.description = expandedText.value
  expandedKey.value = ''
}
function cancelExpand() {
  expandedKey.value = ''
}
function openTrainingPreview() {
  productResult.value = ''
  productError.value = ''
  previewOpen.value = true
  void loadTrainingReview()
}
function closeTrainingPreview() {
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
  if (!props.trainingReview) return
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
    !props.trainingSave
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
  if (trainingApproving.value || trainingSaving.value || trainingDirty.value) return
  if (!trainingHasResult.value) return
  trainingApproving.value = true
  trainingError.value = ''
  try {
    if (trainingApproved.value) {
      if (!props.trainingWithdraw) throw Error('撤回审核服务尚未接入')
      await props.trainingWithdraw()
      trainingApproved.value = false
      trainingNotice.value = '已撤回本次训练正式包；该商品不会回退使用旧商品知识。'
    } else {
      if (!props.trainingApprove) throw Error('通过审核服务尚未接入')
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
  if (productTraining.value || !trainingJsonText.value) return
  if (!props.trainProduct) {
    productError.value = '训练接口尚未接入。'
    return
  }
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
let noticeTimer: ReturnType<typeof setTimeout> | undefined
const editedCount = computed(() => draft.value.filter((image) => image.description.trim()).length)
function errorText(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error)
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .trim()
}
function tell(message: string) {
  notice.value = message
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (notice.value = ''), 2600)
}
function notWired(action: string) {
  tell(`「${action}」尚未接入，本次改动不会写入知识库。`)
}
function pad(index: number) {
  return String(index + 1).padStart(2, '0')
}
function applyBatch() {
  const text = batchText.value.trim()
  if (!text) {
    tell('请先输入要批量应用的说明文字。')
    return
  }
  draft.value.forEach((image) => (image.description = text))
  tell(`已将 ${draft.value.length} 张图片说明批量设为「${text}」。`)
}
function resetAll() {
  draft.value.forEach((image) => {
    image.status = DEFAULT_STATUS
    image.description = ''
  })
  batchText.value = ''
  tell('已全部恢复为「暂未进行AI训练」。')
}
function move(index: number, delta: number) {
  const target = index + delta
  if (target < 0 || target >= draft.value.length) return
  const current = draft.value[index]!
  draft.value[index] = draft.value[target]!
  draft.value[target] = current
}
function remove(index: number) {
  if (index < 0 || index >= draft.value.length) return
  draft.value.splice(index, 1)
}
function close() {
  emit('close')
}
async function save() {
  if (saving.value || trainingKey.value) return
  const items = draft.value
    .filter((image) => image.description.trim())
    .map((image) => ({ sourceId: image.sourceId, description: image.description.trim() }))
  if (!items.length) {
    tell('请先输入要写入知识库的图片训练说明。')
    return
  }
  saving.value = true
  try {
    const result = await props.saveDescriptions(items)
    for (const item of items) savedDescriptions.value.set(item.sourceId, item.description)
    const renamed = draft.value.some(
      (image) => image.filename.trim() && image.filename.trim() !== image.originalFilename,
    )
    tell(
      `已写入知识库 ${result.saved} 张图片训练说明。${renamed ? '（文件名修改尚未接入，未保存）' : ''}`,
    )
  } catch (error) {
    tell(errorText(error) || '写入知识库失败，请稍后重试')
  } finally {
    saving.value = false
  }
}
function requestTrain(image: DraftImage) {
  if (trainingKey.value || saving.value) return
  confirmKey.value = confirmKey.value === image.key ? '' : image.key
}
async function confirmTrain(image: DraftImage) {
  confirmKey.value = ''
  trainingKey.value = image.key
  image.error = ''
  try {
    const result = await props.trainImage(image.sourceId)
    image.description = result.description
    savedDescriptions.value.set(image.sourceId, result.description)
    tell(
      `图片理解已保存，尚未发布：${image.filename || image.sourceId}。请在商品综合知识包中融合并审核。`,
    )
  } catch (error) {
    image.error = errorText(error) || '训练失败，请稍后重试'
    tell(image.error)
  } finally {
    trainingKey.value = ''
  }
}
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (previewOpen.value) {
    previewOpen.value = false
    return
  }
  if (expandedKey.value) {
    expandedKey.value = ''
    return
  }
  close()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (noticeTimer) clearTimeout(noticeTimer)
})
</script>
<template>
  <div class="knowledge-image-editor-backdrop" @click.self="close">
    <section
      class="knowledge-image-editor"
      role="dialog"
      aria-modal="true"
      aria-label="编辑图片与AI训练内容"
    >
      <header class="kie-head">
        <div class="kie-head-text">
          <h2>编辑图片与AI训练内容</h2>
          <p>{{ title }} · 共 {{ draft.length }} 张图片</p>
        </div>
        <button class="kie-icon" aria-label="关闭编辑弹窗" @click="close">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M4 4L12 12M12 4L4 12"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </header>

      <div class="kie-toolbar" role="toolbar" aria-label="图片批量操作">
        <div class="kie-tool-group" aria-label="添加图片">
          <button class="kie-primary" @click="notWired('添加图片')">+ 添加图片</button>
          <button @click="notWired('上传本地图片')">上传本地图片</button>
        </div>
        <div class="kie-tool-group kie-tool-batch" aria-label="批量说明">
          <input
            v-model="batchText"
            class="kie-batch"
            type="text"
            placeholder="批量设置所有图片说明文字..."
            @keyup.enter="applyBatch"
          />
          <button class="kie-soft" @click="applyBatch">批量应用</button>
          <button @click="resetAll">全部恢复暂未进行AI训练</button>
        </div>
        <span class="kie-stats">已编辑 {{ editedCount }} / {{ draft.length }} 张</span>
      </div>

      <div class="kie-training">
        <div>
          <b>整件商品综合学习</b>
          <p>
            {{
              hasUnsavedDescriptions
                ? '有未保存的图片说明，请先保存修改，再进入商品训练。'
                : '融合图片与商品资料生成知识包；进入后先估算并确认预算。'
            }}
          </p>
        </div>
        <div class="kie-training-actions">
          <button
            class="kie-soft kie-train"
            data-testid="image-editor-start-training"
            :disabled="saving || Boolean(trainingKey) || hasUnsavedDescriptions"
            @click="openTrainingPreview"
          >
            开始训练
          </button>
          <button
            class="kie-primary"
            data-testid="image-editor-product-training"
            :disabled="saving || Boolean(trainingKey) || hasUnsavedDescriptions"
            @click="emit('training')"
          >
            商品训练
          </button>
        </div>
      </div>

      <div class="kie-list">
        <slot name="before-images" />
        <article v-for="(image, index) in draft" :key="image.key" class="kie-card">
          <div class="kie-thumb-col">
            <button class="kie-thumb" title="更换本地图片" @click="notWired('更换图片')">
              <KnowledgeThumbnail
                v-if="image.assetId"
                :asset-id="image.assetId"
                :load="loadAsset"
              />
              <span v-else class="kie-thumb-empty">
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <rect
                    x="2.5"
                    y="3.5"
                    width="15"
                    height="13"
                    rx="2"
                    stroke="currentColor"
                    stroke-width="1.3"
                  />
                  <circle cx="7" cy="7.5" r="1.2" fill="currentColor" />
                  <path
                    d="M3.5 14L7.2 10.5L10 13L13 10L16.5 13.8"
                    stroke="currentColor"
                    stroke-width="1.3"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
                <small>图 {{ pad(index) }}</small>
              </span>
              <span class="kie-thumb-overlay">更换图片</span>
            </button>
            <button v-if="image.assetId" class="kie-thumb-action" @click="notWired('恢复占位图')">
              恢复占位图
            </button>
            <button
              v-else
              class="kie-thumb-action kie-thumb-action--brand"
              @click="notWired('上传图片')"
            >
              上传图片
            </button>
          </div>

          <div class="kie-fields">
            <div class="kie-row">
              <span class="kie-index">#{{ pad(index) }}</span>
              <input
                v-model="image.filename"
                class="kie-name"
                type="text"
                placeholder="输入图片文件名，例如 images/carousel_01.jpg"
              />
              <div class="kie-move" role="group" aria-label="图片操作">
                <button
                  class="kie-step"
                  :disabled="index === 0"
                  :title="index === 0 ? '已是第一张' : '上移一位'"
                  @click="move(index, -1)"
                >
                  ↑ 上移
                </button>
                <button
                  class="kie-step"
                  :disabled="index === draft.length - 1"
                  :title="index === draft.length - 1 ? '已是最后一张' : '下移一位'"
                  @click="move(index, 1)"
                >
                  ↓ 下移
                </button>
                <button class="kie-danger" @click="remove(index)">删除</button>
                <button
                  class="kie-primary kie-train"
                  :disabled="trainingKey === image.key || Boolean(confirmKey)"
                  @click="requestTrain(image)"
                >
                  {{ trainingKey === image.key ? '训练中…' : '开始训练' }}
                </button>
              </div>
            </div>

            <div class="kie-tags" role="group" aria-label="AI训练状态">
              <span class="kie-tags-label">AI训练状态</span>
              <button
                v-for="option in QUICK_STATUSES"
                :key="option"
                :class="['kie-tag', { active: image.status === option }]"
                @click="image.status = option"
              >
                {{ option }}
              </button>
            </div>

            <textarea
              v-model="image.description"
              class="kie-textarea"
              :disabled="trainingKey === image.key"
              readonly
              rows="2"
              placeholder="输入AI训练状态或图片卖点/文字说明（默认：暂未进行AI训练）"
              title="点击展开编辑训练说明"
              @click="openExpand(image)"
              @focus="openExpand(image)"
            />
            <div v-if="confirmKey === image.key" class="kie-confirm" role="alert">
              <span>将调用模型 1 次描述这张图片，可能产生费用。</span>
              <button class="kie-soft" @click="confirmTrain(image)">确认开始训练</button>
              <button @click="confirmKey = ''">取消</button>
            </div>
            <p v-if="image.error" class="kie-error" role="alert">{{ image.error }}</p>
          </div>
        </article>

        <p v-if="!draft.length" class="kie-empty">
          当前商品暂无图片。<br />
          可点击上方「+ 添加图片」或「上传本地图片」进行添加。
        </p>

        <aside class="kie-note" role="note" aria-label="补充说明">
          <div class="kie-note-head">
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.4" />
              <path d="M8 7.2V11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
              <circle cx="8" cy="5.1" r="0.9" fill="currentColor" />
            </svg>
            <b>补充说明</b>
          </div>
          <ul>
            <li>图片顺序即商品主图的展示顺序，可用「上移 / 下移」随时调整。</li>
            <li>批量说明与单张说明仅在当前弹窗内生效，点击「保存修改」后才会写入知识库。</li>
            <li>单张训练会调用模型 1 次并可能产生费用，请确认后再开始。</li>
            <li>AI 训练状态标签与文件名修改当前仅作界面预览，保存后不写入知识库。</li>
          </ul>
        </aside>
      </div>

      <footer class="kie-foot">
        <span class="kie-foot-hint">{{
          notice || '保存会把训练说明直接写入知识库；状态标签与文件名修改仍是界面预览。'
        }}</span>
        <div class="kie-foot-actions">
          <button @click="close">取消</button>
          <button class="kie-primary" :disabled="saving" @click="save()">
            {{ saving ? '写入中…' : '保存修改' }}
          </button>
        </div>
      </footer>

      <div v-if="expandedImage" class="kie-expand">
        <header class="kie-expand-head">
          <div class="kie-expand-title">
            <h3>编辑训练说明</h3>
            <p>#{{ pad(draft.indexOf(expandedImage)) }} {{ expandedImage.filename }}</p>
          </div>
          <div class="kie-expand-actions">
            <button @click="cancelExpand">取消</button>
            <button class="kie-primary" @click="applyExpand">保存</button>
          </div>
        </header>
        <textarea
          v-model="expandedText"
          class="kie-expand-text"
          placeholder="输入AI训练状态或图片卖点/文字说明（默认：暂未进行AI训练）"
        />
        <footer class="kie-expand-foot">
          <span>{{ expandedText.length }} 字</span>
          <span>保存后回到弹窗，再点「保存修改」才会写入知识库。</span>
        </footer>
      </div>

      <div
        v-if="previewOpen"
        class="kie-preview"
        role="dialog"
        aria-modal="true"
        aria-label="训练资料预览"
      >
        <header class="kie-preview-head">
          <div class="kie-preview-title">
            <h3>整件商品训练资料</h3>
            <p>
              提示词与商品 JSON
              会一并发送给模型；训练出的知识库会保存为待审核稿，可在此保存修改、通过或撤回审核。
            </p>
          </div>
          <button class="kie-icon" aria-label="关闭训练资料预览" @click="closeTrainingPreview">
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M4 4L12 12M12 4L4 12"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
              />
            </svg>
          </button>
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
              :disabled="!trainingJsonText || productTraining"
              @click="runProductTraining"
            >
              {{ productTraining ? '训练中…' : '开始训练' }}
            </button>
          </div>
        </footer>
      </div>
    </section>
  </div>
</template>
<style scoped>
.knowledge-image-editor-backdrop {
  position: fixed;
  inset: 0;
  z-index: 45;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  overflow: hidden;
  background: rgb(0 0 0 / 40%);
}
.knowledge-image-editor {
  display: flex;
  width: 100%;
  min-width: 0;
  max-width: 960px;
  max-height: calc(100vh - 32px);
  position: relative;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
  box-shadow: 0 25px 50px -12px rgb(0 0 0 / 0.25);
  animation: kie-fade-in 0.16s ease-out;
}
@keyframes kie-fade-in {
  from {
    opacity: 0;
    transform: scale(0.98) translateY(6px);
  }
  to {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}
.knowledge-image-editor .kie-head {
  display: flex;
  flex: none;
  align-items: flex-start;
  justify-content: space-between;
  padding: 16px 20px;
  background: #fff;
  border-bottom: 1px solid #e5e7eb;
}
.knowledge-image-editor .kie-head-text {
  min-width: 0;
  padding-right: 16px;
}
.knowledge-image-editor h2 {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.4;
  color: #1f2937;
}
.knowledge-image-editor .kie-head-text p {
  margin-top: 4px;
  overflow: hidden;
  font-size: 12.5px;
  color: #6b7280;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.knowledge-image-editor button.kie-icon {
  display: flex;
  width: 32px;
  height: 32px;
  flex: none;
  align-items: center;
  justify-content: center;
  padding: 0;
  color: #6b7280;
  background: transparent;
  border: 0;
  border-radius: 8px;
}
.knowledge-image-editor button.kie-icon:hover {
  color: #1f2937;
  background: #f3f4f6;
}
.knowledge-image-editor .kie-icon svg {
  width: 16px;
  height: 16px;
}
.knowledge-image-editor .kie-toolbar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  min-width: 0;
  padding: 10px 20px;
  background: #f7f8fa;
  border-bottom: 1px solid #e5e7eb;
}
.knowledge-image-editor .kie-training {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 20px;
  border-bottom: 1px solid #e5e7eb;
}
.knowledge-image-editor .kie-training-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.knowledge-image-editor .kie-training p {
  margin-top: 4px;
  font-size: 12px;
  color: #6b7280;
}
/* 工具条分三组：添加/上传 | 批量说明 | 已编辑计数（靠右）。窄屏时整组换行，组内不溢出。 */
.knowledge-image-editor .kie-tool-group {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
}
.knowledge-image-editor .kie-tool-batch {
  flex: 1 1 360px;
  flex-wrap: nowrap;
  padding-left: 12px;
  border-left: 1px solid #e5e7eb;
}
.knowledge-image-editor .kie-tool-batch > button {
  flex: none;
}
.knowledge-image-editor button {
  min-height: 32px;
  padding: 0 12px;
  font-size: 12.5px;
  color: #374151;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}
.knowledge-image-editor button:hover:not(:disabled) {
  background: #f9fafb;
}
.knowledge-image-editor button:disabled {
  color: #c0c4cc;
  background: #f3f4f6;
  border-color: #eceef1;
  border-style: dashed;
  cursor: not-allowed;
}
.knowledge-image-editor button.kie-primary {
  font-weight: 500;
  color: #fff;
  background: #2563eb;
  border-color: #2563eb;
}
.knowledge-image-editor button.kie-primary:hover:not(:disabled) {
  background: #1d4ed8;
  border-color: #1d4ed8;
}
.knowledge-image-editor button.kie-soft {
  color: #2563eb;
  background: #eef4ff;
  border-color: #d4e4fa;
}
.knowledge-image-editor button.kie-soft:hover:not(:disabled) {
  background: #dbeafe;
}
.knowledge-image-editor button.kie-danger {
  color: #ef4444;
}
.knowledge-image-editor button.kie-train {
  min-width: 76px;
}
.knowledge-image-editor button.kie-danger:hover:not(:disabled) {
  background: #fef2f2;
  border-color: #fecaca;
}
.knowledge-image-editor input.kie-batch {
  width: auto;
  min-width: 120px;
  flex: 1 1 200px;
  height: 32px;
  padding: 0 10px;
  font-size: 12.5px;
  color: #1f2937;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}
.knowledge-image-editor input.kie-batch::placeholder,
.knowledge-image-editor input.kie-name::placeholder,
.knowledge-image-editor textarea.kie-textarea::placeholder {
  color: #9ca3af;
}
.knowledge-image-editor .kie-stats {
  flex: none;
  margin-left: auto;
  padding: 4px 10px;
  font-size: 12.5px;
  font-weight: 500;
  color: #2563eb;
  background: #eef4ff;
  border-radius: 9999px;
}
.knowledge-image-editor .kie-list {
  display: flex;
  min-height: 0;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: #f7f8fa;
}
.knowledge-image-editor .kie-list::-webkit-scrollbar {
  width: 6px;
}
.knowledge-image-editor .kie-list::-webkit-scrollbar-track {
  background: transparent;
}
.knowledge-image-editor .kie-list::-webkit-scrollbar-thumb {
  background: #a5c0f9;
  border-radius: 9999px;
}
.knowledge-image-editor .kie-list::-webkit-scrollbar-thumb:hover {
  background: #7aa3f5;
}
.knowledge-image-editor .kie-card {
  display: flex;
  flex: none;
  gap: 14px;
  min-width: 0;
  padding: 12px 14px;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  transition: border-color 0.15s ease;
}
.knowledge-image-editor .kie-card:hover {
  border-color: #d1d5db;
}
.knowledge-image-editor .kie-thumb-col {
  display: flex;
  width: 84px;
  flex: none;
  flex-direction: column;
  gap: 6px;
  align-items: center;
}
.knowledge-image-editor button.kie-thumb {
  position: relative;
  display: flex;
  width: 84px;
  height: 84px;
  align-items: center;
  justify-content: center;
  padding: 0;
  overflow: hidden;
  background: #f3f4f6;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}
.knowledge-image-editor .kie-thumb :deep(.knowledge-thumbnail) {
  width: 100%;
  height: 100%;
  background: transparent;
  border: 0;
  border-radius: 0;
}
.knowledge-image-editor .kie-thumb-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  color: #9ca3af;
}
.knowledge-image-editor .kie-thumb-empty svg {
  width: 20px;
  height: 20px;
}
.knowledge-image-editor .kie-thumb-empty small {
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
  color: #6b7280;
}
.knowledge-image-editor .kie-thumb-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11.5px;
  font-weight: 500;
  color: #fff;
  background: rgb(0 0 0 / 50%);
  opacity: 0;
  transition: opacity 0.15s ease;
}
.knowledge-image-editor button.kie-thumb:hover .kie-thumb-overlay {
  opacity: 1;
}
.knowledge-image-editor button.kie-thumb-action {
  width: 100%;
  min-height: 24px;
  padding: 0;
  font-size: 11.5px;
  color: #6b7280;
  background: #f9fafb;
  border-radius: 6px;
}
.knowledge-image-editor button.kie-thumb-action--brand {
  color: #2563eb;
  background: #fff;
  border-color: #d4e4fa;
}
.knowledge-image-editor .kie-fields {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 8px;
}
.knowledge-image-editor .kie-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  min-width: 0;
}
.knowledge-image-editor .kie-index {
  display: inline-flex;
  height: 32px;
  min-width: 42px;
  flex: none;
  align-items: center;
  justify-content: center;
  padding: 0 8px;
  font-size: 12px;
  font-weight: 600;
  color: #2563eb;
  background: #eef4ff;
  border-radius: 6px;
}
.knowledge-image-editor input.kie-name {
  width: auto;
  min-width: 140px;
  height: 32px;
  flex: 1 1 180px;
  padding: 0 10px;
  font-size: 12.5px;
  color: #1f2937;
  text-overflow: ellipsis;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}
.knowledge-image-editor .kie-move {
  display: flex;
  flex: none;
  gap: 4px;
  align-items: center;
  margin-left: auto;
}
.knowledge-image-editor .kie-move button {
  padding: 0 10px;
}
.knowledge-image-editor .kie-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
}
.knowledge-image-editor .kie-tags-label {
  margin-right: 2px;
  font-size: 12px;
  color: #6b7280;
}
.knowledge-image-editor .kie-tags-label::after {
  content: '：';
}
.knowledge-image-editor button.kie-tag {
  min-height: 24px;
  padding: 2px 8px;
  font-size: 11.5px;
  color: #6b7280;
  border-radius: 6px;
}
.knowledge-image-editor button.kie-tag.active {
  font-weight: 500;
  color: #2563eb;
  background: #eef4ff;
  border-color: rgb(37 99 235 / 40%);
}
.knowledge-image-editor textarea.kie-textarea {
  display: block;
  width: 100%;
  height: 44px;
  min-height: 44px;
  max-height: 160px;
  padding: 6px 10px;
  font-size: 12.5px;
  line-height: 1.6;
  color: #1f2937;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  resize: vertical;
}
.knowledge-image-editor input.kie-batch:focus,
.knowledge-image-editor input.kie-name:focus,
.knowledge-image-editor textarea.kie-textarea:focus {
  outline: none;
  border-color: #2563eb;
}
.knowledge-image-editor textarea.kie-textarea:disabled {
  color: #6b7280;
  background: #f9fafb;
}
.knowledge-image-editor textarea.kie-textarea {
  cursor: pointer;
}
.knowledge-image-editor .kie-expand {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  background: #fff;
  border-radius: 12px;
}
.knowledge-image-editor .kie-expand-head {
  display: flex;
  flex: none;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid #e5e7eb;
}
.knowledge-image-editor .kie-expand-title {
  min-width: 0;
}
.knowledge-image-editor .kie-expand-title h3 {
  font-size: 15px;
  font-weight: 700;
  color: #1f2937;
}
.knowledge-image-editor .kie-expand-title p {
  margin-top: 4px;
  overflow: hidden;
  font-size: 12.5px;
  color: #6b7280;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.knowledge-image-editor .kie-expand-actions {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
}
.knowledge-image-editor textarea.kie-expand-text {
  min-height: 0;
  flex: 1;
  margin: 16px 20px;
  padding: 12px 14px;
  font-size: 13px;
  line-height: 1.75;
  color: #1f2937;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  resize: none;
}
.knowledge-image-editor textarea.kie-expand-text:focus {
  outline: none;
  border-color: #2563eb;
}
.knowledge-image-editor .kie-expand-foot {
  display: flex;
  flex: none;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  font-size: 12.5px;
  color: #6b7280;
  border-top: 1px solid #e5e7eb;
}
.knowledge-image-editor .kie-preview {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  background: #fff;
  border-radius: 12px;
}
.knowledge-image-editor .kie-preview-head {
  display: flex;
  flex: none;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid #e5e7eb;
}
.knowledge-image-editor .kie-preview-title {
  min-width: 0;
}
.knowledge-image-editor .kie-preview-title h3 {
  font-size: 15px;
  font-weight: 700;
  color: #1f2937;
}
.knowledge-image-editor .kie-preview-title p {
  margin-top: 4px;
  font-size: 12.5px;
  color: #6b7280;
}
.knowledge-image-editor .kie-preview-body {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 14px;
  padding: 16px 20px;
  overflow-y: auto;
  background: #f7f8fa;
}
.knowledge-image-editor .kie-preview-block {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.knowledge-image-editor .kie-preview-block h4 {
  font-size: 12.5px;
  font-weight: 600;
  color: #374151;
}
.knowledge-image-editor .kie-preview-pre {
  max-height: 320px;
  margin: 0;
  padding: 12px 14px;
  overflow: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.6;
  color: #1f2937;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
}
.knowledge-image-editor .kie-preview-result {
  background: #f0fdf4;
  border-color: #bbf7d0;
}
.knowledge-image-editor .kie-preview-placeholder,
.knowledge-image-editor .kie-preview-error {
  margin: 0;
  padding: 12px 14px;
  font-size: 12.5px;
  line-height: 1.6;
  color: #6b7280;
  background: #fff;
  border: 1px dashed #e5e7eb;
  border-radius: 10px;
}
.knowledge-image-editor .kie-preview-error {
  color: #b91c1c;
  background: #fef2f2;
  border-color: #fecaca;
  border-style: solid;
}
.knowledge-image-editor .kie-preview-warn {
  font-size: 12px;
  color: #b45309;
}
.knowledge-image-editor .kie-preview-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 16px 20px;
  padding: 24px;
  font-size: 13px;
  color: #6b7280;
  text-align: center;
  background: #f9fafb;
  border: 1px dashed #e5e7eb;
  border-radius: 10px;
}
.knowledge-image-editor .kie-preview-foot {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  font-size: 12.5px;
  color: #6b7280;
  border-top: 1px solid #e5e7eb;
}
.knowledge-image-editor .kie-preview-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}
.knowledge-image-editor .kie-confirm {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding: 8px 10px;
  font-size: 12.5px;
  color: #92400e;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 8px;
}
.knowledge-image-editor .kie-confirm span {
  flex: 1;
}
.knowledge-image-editor .kie-error {
  font-size: 12.5px;
  color: #b91c1c;
}
.knowledge-image-editor .kie-empty {
  padding: 56px 16px;
  font-size: 12px;
  line-height: 1.8;
  color: #6b7280;
  text-align: center;
  background: #fff;
  border: 1px dashed #e5e7eb;
  border-radius: 12px;
}
/* 列表底部的补充说明卡：常驻显示，与图片卡片保持同一圆角/描边风格。 */
.knowledge-image-editor .kie-note {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  background: #eef4ff;
  border: 1px solid #d4e4fa;
  border-radius: 12px;
}
.knowledge-image-editor .kie-note-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: #1f2937;
}
.knowledge-image-editor .kie-note-head svg {
  width: 14px;
  height: 14px;
  flex: none;
  color: #2563eb;
}
.knowledge-image-editor .kie-note ul {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.6;
  color: #4b5563;
  list-style: disc;
}
.knowledge-image-editor .kie-foot {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  background: #fff;
  border-top: 1px solid #e5e7eb;
}
.knowledge-image-editor .kie-foot-hint {
  font-size: 12.5px;
  color: #6b7280;
}
.knowledge-image-editor .kie-foot-actions {
  display: flex;
  gap: 10px;
  align-items: center;
}
/* 笔记本 1366/1536 宽：操作按钮换到文件名下一行并左对齐，批量组整行显示。 */
@media (max-width: 1100px) {
  .knowledge-image-editor .kie-tool-batch {
    flex-basis: 100%;
    order: 3;
    padding-left: 0;
    border-left: 0;
  }
}
@media (max-width: 760px) {
  .knowledge-image-editor .kie-move {
    width: 100%;
    margin-left: 0;
  }
}
@media (max-width: 639px) {
  .knowledge-image-editor .kie-card {
    flex-wrap: wrap;
  }
  .knowledge-image-editor .kie-tool-batch {
    flex-wrap: wrap;
  }
  .knowledge-image-editor input.kie-batch {
    width: 100%;
  }
}
</style>
