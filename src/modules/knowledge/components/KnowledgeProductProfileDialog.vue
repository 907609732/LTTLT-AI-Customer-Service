<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { entryStatusLabel } from '../manager-labels'
import type {
  KnowledgeProductProfile,
  KnowledgeProductProfileForm,
  KnowledgeProductProfilePanel,
} from '@/shared/contracts/knowledge-product-profile'
import KnowledgeProductImage from '@/shared/ui/ProductImage.vue'
const props = withDefaults(
  defineProps<{
    profile: KnowledgeProductProfile
    saving: boolean
    deleting?: boolean
    error: string
    loadAsset: (id: string) => Promise<string>
  }>(),
  {},
)
const emit = defineEmits<{
  change: [form: KnowledgeProductProfileForm]
  cancel: []
  save: []
  'open-panel': [panel: KnowledgeProductProfilePanel, create?: boolean, entryId?: string]
  'delete-point': [entryId: string]
}>()
const form = ref<KnowledgeProductProfileForm>({
  title: props.profile.title,
  specifications: props.profile.specifications ?? '',
  manualPrice: props.profile.manualPrice,
  notes: props.profile.notes,
  copy: props.profile.copy,
})
const copyInput = ref<HTMLTextAreaElement>(),
  selected = ref(0)
const gallery = computed(() => props.profile.images)
const currentImage = computed(
  () => gallery.value[Math.min(selected.value, gallery.value.length - 1)],
)
const platformPrice = computed(() => {
  const value = props.profile.platformPrice
  return {
    text: value.prices.length ? value.prices.join(' / ') : '尚无平台采集价',
    capturedAt: value.capturedAt ? new Date(value.capturedAt).toLocaleString() : '未取得动态快照',
    expiresAt: value.expiresAt
      ? value.expired
        ? `${new Date(value.expiresAt).toLocaleString()} 已过期`
        : `有效至 ${new Date(value.expiresAt).toLocaleString()}`
      : '无动态有效期',
    expired: value.expired,
  }
})
watch(form, (value) => emit('change', { ...value }), { deep: true, immediate: true })
watch(
  () => gallery.value.length,
  () => {
    if (selected.value >= gallery.value.length)
      selected.value = Math.max(gallery.value.length - 1, 0)
  },
)
function requestClose() {
  if (!props.saving) emit('cancel')
}
onMounted(async () => {
  await nextTick()
  copyInput.value?.focus({ preventScroll: true })
})
</script>
<template>
  <section class="knowledge-product-profile" aria-label="编辑商品资料">
    <div class="knowledge-product-profile-body">
      <div class="knowledge-product-profile-grid">
        <section class="knowledge-product-profile-gallery" aria-label="商品图集">
          <div class="knowledge-product-profile-main-image">
            <KnowledgeProductImage
              v-if="currentImage"
              :key="currentImage.assetId"
              :asset-id="currentImage.assetId"
              :alt="`${currentImage.name}主图`"
              :load-asset="loadAsset"
            />
            <span v-else class="knowledge-product-profile-empty"> 暂无平台商品图 </span>
          </div>
          <div
            v-if="gallery.length"
            class="knowledge-product-profile-thumbs"
            aria-label="切换商品图片"
          >
            <button
              v-for="(image, index) in gallery"
              :key="image.assetId"
              type="button"
              :class="{ active: index === selected }"
              :aria-label="`查看图片 ${image.name}`"
              :disabled="saving"
              @click="selected = index"
            >
              <KnowledgeProductImage
                :asset-id="image.assetId"
                :alt="image.name"
                :load-asset="loadAsset"
              />
            </button>
          </div>
          <small v-if="gallery.length" class="knowledge-product-profile-image-count"
            >图集 {{ gallery.length }} 张</small
          >
        </section>
        <section class="knowledge-product-profile-fields">
          <label>
            <span class="knowledge-product-profile-field-label">商品标题</span>
            <input :value="profile.title" aria-label="商品标题" readonly />
          </label>
          <label>
            商品 ID
            <input :value="profile.productId" aria-label="商品 ID" readonly tabindex="-1" />
          </label>
          <div class="knowledge-product-profile-platform" aria-label="平台采集价格">
            <div>
              <span>平台采集价</span>
              <strong
                v-if="!profile.platformPrice.rows"
                :class="{ expired: platformPrice.expired }"
                >{{ platformPrice.text }}</strong
              >
            </div>
            <div
              v-for="row in profile.platformPrice.rows"
              :key="row.skuId"
              class="platform-price-row"
            >
              <span>{{ row.label }}</span
              ><strong>{{ row.price || '未采到价格' }}</strong>
            </div>
            <small v-if="profile.platformPrice.rows?.length === 0">尚无平台采集价</small>
            <small>{{ platformPrice.capturedAt }} · {{ platformPrice.expiresAt }}</small>
          </div>
        </section>
      </div>
      <label class="knowledge-product-profile-copy">
        <span
          >AI上下文
          <small data-testid="product-copy-count"
            >补充说明 {{ Array.from(form.copy).length }} 字</small
          ></span
        >
        <pre v-if="profile.collectedFacts?.length" class="product-context-facts">{{
          profile.collectedFacts.join('\n')
        }}</pre>
        <textarea
          ref="copyInput"
          v-model="form.copy"
          aria-label="AI上下文"
          placeholder="补充商品说明"
          rows="6"
          maxlength="20000"
          :disabled="saving"
        />
      </label>
      <section class="knowledge-product-profile-knowledge" aria-label="商品知识点">
        <div>
          <b id="product-knowledge-heading" tabindex="-1"
            >知识点 · {{ profile.knowledgePoints.length }}</b
          >
          <span>{{ profile.knowledge.approved }} 条已审核</span>
          <span>{{ profile.knowledge.drafts }} 条草稿</span>
        </div>
        <div class="knowledge-product-profile-panels">
          <button type="button" :disabled="saving" @click="emit('open-panel', 'trial')">
            AI训练场
          </button>

          <button
            type="button"
            class="primary"
            :disabled="saving"
            @click="emit('open-panel', 'qa', true)"
          >
            ＋ 增加一个知识点
          </button>
        </div>
        <ul v-if="profile.knowledgePoints.length" class="product-knowledge-cards">
          <li v-for="point in profile.knowledgePoints" :key="point.id">
            <button
              type="button"
              class="point-open"
              :disabled="saving"
              @click="emit('open-panel', 'qa', false, point.id)"
            >
              <strong>{{ point.question }}</strong>
              <span class="point-answer">{{ point.answer }}</span>
            </button>
            <div class="point-footer">
              <small>{{ entryStatusLabel(point.status) }}</small>
              <button
                type="button"
                class="danger"
                :aria-label="'删除知识点：' + point.question"
                :disabled="saving || deleting"
                @click="emit('delete-point', point.id)"
              >
                删除
              </button>
            </div>
          </li>
        </ul>
        <p v-else class="product-knowledge-empty">暂无知识点</p>
      </section>
    </div>
    <footer class="knowledge-product-profile-footer">
      <p v-if="error" class="knowledge-product-profile-error" role="alert">{{ error }}</p>
      <span v-else-if="saving">正在保存商品资料…</span>
      <button type="button" :disabled="saving" @click="requestClose">取消</button>
      <button type="button" class="primary" :disabled="saving" @click="emit('save')">保存</button>
    </footer>
  </section>
