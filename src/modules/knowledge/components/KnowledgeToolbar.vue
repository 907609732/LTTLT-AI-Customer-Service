<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { ElDropdown, ElDropdownMenu, ElDropdownItem, type DropdownInstance } from 'element-plus'
import { Download, Box, Plus, ArrowDown } from '@element-plus/icons-vue'
const props = defineProps<{
  busy: boolean
  storeName?: string
  storeId: string
  contextKey: string
  readOnly?: boolean
  capabilities?: { catalog?: boolean; import?: boolean; learn?: boolean }
}>()
const emit = defineEmits<{
  catalog: []
  write: []
  backup: []
  restore: []
}>()
const backupMenu = ref<DropdownInstance>()
function closeMenus() {
  backupMenu.value?.handleClose()
}
function backupCommand(command: string) {
  if (props.busy || !props.storeId) return
  if (command === 'backup') emit('backup')
  else if (command === 'restore') emit('restore')
}
watch(() => props.contextKey, closeMenus)
onBeforeUnmount(closeMenus)
</script>
<template>
  <div class="knowledge-toolbar-actions" @keydown.esc="closeMenus">
    <button
      type="button"
      class="primary"
      :disabled="busy || !storeId || !capabilities?.catalog"
      @click="emit('catalog')"
    >
      <Download aria-hidden="true" />导入平台商品
    </button>
    <button
      type="button"
      data-testid="write-one"
      :disabled="busy || readOnly || !storeId"
      @click="emit('write')"
    >
      <Plus aria-hidden="true" />自己写一件
    </button>
    <ElDropdown
      ref="backupMenu"
      trigger="click"
      placement="bottom-start"
      popper-class="knowledge-toolbar-menu"
      @command="backupCommand"
    >
      <button type="button" :disabled="busy || !storeId">
        <Box aria-hidden="true" />备份<ArrowDown class="chevron" aria-hidden="true" />
      </button>
      <template #dropdown
        ><ElDropdownMenu @keydown.esc="closeMenus">
          <ElDropdownItem
            disabled
            class="knowledge-menu-scope"
            :title="`当前店铺：${storeName || storeId || '未选择'}`"
            >当前店铺：{{ storeName || storeId || '未选择' }}</ElDropdownItem
          >
          <ElDropdownItem command="backup" :disabled="busy || !storeId">备份本店</ElDropdownItem>
          <ElDropdownItem command="restore" :disabled="busy || !storeId">恢复本店</ElDropdownItem>
        </ElDropdownMenu></template
      >
    </ElDropdown>
  </div>
</template>
