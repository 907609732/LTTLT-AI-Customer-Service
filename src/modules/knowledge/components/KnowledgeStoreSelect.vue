<script setup lang="ts">
import { computed } from 'vue'
import { ElOption, ElSelect } from 'element-plus'
import type { LocalStore } from '@/shared/contracts/backend'
import { platformBrand } from '@/shared/ui/platform-brand'

const props = withDefaults(
  defineProps<{ stores: LocalStore[]; value: string; disabled?: boolean }>(),
  { disabled: false },
)
const emit = defineEmits<{ change: [storeId: string] }>()
const current = computed(() => props.stores.find((shop) => shop.id === props.value))
const currentBrand = computed(() =>
  current.value ? platformBrand(current.value.platform) : undefined,
)
const name = (shop: LocalStore) => shop.storeName || shop.id
const optionLabel = (shop: LocalStore) => `${name(shop)} / ${platformBrand(shop.platform).label}`
const currentLabel = computed(() => (current.value ? optionLabel(current.value) : ''))
/**
 * ElSelect 本身不随内容伸缩；按当前显示文字估算宽度（中日韩字符≈14px，其余≈8px），
 * 再加图标/箭头/内边距，夹在 CSS 的 min/max-width 之间，超长交给省略号与 title。
 */
const selectWidth = computed(() => {
  const text = currentLabel.value || '请先添加店铺'
  let width = 0
  for (const char of text) width += /[\u2e80-\uffff]/.test(char) ? 14 : 8
  return `${Math.ceil(width + (currentBrand.value?.icon ? 26 : 0) + 46)}px`
})
function select(next: unknown) {
  if (typeof next === 'string' && next && next !== props.value) emit('change', next)
}
</script>
<template>
  <label class="knowledge-store-picker" :title="currentLabel || undefined">
    <span class="knowledge-store-picker-label">当前店铺</span>
    <ElSelect
      class="knowledge-store-select"
      :style="{ width: selectWidth }"
      data-testid="knowledge-store"
      :data-store-id="value"
      popper-class="knowledge-store-popper"
      :model-value="value"
      :disabled="disabled || !stores.length"
      placeholder="请先添加店铺"
      aria-label="当前店铺"
      @update:model-value="select"
    >
      <template #prefix>
        <img
          v-if="currentBrand?.icon"
          class="knowledge-store-icon"
          :src="currentBrand.icon"
          alt=""
        />
      </template>
      <ElOption v-for="shop in stores" :key="shop.id" :value="shop.id" :label="optionLabel(shop)">
        <span class="knowledge-store-option" :data-store-id="shop.id">
          <img
            v-if="platformBrand(shop.platform).icon"
            class="knowledge-store-icon"
            :src="platformBrand(shop.platform).icon"
            alt=""
          />
          <span class="knowledge-store-option-name">{{ name(shop) }}</span>
          <span class="knowledge-store-option-platform"
            >/ {{ platformBrand(shop.platform).label }}</span
          >
        </span>
      </ElOption>
    </ElSelect>
  </label>
</template>
