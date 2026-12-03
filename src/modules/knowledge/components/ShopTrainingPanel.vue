<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import RuntimePanel from '@/shared/ui/RuntimePanel.vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import {
  MAX_COMPOSER_IMAGES,
  clipboardImages,
  composerImageError,
  toComposerImage,
  type ComposerImage,
} from '@/shared/platform/image-input'
import type { KnowledgeProductCard } from '@/shared/contracts/knowledge'
import KnowledgeThumbnail from './KnowledgeThumbnail.vue'
const props = withDefaults(
  defineProps<{
    storeId: string
    storeName?: string
    products?: KnowledgeProductCard[]
    productId?: string
    productLoading?: boolean
    productError?: string
    loadAsset?: (id: string) => Promise<string>
    session?: number
  }>(),
  {
    storeName: '',
    products: () => [],
    productId: '',
    productLoading: false,
    productError: '',
    session: 0,
  },
)
const emit = defineEmits<{
  'update:productId': [value: string]
  retryProducts: []
}>()
const runtime = useRuntimeStore()
const question = ref(''),
  images = ref<ComposerImage[]>([]),
  imageUrls = ref(''),
  imageError = ref(''),
  addingImages = ref(false),
  history = ref<{ from: 'buyer' | 'seller'; content: string }[]>([]),
  pending = ref(false),
  error = ref('')
const picker = ref<HTMLInputElement>()
const transcript = ref<HTMLElement>()
watch(
  [pending, () => history.value.at(-1)],
  () => {
    const log = transcript.value
    if (log) log.scrollTop = log.scrollHeight
  },
  { flush: 'post' },
)
let generation = 0,
  requestId = 0
