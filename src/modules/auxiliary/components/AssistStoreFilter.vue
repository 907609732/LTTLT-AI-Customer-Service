<script setup lang="ts">
import { computed } from 'vue'
import { ElOption, ElSelect } from 'element-plus'
import IconShop from '@/UI/icons/IconShop.vue'
import type { LocalStore } from '@/shared/contracts/backend'
import { platformBrand } from '@/shared/ui/platform-brand'

const props = defineProps<{ stores: LocalStore[]; disabled?: boolean }>()
const storeId = defineModel<string>({ required: true })
const selected = computed(() => props.stores.find((shop) => shop.id === storeId.value))
const selectedIcon = computed(() => selected.value && platformBrand(selected.value.platform).icon)
</script>

<template>
  <ElSelect
    v-model="storeId"
    :disabled="disabled"
    :empty-values="[null, undefined]"
    size="small"
    class="assist-shop-filter"
    popper-class="assist-shop-filter-menu"
    :fit-input-width="false"
    placement="bottom-end"
    aria-label="辅助中心店铺筛选"
    placeholder="全部店铺"
  >
    <template #prefix>
      <img v-if="selectedIcon" :src="selectedIcon" class="shop-filter-icon" alt="" />
      <IconShop v-else class="shop-filter-icon" />
    </template>
    <ElOption value="" label="全部店铺">
      <span class="shop-filter-option"><IconShop class="shop-filter-icon" />全部店铺</span>
    </ElOption>
    <ElOption
      v-for="shop in stores"
      :key="shop.id"
      :value="shop.id"
      :label="shop.storeName || '待识别店铺'"
    >
      <span class="shop-filter-option" :title="shop.storeName">
        <img
          v-if="platformBrand(shop.platform).icon"
          :src="platformBrand(shop.platform).icon"
          class="shop-filter-icon"
          :alt="platformBrand(shop.platform).label"
        />
        <IconShop v-else class="shop-filter-icon" />
        <span>{{ shop.storeName || '待识别店铺' }}</span>
      </span>
    </ElOption>
  </ElSelect>
</template>

<style scoped>
.assist-shop-filter {
  width: 112px;
  min-width: 0;
}
.shop-filter-icon {
  height: 15px;
  width: 15px;
  flex: none;
  object-fit: contain;
  border-radius: 3px;
}
.shop-filter-option {
  display: flex;
  align-items: center;
  gap: 7px;
  max-width: 210px;
}
.shop-filter-option > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
