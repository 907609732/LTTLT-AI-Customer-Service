<script setup lang="ts" generic="T extends string | string[]">
import { computed } from 'vue'
import { ElOption, ElSelect } from 'element-plus'
import ProductChoice from './ProductChoice.vue'
import type { ProductOption } from './product-option'

const model = defineModel<T>({ required: true })
const props = defineProps<{
  options: ProductOption[]
  label: string
  emptyLabel?: string
  loadAsset?: (id: string) => Promise<string>
  multiple?: boolean
  disabled?: boolean
}>()
const byValue = computed(() => new Map(props.options.map((option) => [option.value, option])))
</script>

<template>
  <ElSelect
    v-model="model"
    :aria-label="label"
    :placeholder="label"
    :multiple="multiple"
    :disabled="disabled"
    :empty-values="[null, undefined]"
    class="shared-product-select"
    :class="{ 'shared-product-select--multiple': multiple }"
    popper-class="shared-product-select-popper"
    filterable
  >
    <template #label="{ value, label: selectedLabel }">
      <ProductChoice
        v-if="byValue.has(value)"
        class="shared-product-select-current"
        v-bind="byValue.get(value)!"
        :load-asset="loadAsset"
      />
      <span v-else>{{ selectedLabel }}</span>
    </template>
    <ElOption v-if="emptyLabel" :label="emptyLabel" value="" />
    <ElOption
      v-for="item in options"
      :key="item.value"
      :label="[item.title, item.subtitle].filter(Boolean).join(' · ')"
      :value="item.value"
    >
      <ProductChoice v-bind="item" :load-asset="loadAsset" />
    </ElOption>
  </ElSelect>
</template>

<style>
.shared-product-select {
  width: 100%;
}
.shared-product-select .el-select__wrapper {
  min-height: 42px;
}
.shared-product-select-current {
  --product-choice-size: 28px;
}
.shared-product-select--multiple .shared-product-select-current {
  --product-choice-size: 19px;
}
.shared-product-select--multiple .shared-product-select-current small {
  display: none;
}
.shared-product-select-popper .el-select-dropdown__item:has(.product-choice) {
  height: auto;
  min-height: 52px;
  padding-block: 6px;
}
</style>