const storeLabel = computed(() => props.storeName || props.storeId || '未选择店铺')
const productPickerOpen = ref(false)
const productSearch = ref('')
const storeProducts = computed(() =>
  props.products.filter((row) => row.binding.storeId === props.storeId),
)
const selectedProduct = computed(() =>
  storeProducts.value.find((row) => row.binding.productId === props.productId),
)
const selectedThumbnail = computed(
  () => selectedProduct.value && thumbnailId(selectedProduct.value),
)
const visibleProducts = computed(() => {
  const search = productSearch.value.trim().toLowerCase()
  if (!search) return storeProducts.value
  return storeProducts.value.filter((row) =>
    [productTitle(row), row.binding.productId, productCode(row)].some((text) =>
      text.toLowerCase().includes(search),
    ),
  )
})
function productTitle(row: KnowledgeProductCard) {
  return row.displayTitle || row.binding.title || row.canonical.title || row.binding.productId
}
function productCode(row: KnowledgeProductCard) {
  return row.productSummary?.code || row.canonical.code
}
function thumbnailId(row: KnowledgeProductCard) {
  return row.imageAssetIds?.[0] || row.sourceSummary.thumbnailAssetId || ''
}
function openProductPicker() {
  productSearch.value = ''
  productPickerOpen.value = true
}
function selectProduct(productId: string) {
  productPickerOpen.value = false
  emit('update:productId', productId)
}
watch(
  () => [props.storeId, props.session] as const,
  () => {
    productPickerOpen.value = false
  },
  { flush: 'sync' },
)
const productIssue = computed(() => {
  if (!props.productId) return ''
  if (props.productLoading) return '正在核对所选商品，请稍候。'
  if (props.productError) return '商品读取失败，请重试后再测试。'
  return selectedProduct.value ? '' : '所选商品不可用，请重新选择商品，或明确选择“不指定商品”。'
})
/** 图片地址按行拆分，与本机粘贴图片合计最多四张。 */
const urlList = computed(() =>
  imageUrls.value
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean),
)
const imageCount = computed(() => images.value.length + urlList.value.length)
async function addImages(files: Iterable<File>) {
  if (pending.value || addingImages.value) return
  const list = Array.from(files)
  if (!list.length) return
  imageError.value = ''
  if (imageCount.value + list.length > MAX_COMPOSER_IMAGES) {
    imageError.value = `最多 ${MAX_COMPOSER_IMAGES} 张图片，请先移除多余的图片`
    return
  }
  const context = generation
  addingImages.value = true
  try {
    for (const file of list) {
      const image = await toComposerImage(file, file.name)
      if (context !== generation) return
      const next = [...images.value, image]
      const error = composerImageError(next, urlList.value)
      if (error) {
        imageError.value = error
        return
      }
      images.value = next
    }
  } catch (cause) {
    if (context !== generation) return
    imageError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (context === generation) addingImages.value = false
  }
}
async function onPaste(event: ClipboardEvent) {
  const files = clipboardImages(event.clipboardData)
  if (!files.length) return
  event.preventDefault()
  await addImages(files)
}
async function onDrop(event: DragEvent) {
  const files = Array.from(event.dataTransfer?.files ?? []).filter((file) =>
    file.type.startsWith('image/'),
  )
  if (!files.length) return
  await addImages(files)
}
async function onPick(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  await addImages(files)
}
function removeImage(index: number) {
  images.value = images.value.filter((_, current) => current !== index)
}
function clearImages() {
  images.value = []
  imageUrls.value = ''
  imageError.value = ''
}
/** Shop/product changes invalidate both the visible transcript and any in-flight model result. */
function resetContext() {
  generation++
  requestId++
  addingImages.value = false
  pending.value = false
  error.value = ''
  question.value = ''
  clearImages()
  history.value = []
}
watch(() => [props.storeId, props.productId, props.session] as const, resetContext, {
  flush: 'sync',
})
onBeforeUnmount(() => {
  generation++
  requestId++
})
function clearConversation() {
  clearImages()
  history.value = []
}
function onQuestionEnter(event: KeyboardEvent) {
  if (
    event.shiftKey ||
    event.ctrlKey ||
    event.altKey ||
    event.metaKey ||
    event.isComposing ||
    event.keyCode === 229
  )
    return
  event.preventDefault()
  if (!event.repeat && runtime.available && props.storeId && !productIssue.value) void send()
}
async function send() {
  if (pending.value || addingImages.value) return
  if (!props.storeId || productIssue.value) {
    error.value = productIssue.value || '请先选择店铺'
    return
  }
  const text = question.value.trim()
  if (!text) return
  const ticket = ++requestId,
    storeId = props.storeId,
    selectedProduct = props.productId,
    currentGeneration = generation
  pending.value = true
  error.value = ''
  try {
    const problem = composerImageError(images.value, urlList.value)
    if (problem) {
      imageError.value = problem
      return
    }
    const attached = [...images.value.map((image) => image.url), ...urlList.value]
    const result = await runtime.run({
      action: 'start-training',
      ...(storeId ? { storeId } : {}),
      values: {
        question: text,
        // Vue turns stored rows into reactive proxies; Electron's IPC structured clone
        // rejects them ("An object could not be cloned.") before the main process runs.
        history: history.value
          .slice(-20)
          .map((item) => ({ from: item.from, content: item.content })),
        ...(selectedProduct ? { productId: selectedProduct } : {}),
        ...(attached.length ? { images: attached } : {}),
      },
    })
    if (
      ticket !== requestId ||
      currentGeneration !== generation ||
      storeId !== props.storeId ||
      selectedProduct !== props.productId
    )
      return
    if (typeof result.data.reply !== 'string') throw new Error('模型未返回有效回复')
    history.value.push(
      { from: 'buyer', content: attached.length ? `[图片] ${text}` : text },
      { from: 'seller', content: result.data.reply },
    )
    history.value = history.value.slice(-20)
    question.value = ''
    clearImages()
  } catch (cause) {
    if (
      ticket === requestId &&
      currentGeneration === generation &&
      storeId === props.storeId &&
      selectedProduct === props.productId
    )
      error.value = (cause instanceof Error ? cause.message : String(cause)).replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/,
        '',
      )
  } finally {
    if (ticket === requestId) pending.value = false
  }
}
</script>
<template>
  <RuntimePanel class="knowledge-training-panel" title="" :error="error">
    <div class="knowledge-training-products">
      <div class="training-product-bar">
        <span class="training-product-label">训练商品</span>
        <div
          class="training-product-current"
          data-testid="training-product-current"
          :data-product-id="productId"
        >
          <KnowledgeThumbnail
            v-if="selectedThumbnail && loadAsset"
            :asset-id="selectedThumbnail"
            :load="loadAsset"
          />
          <span v-else-if="selectedProduct" class="training-product-no-image">暂无图片</span>
          <span v-if="selectedProduct" class="training-product-copy">
            <strong>{{ productTitle(selectedProduct) }}</strong>
            <small>商品 ID {{ selectedProduct.binding.productId }}</small>
          </span>
          <span v-else>{{ productId || '不指定商品' }}</span>
        </div>
        <el-button
          type="primary"
          plain
          aria-haspopup="dialog"
          data-testid="training-product-picker"
          :disabled="pending || productLoading || !storeId"
          @click="openProductPicker"
          >{{ productId ? '更换商品' : '选择商品' }}</el-button
        >
      </div>
      <p v-if="productIssue" class="knowledge-alert error" role="alert">{{ productIssue }}</p>
      <p v-if="productLoading" class="knowledge-muted">正在读取当前店铺全部商品…</p>
      <p v-else-if="productError" class="knowledge-alert error" role="alert">
        {{ productError }}
        <button type="button" @click="emit('retryProducts')">重试读取</button>
      </p>
    </div>
    <el-dialog
      v-model="productPickerOpen"
      title="选择训练商品"
      width="min(760px, calc(100vw - 32px))"
      top="8vh"
      destroy-on-close
    >
      <el-input
        v-model="productSearch"
        aria-label="搜索训练商品"
        placeholder="搜索商品名称、商品 ID 或编码"
        clearable
      />
      <div class="training-product-options" role="group" aria-label="可选商品">
        <button
          type="button"
          class="training-product-option training-product-option--general"
          data-testid="training-product-general"
          :aria-pressed="!productId"
          @click="selectProduct('')"
        >
          不指定商品
        </button>
        <p v-if="!visibleProducts.length" class="training-product-empty">
          {{ storeProducts.length ? '没有匹配的商品' : '当前店铺暂无商品' }}
        </p>
        <button
          v-for="row in visibleProducts"
          :key="row.binding.id"
          type="button"
          class="training-product-option"
          data-testid="training-product-option"
          :aria-pressed="row.binding.productId === productId"
          @click="selectProduct(row.binding.productId)"
        >
          <KnowledgeThumbnail
            v-if="thumbnailId(row) && loadAsset"
            :asset-id="thumbnailId(row)"
            :load="loadAsset"
          />
          <span v-else class="training-product-no-image">暂无图片</span>
          <span class="training-product-copy">
            <strong>{{ productTitle(row) }}</strong>
            <small>
              商品 ID {{ row.binding.productId }}
              <template v-if="productCode(row)"> · 编码 {{ productCode(row) }}</template>
            </small>
          </span>
          <span v-if="row.binding.productId === productId" class="training-product-picked"
            >已选</span
          >
        </button>
      </div>
    </el-dialog>
    <section class="training-chat" :aria-label="storeLabel + '模拟对话'">
      <div ref="transcript" class="training-chat__log" role="log" aria-label="模拟对话">
        <p v-if="!history.length && !pending" class="training-chat__empty">
          输入一条买家消息开始测试。消息不会发给买家。
        </p>
        <div v-for="(item, index) in history" :key="index" :class="['runtime-message', item.from]">
          <b>{{ item.from === 'buyer' ? '你' : 'AI' }}</b>
          <div>{{ item.content }}</div>
        </div>
        <template v-if="pending">
          <div class="runtime-message buyer">
            <b>你</b>
            <div>{{ question.trim() }}</div>
          </div>
          <div class="runtime-message seller" role="status">
            <b>AI</b>
            <div>正在回复…</div>
          </div>
        </template>
      </div>
      <form class="runtime-form training-chat__composer" @submit.prevent="send" @paste="onPaste">
        <label
          ><el-input
            v-model="question"
            type="textarea"
            :rows="2"
            placeholder="输入买家消息，Enter 发送，Shift + Enter 换行"
            @keydown.enter="onQuestionEnter"
            aria-label="模拟买家问题"
            maxlength="2000"
            :disabled="pending"
        /></label>
        <details
          class="training-images"
          :class="{ 'training-images--busy': addingImages }"
          @dragover.prevent
          @drop.prevent="onDrop"
        >
          <summary>添加测试图片</summary>
          <div v-if="images.length" class="training-images__list">
            <figure v-for="(image, index) in images" :key="image.id">
              <img :src="image.url" :alt="`测试图片 ${index + 1}`" />
              <button
                type="button"
                :aria-label="`移除第 ${index + 1} 张测试图片`"
                :disabled="pending"
                @click="removeImage(index)"
              >
                ×
              </button>
            </figure>
          </div>
          <div class="training-images__actions">
            <el-button
              :disabled="pending || addingImages || imageCount >= MAX_COMPOSER_IMAGES"
              @click="picker?.click()"
              >{{ addingImages ? '正在处理图片…' : '选择图片' }}</el-button
            ><span>直接粘贴截图（Ctrl+V）或拖入图片，无需填写图片地址。</span>
          </div>
          <input
            ref="picker"
            type="file"
            accept="image/*"
            multiple
            hidden
            @change="onPick"
          /><el-input
            v-model="imageUrls"
            type="textarea"
            :rows="2"
            aria-label="测试图片地址"
            placeholder="也可选填公网 HTTPS 图片地址，每行一个；与本机图片合计最多 4 张"
            :disabled="pending"
          />
          <p v-if="imageError" class="training-images__error" role="alert">{{ imageError }}</p>
          <p v-else class="training-images__hint">
            图片只用于本次模拟，不保存到知识库；需本店启用识图并选择支持图片输入的模型。
          </p>
        </details>
        <div class="runtime-actions">
          <el-button
            type="primary"
            native-type="submit"
            :loading="pending"
            :disabled="
              !runtime.available ||
              !storeId ||
              !question.trim() ||
              Boolean(productIssue) ||
              addingImages
            "
            >发送</el-button
          ><el-button :disabled="pending || addingImages" @click="clearConversation"
            >清空模拟对话</el-button
          >
        </div>
      </form>
    </section>
  </RuntimePanel>
