<script setup lang="ts">
import ProductImage from './ProductImage.vue'

defineProps<{
  title: string
  subtitle?: string
  assetId?: string
  imageUrl?: string
  loadAsset?: (id: string) => Promise<string>
  textOnly?: boolean
  imageOnly?: boolean
}>()
</script>

<template>
  <span class="product-choice">
    <ProductImage
      v-if="!textOnly"
      class="product-choice__image"
      defer
      :asset-id="assetId"
      :src="imageUrl"
      :load-asset="loadAsset"
      :alt="imageOnly ? title : ''"
    />
    <span v-if="!imageOnly" class="product-choice__text">
      <strong :title="title">{{ title }}</strong>
      <small v-if="subtitle">{{ subtitle }}</small>
    </span>
    <slot />
  </span>
</template>

<style scoped>
.product-choice {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  text-align: left;
  line-height: 1.4;
}
.product-choice .product-choice__image {
  width: var(--product-choice-size, 40px);
  height: var(--product-choice-size, 40px);
  flex: none;
  box-sizing: border-box;
  border: 1px solid var(--km-border, #dce2eb);
  border-radius: 7px;
}
.product-choice__text {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.product-choice__text strong,
.product-choice__text small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.product-choice__text strong {
  font-size: 13px;
  font-weight: 600;
}
.product-choice__text small {
  color: var(--km-muted, #606a7c);
  font-size: 11px;
}
.product-choice__image :deep(.knowledge-product-image-state) {
  padding: 2px;
  font-size: 9px;
}
</style>
