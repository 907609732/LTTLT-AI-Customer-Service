<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { ProductReplyRequestPreview } from '@/shared/contracts/knowledge-client'

const props = defineProps<{ load: () => Promise<ProductReplyRequestPreview[]> }>()
const requests = ref<ProductReplyRequestPreview[]>([])
const selected = ref<number>()
const busy = ref(false)
const error = ref('')
async function refresh() {
  busy.value = true
  error.value = ''
  requests.value = []
  selected.value = undefined
  try {
    requests.value = await props.load()
    selected.value = requests.value[0]?.id
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}
onMounted(refresh)
</script>

<template>
  <section class="product-reply-requests" aria-label="发送上下文">
    <header>
      <div>
        <h3>实际发送的托管请求</h3>
        <p>显示本次运行中当前商品最近的请求。凭证和内嵌附件数据已隐藏。</p>
      </div>
      <button type="button" :disabled="busy" @click="refresh">刷新</button>
    </header>
    <p v-if="busy" role="status">正在读取请求…</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!requests.length">本次运行还没有此商品的托管回复请求。</p>
    <details
      v-for="request in requests"
      :key="request.id"
      :open="request.id === selected"
      @toggle="
        (event) => {
          const details = event.currentTarget as HTMLDetailsElement
          if (details.open) selected = request.id
          else if (selected === request.id) selected = undefined
        }
      "
    >
      <summary>
        {{ new Date(request.at).toLocaleString() }} · {{ request.model }} · {{ request.endpoint }}
      </summary>
      <template v-if="request.id === selected">
        <p v-if="request.truncated" role="status">正文超过预览上限，已截断。</p>
        <pre tabindex="0">{{ request.body }}</pre>
      </template>
    </details>
  </section>
</template>

<style scoped>
.product-reply-requests {
  min-height: 0;
  overflow: auto;
  padding: 20px;
}
.product-reply-requests header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}
.product-reply-requests h3 {
  margin: 0;
}
.product-reply-requests p {
  margin: 6px 0 12px;
  color: var(--km-muted, #606b7a);
}
.product-reply-requests details {
  padding: 10px;
  border-bottom: 1px solid var(--km-border, #e1dfda);
}
.product-reply-requests summary {
  cursor: pointer;
  overflow-wrap: anywhere;
}
.product-reply-requests pre {
  padding: 12px;
  background: #f5f7fa;
  border-radius: 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