</template>

<style scoped>
.knowledge-training-panel {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  gap: 12px;
  padding: 12px 4px 16px;
  background: transparent;
}
.training-product-bar,
.training-product-current,
.training-product-option {
  display: flex;
  align-items: center;
  gap: 12px;
}
.training-product-bar {
  flex-wrap: wrap;
}
.training-product-label {
  flex: none;
  font-weight: 600;
  color: #303133;
}
.training-product-current {
  min-width: 0;
  max-width: min(520px, 100%);
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid var(--km-border, #dfe6ef);
  border-radius: 8px;
  background: var(--km-card, #fff);
}
.training-product-current > span {
  overflow-wrap: anywhere;
}
.training-product-copy {
  display: grid;
  min-width: 0;
  gap: 3px;
  overflow-wrap: anywhere;
}
.training-product-copy small,
.training-product-empty {
  color: var(--km-muted, #606e80);
}
.training-product-options {
  display: grid;
  gap: 6px;
  max-height: min(52dvh, 480px);
  overflow-y: auto;
  margin-top: 12px;
  padding: 2px;
}
.training-product-option {
  width: 100%;
  min-width: 0;
  padding: 8px 10px;
  text-align: left;
  color: var(--el-text-color-primary, #303133);
  border: 1px solid var(--km-border, #dfe6ef);
  border-radius: 8px;
  background: var(--km-card, #fff);
  cursor: pointer;
}
.training-product-option:hover,
.training-product-option[aria-pressed='true'] {
  border-color: var(--el-color-primary, #2f5bde);
  background: var(--el-color-primary-light-9, #eef4ff);
}
.training-product-option:focus-visible {
  outline: 2px solid var(--el-color-primary, #2f5bde);
  outline-offset: -2px;
}
.training-product-option--general {
  min-height: 38px;
}
.training-product-no-image {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 54px;
  height: 54px;
  color: var(--km-muted, #606e80);
  border: 1px solid var(--km-border, #dfe6ef);
  border-radius: 6px;
  background: #f7f8fa;
  font-size: 12px;
}
.training-product-picked {
  flex: none;
  margin-inline-start: auto;
  color: var(--el-color-primary, #2f5bde);
}
.training-product-empty {
  margin: 12px 8px;
}
.training-chat {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 280px;
  min-width: 0;
  overflow: hidden;
  border: 1px solid #dfe6ef;
  border-radius: 12px;
  background: #fff;
}
.training-chat__log {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-height: 140px;
  max-height: min(54dvh, 560px);
  overflow-y: auto;
  padding: 16px;
}
.training-chat__empty {
  margin: auto;
  color: #606e80;
}
.training-chat__log .runtime-message {
  width: fit-content;
  max-width: 86%;
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.training-chat__log .buyer {
  align-self: flex-end;
}
.training-chat__log .seller {
  align-self: flex-start;
}
.training-chat__composer.runtime-form {
  width: 100%;
  max-width: none;
  box-sizing: border-box;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid #e8edf3;
}
.training-chat__composer .runtime-actions {
  flex-direction: row-reverse;
  justify-content: flex-start;
}
.training-images summary {
  width: fit-content;
  color: #53647a;
  cursor: pointer;
}
.training-images[open] > :not(summary) {
  margin-top: 8px;
}
.training-images--busy {
  opacity: 0.7;
}
.training-images__list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.training-images__list figure {
  position: relative;
  width: 96px;
  height: 96px;
  margin: 0;
  overflow: hidden;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 6px;
}
.training-images__list img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.training-images__list button {
  position: absolute;
  top: 0;
  right: 0;
  width: 22px;
  height: 22px;
  padding: 0;
  font-size: 14px;
  line-height: 20px;
  color: #909399;
  cursor: pointer;
  background: rgb(255 255 255 / 85%);
  border: 0;
  border-bottom-left-radius: 6px;
}
.training-images__list button:hover {
  color: #f56c6c;
}
.training-images__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  font-size: 12px;
  color: #909399;
}
.training-images__hint,
.training-images__error {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}
.training-images__hint {
  color: #909399;
}
.training-images__error {
  color: #f56c6c;
}
</style>
