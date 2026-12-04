<script setup lang="ts">
import { ElButton } from 'element-plus'

withDefaults(
  defineProps<{
    tone?: 'primary' | 'warning' | 'success' | 'danger'
    stretch?: boolean
    highlight?: boolean
  }>(),
  { tone: 'primary' },
)
</script>

<template>
  <ElButton
    type="primary"
    class="app-action-button"
    :class="{ 'is-stretched': stretch, 'is-highlighted': highlight }"
    :data-tone="tone"
  >
    <slot />
  </ElButton>
</template>

<style scoped>
.app-action-button.el-button {
  --action-button-color: #2456d8;
  --el-button-bg-color: var(--action-button-color);
  --el-button-border-color: var(--el-button-bg-color);
  --el-button-hover-bg-color: color-mix(in srgb, var(--action-button-color) 90%, black);
  --el-button-hover-border-color: var(--el-button-hover-bg-color);
  --el-button-active-bg-color: color-mix(in srgb, var(--action-button-color) 80%, black);
  --el-button-active-border-color: var(--el-button-active-bg-color);
  --el-button-disabled-bg-color: color-mix(in srgb, var(--action-button-color) 45%, white);
  --el-button-disabled-border-color: var(--el-button-disabled-bg-color);
  --action-button-ring: color-mix(in srgb, var(--action-button-color) 30%, transparent);
  max-width: 100%;
  min-width: 0;
  min-height: 36px;
  height: auto;
  border-radius: 6px;
  font-weight: 650;
  line-height: 1.25;
  white-space: normal;
  overflow-wrap: anywhere;
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    transform 150ms ease;
}
.app-action-button.el-button--small {
  min-height: 28px;
  padding-inline: 9px;
}
.app-action-button.el-button--large {
  min-height: 42px;
}
.app-action-button[data-tone='warning'] {
  --action-button-color: #9a3412;
}
.app-action-button[data-tone='success'] {
  --action-button-color: #157044;
}
.app-action-button[data-tone='danger'] {
  --action-button-color: #b42318;
}
.app-action-button.is-stretched {
  width: 100%;
}
.app-action-button:enabled:not(.is-loading):active {
  transform: translateY(1px);
}
.app-action-button:focus-visible {
  outline: 2px solid var(--action-button-color);
  outline-offset: 3px;
}
.app-action-button.is-highlighted:enabled:not(.is-loading) {
  box-shadow: 0 0 0 3px var(--action-button-ring);
  animation: action-button-highlight 1s ease-out 2;
}
@keyframes action-button-highlight {
  from {
    box-shadow: 0 0 0 0 var(--action-button-ring);
  }
  to {
    box-shadow: 0 0 0 4px var(--action-button-ring);
  }
}
@media (prefers-reduced-motion: reduce) {
  .app-action-button.el-button {
    transition: none;
  }
  .app-action-button.is-highlighted:enabled:not(.is-loading) {
    animation: none;
  }
  .app-action-button:enabled:not(.is-loading):active {
    transform: none;
  }
}
</style>
