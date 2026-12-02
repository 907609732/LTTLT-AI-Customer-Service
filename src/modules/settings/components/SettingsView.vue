<script setup lang="ts">
import { useRuntimeStore } from '@/shared/state/runtime'
import ReplyPacingSettings from './ReplyPacingSettings.vue'
const runtime = useRuntimeStore()
</script>
<template><ReplyPacingSettings :store-id="runtime.selectedStoreId" /></template>
