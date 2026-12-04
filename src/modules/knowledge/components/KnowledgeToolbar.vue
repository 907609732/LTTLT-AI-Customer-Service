<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { ElDropdown, ElDropdownMenu, ElDropdownItem, type DropdownInstance } from 'element-plus'
import { Download, Box, Plus, ArrowDown } from '@element-plus/icons-vue'
const props = defineProps<{
  busy: boolean
  storeName?: string
  storeId: string
  tab: string
  contextKey: string
  readOnly?: boolean
  capabilities?: { catalog?: boolean; import?: boolean; learn?: boolean }
}>()
const emit = defineEmits<{
  catalog: []
  archive: []
  sources: []
  write: []
  backup: []
  restore: []
}>()
const importMenu = ref<DropdownInstance>(),
  backupMenu = ref<DropdownInstance>()
const menus = () => [importMenu.value, backupMenu.value]
function closeMenus() {
  for (const menu of menus()) menu?.handleClose()
}
function visible(index: number, open: boolean) {
  if (open)
    menus().forEach((menu, i) => {
      if (i !== index) menu?.handleClose()
    })
}
function importCommand(command: string) {
  if (props.busy || !props.storeId) return
  if (command === 'catalog' && props.capabilities?.catalog) emit('catalog')
  else if (command === 'archive' && props.capabilities?.import) emit('archive')
  else if (command === 'sources' && props.capabilities?.import) emit('sources')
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
    <ElDropdown
      ref="importMenu"
      trigger="click"
      placement="bottom-start"
      popper-class="knowledge-toolbar-menu"
      @visible-change="visible(0, $event)"
      @command="importCommand"
    >
      <button type="button" class="primary" :disabled="busy || !storeId">
        <Download aria-hidden="true" />{{ tab === 'products' ? '导入商品' : '导入'
        }}<ArrowDown class="chevron" aria-hidden="true" />
      </button>
      <template #dropdown
        ><ElDropdownMenu @keydown.esc="closeMenus">
          <ElDropdownItem command="catalog" :disabled="busy || !storeId || !capabilities?.catalog"
            >导入平台商品</ElDropdownItem
          >
          <ElDropdownItem command="archive" :disabled="busy || !storeId || !capabilities?.import"
            >导入本机归档聊天</ElDropdownItem
          >
          <ElDropdownItem command="sources" :disabled="busy || !storeId || !capabilities?.import"
            >导入资料文件</ElDropdownItem
          >
        </ElDropdownMenu></template
      >
    </ElDropdown>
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
      @visible-change="visible(1, $event)"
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