</template>
<style scoped>
.knowledge-product-profile {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  color: #252a32;
  background: var(--km-card, #fff);
}
.knowledge-product-profile button,
.knowledge-product-profile input,
.knowledge-product-profile textarea {
  font: inherit;
}
.knowledge-product-profile button {
  min-height: 34px;
  padding: 6px 12px;
  color: #252a32;
  background: var(--km-card, #fff);
  border: 1px solid var(--km-border, #e1dfda);
  border-radius: 8px;
  cursor: pointer;
}
.knowledge-product-profile button:hover:not(:disabled) {
  background: #f5f7fa;
}
.knowledge-product-profile button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}
.knowledge-product-profile button.primary {
  color: #fff;
  background: var(--km-accent, #405fe5);
  border-color: var(--km-accent, #405fe5);
}
.knowledge-product-profile button.primary:hover:not(:disabled) {
  background: #334fc8;
}
.knowledge-manager .knowledge-product-profile input:not([type='checkbox']),
.knowledge-manager .knowledge-product-profile textarea {
  width: 100%;
  color: #252a32;
  background: var(--km-card, #fff);
  border: 1px solid var(--km-border, #e1dfda);
  border-radius: 8px;
  padding: 9px 11px;
}
.knowledge-manager .knowledge-product-profile input[readonly]:not([type='checkbox']) {
  color: var(--km-muted, #62656b);
  background: #f7f8fa;
}
.knowledge-product-profile input::placeholder,
.knowledge-product-profile textarea::placeholder {
  color: var(--km-muted, #62656b);
  opacity: 1;
}
.knowledge-product-profile textarea {
  resize: vertical;
  line-height: 1.6;
}
.knowledge-product-profile input:focus-visible,
.knowledge-product-profile textarea:focus-visible,
.knowledge-product-profile button:focus-visible {
  outline: 2px solid var(--km-accent, #405fe5);
  outline-offset: 2px;
}
.knowledge-product-profile-body {
  min-height: 0;
  padding: 18px;
  overflow: auto;
}
.knowledge-product-profile-grid {
  display: grid;
  grid-template-columns: minmax(260px, 30%) minmax(0, 1fr);
  gap: 22px;
}
.knowledge-product-profile-gallery {
  min-width: 0;
}
.knowledge-product-profile-main-image {
  width: min(100%, 400px);
  aspect-ratio: 1;
  overflow: hidden;
  border: 1px solid var(--km-border, #e1dfda);
  border-radius: 12px;
}
.knowledge-product-profile-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--km-muted, #62656b);
  font-size: 13px;
  text-align: center;
}
.knowledge-product-profile-thumbs {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  padding-bottom: 4px;
  overflow-x: auto;
}
.knowledge-product-profile-thumbs button {
  width: 56px;
  height: 56px;
  flex: none;
  padding: 2px;
  overflow: hidden;
}
.knowledge-product-profile-thumbs button.active {
  border-color: var(--km-accent, #405fe5);
  box-shadow: 0 0 0 1px var(--km-accent, #405fe5);
}
.knowledge-product-profile-image-count {
  display: block;
  color: var(--km-muted, #62656b);
  font-size: 12px;
}
.knowledge-product-profile-fields {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
}
.knowledge-product-profile-fields label,
.knowledge-product-profile-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: #323944;
  font-size: 13px;
}
.knowledge-product-profile-field-label {
  display: flex;
  align-items: center;
  gap: 7px;
}
.knowledge-product-profile-fields small {
  color: var(--km-muted, #62656b);
  font-size: 12px;
}
.knowledge-product-profile-platform {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 11px 12px;
  background: #f7f8fa;
  border: 1px solid var(--km-border, #e1dfda);
  border-radius: 8px;
}
.knowledge-product-profile-platform > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.platform-price-row {
  padding: 4px 0;
  border-top: 1px solid var(--km-border, #e1dfda);
}
.platform-price-row strong {
  white-space: nowrap;
}
.knowledge-product-profile-platform span {
  color: var(--km-muted, #62656b);
  font-size: 13px;
}
.knowledge-product-profile-platform strong {
  color: #252a32;
  font-weight: 600;
}
.knowledge-product-profile-platform strong.expired {
  color: #8a570a;
}
.knowledge-product-profile-platform small {
  color: var(--km-muted, #62656b);
  font-size: 12px;
}
.knowledge-product-profile-copy {
  margin-top: 18px;
}
.knowledge-product-profile-copy > span {
  display: flex;
  justify-content: space-between;
  color: #323944;
}
.product-context-facts {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
}
.knowledge-product-profile-copy small {
  color: var(--km-muted, #62656b);
  font-size: 12px;
}
.knowledge-product-profile-knowledge {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 14px;
  padding: 10px 12px;
  background: #f7f8fa;
  border: 1px solid var(--km-border, #e1dfda);
  border-radius: 10px;
}
.product-knowledge-cards {
  display: grid;
  width: 100%;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 215px), 1fr));
  gap: 10px;
  list-style: none;
  margin: 0;
  padding: 0;
}
.product-knowledge-cards li {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--km-border, #e1dfda);
  border-radius: 8px;
  background: #fff;
}
.product-knowledge-cards .point-open {
  display: grid;
  align-content: start;
  gap: 6px;
  flex: 1;
  border: 0;
  background: transparent;
  text-align: left;
  overflow-wrap: anywhere;
}
.product-knowledge-cards .point-open:hover {
  background: #f7f8fa;
}
.point-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px 6px;
}
.point-footer button {
  min-height: 28px;
  padding: 0 6px;
  border: 0;
  background: transparent;
}
.product-knowledge-cards .point-answer,
.product-knowledge-cards strong {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
.product-knowledge-cards small,
.product-knowledge-empty {
  color: var(--km-muted, #62656b);
}
.product-knowledge-empty {
  width: 100%;
  margin: 0;
}
.knowledge-product-profile-knowledge > div {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.knowledge-product-profile-panels button {
  min-height: 30px;
  padding: 3px 9px;
  font-size: 12px;
}
.knowledge-product-profile-knowledge span {
  color: var(--km-muted, #62656b);
  font-size: 13px;
}
.knowledge-product-profile-error {
  flex: 1;
  min-width: 0;
  margin: 0 auto 0 0;
  padding: 6px 9px;
  color: #a22832;
  background: #fff3f3;
  border: 1px solid #f1c9cc;
  border-radius: 8px;
}
.knowledge-product-profile-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  flex: none;
  min-height: 54px;
  padding: 10px 18px;
  border-top: 1px solid var(--km-border, #e1dfda);
}
.knowledge-product-profile-footer button {
  min-height: 32px;
}
.knowledge-product-profile-footer span {
  margin-right: auto;
  color: var(--km-muted, #62656b);
  font-size: 12px;
}
@media (max-width: 760px) {
  .knowledge-product-profile-body,
  .knowledge-product-profile-footer {
    padding: 12px;
  }
  .knowledge-product-profile-grid {
    grid-template-columns: 1fr;
    gap: 18px;
  }
  .knowledge-product-profile-main-image {
    width: min(100%, 260px);
    height: auto;
    aspect-ratio: 1 / 1;
    margin: 0 auto;
  }
  .knowledge-product-profile-knowledge {
    align-items: flex-start;
    flex-direction: column;
  }
  .knowledge-product-profile-footer {
    flex-wrap: nowrap;
  }
  .knowledge-product-profile-footer span {
    flex: 1;
    min-width: 0;
  }
}
</style>
