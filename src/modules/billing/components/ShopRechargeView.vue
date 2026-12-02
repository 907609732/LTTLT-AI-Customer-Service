<script setup lang="ts">
import BillingDashboard from './BillingDashboard.vue'
</script>
<template>
  <div class="recharge-page">
    <BillingDashboard section="plans" />
  </div>
</template>
<style scoped>
.recharge-page {
  height: 100%;
  overflow: auto;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif;
  background: #f5f8fc;
}
</style>
