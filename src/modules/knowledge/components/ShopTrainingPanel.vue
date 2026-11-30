<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import RuntimePanel from '@/shared/ui/RuntimePanel.vue'
import StoreSelect from '@/shared/ui/StoreSelect.vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useTask } from '@/shared/ui/use-task'
import {
  MAX_COMPOSER_IMAGES,
  clipboardImages,
  composerImageError,
  toComposerImage,
  type ComposerImage,
} from '@/shared/platform/image-input'
const runtime = useRuntimeStore(),
  task = useTask()
const question = ref(''),
  productId = ref(''),
  images = ref<ComposerImage[]>([]),
  imageUrls = ref(''),
  imageError = ref(''),
  addingImages = ref(false)
const picker = ref<HTMLInputElement>()
const history = ref<{ from: 'buyer' | 'seller'; content: string }[]>([])
let generation = 0
watch(
  () => runtime.selectedStoreId,
  () => {
    generation++
    history.value = []
    productId.value = ''
    images.value = []
    imageUrls.value = ''
    imageError.value = ''
    task.error.value = ''
  },
)
onBeforeUnmount(() => {
  generation++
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
  if (task.pending.value || addingImages.value) return
  const list = Array.from(files)
  if (!list.length) return
  imageError.value = ''
  if (images.value.length + list.length > MAX_COMPOSER_IMAGES) {
    imageError.value = `最多 ${MAX_COMPOSER_IMAGES} 张图片，请先移除多余的图片`
    return
  }
  addingImages.value = true
  try {
    for (const file of list) {
      const image = await toComposerImage(file, file.name)
      const next = [...images.value, image]
      const error = composerImageError(next, urlList.value)
      if (error) {
        imageError.value = error
        return
      }
      images.value = next
    }
  } catch (cause) {
    imageError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    addingImages.value = false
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
function clearConversation() {
  history.value = []
  clearImages()
}
function clearImages() {
  images.value = []
  imageUrls.value = ''
  imageError.value = ''
}
async function send() {
  const ticket = generation,
    storeId = runtime.selectedStoreId,
    text = question.value.trim()
  const urls = urlList.value,
    attached = [...images.value.map((image) => image.url), ...urls]
  const imageProblem = composerImageError(images.value, urls)
  if (imageProblem) {
    imageError.value = imageProblem
    return
  }
  await task.run(async () => {
    const result = await runtime.run({
      action: 'start-training',
      ...(storeId ? { storeId } : {}),
      values: {
        question: text,
        history: history.value.slice(-20),
        ...(productId.value.trim() ? { productId: productId.value.trim() } : {}),
        ...(attached.length ? { images: attached } : {}),
      },
    })
    if (ticket !== generation || storeId !== runtime.selectedStoreId) return
    if (typeof result.data.reply !== 'string') throw new Error('模型未返回有效回复')
    history.value.push(
      { from: 'buyer', content: attached.length ? `[图片] ${text}` : text },
      { from: 'seller', content: result.data.reply },
    )
    history.value = history.value.slice(-20)
    question.value = ''
    clearImages()
  })
}
</script>
<template>
  <RuntimePanel
    title="AI 训练场"
    description="使用当前模型、分店规则、商品及意图知识生成模拟回复，不向买家发送。"
    :error="task.error.value"
  >
    <StoreSelect :disabled="task.pending.value" label="测试店铺" />
    <p v-if="!runtime.snapshot.stores.length">
      尚未添加店铺，文字测试使用全局模型规则；添加店铺后可以测试本店知识。
    </p>
    <div class="runtime-card" role="log" aria-label="模拟对话">
      <p v-if="!history.length">输入问题，验证模型和回复规则。</p>
      <div v-for="(item, index) in history" :key="index" :class="['runtime-message', item.from]">
        <b>{{ item.from === 'buyer' ? '模拟买家' : 'AI' }}</b>
        <div>{{ item.content }}</div>
      </div>
    </div>
    <form class="runtime-form" @submit.prevent="send" @paste="onPaste">
      <label
        >商品编号（可选）<el-input
          v-model="productId"
          aria-label="训练商品编号"
          placeholder="当前店铺已启用商品的 productId"
          :disabled="task.pending.value" /></label
      ><label
        >模拟买家问题<el-input
          v-model="question"
          type="textarea"
          :rows="3"
          aria-label="模拟买家问题"
          maxlength="2000"
          :disabled="task.pending.value"
      /></label>
      <div
        class="training-images"
        :class="{ 'training-images--busy': addingImages }"
        @dragover.prevent
        @drop.prevent="onDrop"
      >
        <p class="training-images__label">测试图片（可选，最多 4 张）</p>
        <div v-if="images.length" class="training-images__list">
          <figure v-for="(image, index) in images" :key="image.id">
            <img :src="image.url" :alt="`测试图片 ${index + 1}`" />
            <button
              type="button"
              :aria-label="`移除第 ${index + 1} 张测试图片`"
              @click="removeImage(index)"
            >
              ×
            </button>
          </figure>
        </div>
        <div class="training-images__actions">
          <el-button
            :disabled="task.pending.value || addingImages || imageCount >= MAX_COMPOSER_IMAGES"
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
          :disabled="task.pending.value"
        />
        <p v-if="imageError" class="training-images__error" role="alert">{{ imageError }}</p>
        <p v-else class="training-images__hint">
          图片只用于本次模拟，不保存到知识库；需本店启用识图并选择支持图片输入的模型。
        </p>
      </div>
      <div class="runtime-actions">
        <el-button
          type="primary"
          native-type="submit"
          :loading="task.pending.value"
          :disabled="!runtime.available || !question.trim() || addingImages"
          >发送测试</el-button
        ><el-button :disabled="task.pending.value" @click="clearConversation"
          >清空模拟对话</el-button
        >
      </div>
    </form>
  </RuntimePanel>
</template>
<style scoped>
.training-images {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  background: #fafafa;
  border: 1px dashed #dcdfe6;
  border-radius: 6px;
}
.training-images--busy {
  opacity: 0.7;
}
.training-images__label {
  margin: 0;
  font-size: 13px;
  color: #606266;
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
