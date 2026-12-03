<script setup lang="ts">
import { getDesktop } from '../platform/desktop'
import { appVersionLabel } from './app-version-label'

const label = appVersionLabel(
  __APP_VERSION__,
  getDesktop().isPackaged === true,
  import.meta.env.VITE_TEST_BUILD === '1',
)
</script>

<template>
  <span class="app-version" :title="label" aria-label="软件版本">{{ label }}</span>
</template>

<style scoped>
.app-version {
  display: block;
  flex: 0 0 auto;
  box-sizing: border-box;
  padding: 8px 12px;
  color: #64748b;
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  user-select: text;
}
</style>
