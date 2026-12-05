<script setup lang="ts">
import { computed, ref } from 'vue'
import { Goods, Link } from '@element-plus/icons-vue'
import type { MessageLinkCardDetails } from './message-link'

const props = defineProps<{ card: MessageLinkCardDetails }>()
const failedImages = ref(new Set<string>())
const image = computed(() => props.card.images.find((url) => !failedImages.value.has(url)))
</script>

<template>
  <div class="message-link-card" :class="{ 'message-link-product': card.product }">
    <img
      v-if="image"
      :src="image"
      class="message-link-image"
      loading="lazy"
      referrerpolicy="no-referrer"
      alt=""
      @error="failedImages.add(image)"
    />
    <span v-else class="message-link-icon" aria-hidden="true">
      <component :is="card.product ? Goods : Link" />
    </span>
    <div class="message-link-copy">
      <strong>{{ card.title }}</strong>
      <span>{{ card.detail }}</span>
    </div>
  </div>
</template>

<style scoped>
.message-link-card {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 10px;
  padding: 12px 16px;
  border: 1px solid #dfe4ed;
  border-radius: 5px 14px 14px;
  box-shadow: 0 2px 5px #202c380a;
  background: white;
  color: #202c38;
  font-size: 15px;
  line-height: 1.55;
}
.message-link-icon {
  display: grid;
  place-items: center;
  flex: 0 0 34px;
  height: 34px;
  border-radius: 8px;
  color: #315bcc;
  background: #eaf0ff;
}
.message-link-icon svg {
  width: 18px;
}
.message-link-product .message-link-icon,
.message-link-image {
  flex: 0 0 48px;
  width: 48px;
  height: 48px;
  border-radius: 8px;
}
.message-link-image {
  object-fit: cover;
}
.message-link-copy {
  display: grid;
  min-width: 0;
  gap: 2px;
  overflow-wrap: anywhere;
}
.message-link-copy span {
  color: #59697a;
  font-size: 12px;
}
</style>
