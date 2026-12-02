<script setup lang="ts">
import type { QcEvidence } from '@/shared/contracts/qc-evidence'
defineProps<{ evidence?: QcEvidence }>()
</script>
<template>
  <details v-if="evidence?.citations.length" class="qc-evidence">
    <summary>本轮检索到的问答（{{ evidence.citations.length }}）</summary>
    <dl v-for="item in evidence.citations" :key="item.entryId">
      <dt>{{ item.question }}</dt>
      <dd>{{ item.answer }}</dd>
    </dl>
  </details>
</template>
<style scoped>
.qc-evidence {
  margin-block: 8px;
}
summary {
  cursor: pointer;
}
dt {
  font-weight: 600;
}
dd {
  margin: 4px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
