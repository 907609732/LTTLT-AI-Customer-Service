<script setup lang="ts">
import AppActionButton from '@/shared/ui/AppActionButton.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElDropdown, ElDropdownItem, ElDropdownMenu } from 'element-plus'
import type { DropdownInstance } from 'element-plus'
import IconClose from '@/UI/icons/IconClose.vue'
import IconDocument from '@/UI/icons/IconDocument.vue'
import IconMonitor from '@/UI/icons/IconMonitor.vue'
import IconSetting from '@/UI/icons/IconSetting.vue'
import type { LocalStore } from '@/shared/contracts/backend'
import { platformBrand } from '@/shared/ui/platform-brand'

const props = defineProps<{
  shop: LocalStore
  selected?: boolean
  busy?: boolean
  onboardingPending?: boolean
  pauseReason?: string
}>()
const emit = defineEmits<{
  open: []
  toggleAi: []
  showPauseReason: []
  sendMode: [mode: 'review' | 'auto']
  onboarding: []
  setup: []
  importKnowledge: []
  settings: []
  backend: []
  close: []
}>()
const dropdown = ref<DropdownInstance>()
const menuOpen = ref(false)
const platform = computed(() => platformBrand(props.shop.platform))
const displayName = computed(
  () => props.shop.storeName.trim() || platform.value.label + '店铺（待识别）',
)
const online = computed(() => props.shop.runtime.online)
const status = computed(() =>
  !props.pauseReason && !props.shop.aiEnabled && props.shop.aiRestore?.desiredEnabled
    ? props.shop.aiRestore.status === 'failed'
      ? 'AI 待核对'
      : props.shop.aiRestore.status === 'restoring'
        ? '正在恢复 AI'
        : '等待恢复 AI'
    : online.value
      ? '在线'
      : props.shop.runtime.open
        ? props.shop.runtime.authenticated === true
          ? '已登录，连接中'
          : '等待登录'
        : '未打开',
)
const error = computed(
  () =>
    props.shop.runtime.identityError ||
    props.shop.runtime.lastError ||
    props.shop.runtime.collectionError ||
    (!props.shop.aiEnabled && props.shop.aiRestore?.status === 'failed'
      ? props.shop.aiRestore.message
      : '') ||
    '',
)
type MenuCommand =
  | 'setup'
  | 'importKnowledge'
  | 'settings'
  | 'backend'
  | 'close'
  | 'review'
  | 'auto'
const menu = [
  { command: 'setup', label: '基础设置', icon: IconSetting },
  { command: 'importKnowledge', label: '知识库', icon: IconDocument },
  { command: 'backend', label: '店铺后台', icon: IconMonitor },
  { command: 'close', label: '关闭', icon: IconClose },
] as const
function closeMenu() {
  dropdown.value?.handleClose()
}
function openShop() {
  if (!props.busy) emit('open')
}
function command(value: MenuCommand) {
  if (props.busy) return
  switch (value) {
    case 'setup':
      emit('setup')
      break
    case 'importKnowledge':
      emit('importKnowledge')
      break
    case 'settings':
      emit('settings')
      break
    case 'backend':
      emit('backend')
      break
    case 'close':
      emit('close')
      break
    case 'review':
    case 'auto':
      emit('sendMode', value)
      break
  }
}
function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.stopPropagation()
    closeMenu()
  } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
    event.preventDefault()
    event.stopPropagation()
    if (!props.busy) dropdown.value?.handleOpen()
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    openShop()
  }
}
watch(() => [props.shop.id, props.selected, props.busy], closeMenu)
onBeforeUnmount(closeMenu)
</script>

<template>
  <ElDropdown
    ref="dropdown"
    class="store-sidebar-dropdown"
    trigger="contextmenu"
    placement="bottom-end"
    :disabled="busy"
    :show-timeout="0"
    :hide-timeout="0"
    :popper-options="{
      modifiers: [{ name: 'flip', options: { fallbackPlacements: ['top-end'] } }],
    }"
    @command="command"
    @visible-change="menuOpen = $event"
  >
    <div class="store-sidebar-trigger" tabindex="-1">
      <article
        class="store-sidebar-card"
        :class="{ selected, busy }"
        :data-store="shop.id"
        role="button"
        tabindex="0"
        :aria-label="`打开${displayName}工作台`"
        :aria-pressed="Boolean(selected)"
        :aria-disabled="Boolean(busy)"
        @click="openShop"
        @keydown="keyboard"
      >
        <img
          v-if="platform.icon"
          class="platform-logo"
          :src="platform.icon"
          :alt="platform.label"
        />
        <span v-else class="platform-placeholder" aria-hidden="true">店</span>
        <div class="store-information">
          <div class="store-title-row">
            <span class="store-name" :title="displayName">{{ displayName }}</span>
            <button
              type="button"
              class="store-more"
              title="更多操作，也可右键店铺卡片"
              :aria-label="displayName + '的更多操作'"
              aria-haspopup="menu"
              :aria-expanded="menuOpen"
              :disabled="busy"
              @click.stop="menuOpen ? closeMenu() : dropdown?.handleOpen()"
              @keydown.enter.stop
              @keydown.space.stop
            >
              ⋯
            </button>
            <button
              type="button"
              class="store-ai-switch"
              :class="{ enabled: shop.aiEnabled }"
              role="switch"
              :aria-checked="shop.aiEnabled"
              :title="pauseReason || shop.aiRestore?.message"
              :aria-label="`${shop.aiEnabled ? '关闭' : shop.aiRestore?.desiredEnabled && ['waiting', 'restoring'].includes(shop.aiRestore.status) ? '取消恢复' : '开启'}${displayName} AI`"
              :disabled="busy"
              @click.stop="!busy && emit('toggleAi')"
              @keydown.stop
            >
              <span class="switch-thumb" /><span class="switch-label">AI</span>
            </button>
          </div>
          <div class="store-status-row">
            <span class="store-status" :class="{ online }"><i />{{ status }}</span>
            <span class="platform-label" :title="platform.label">{{ platform.label }}</span>
            <span class="send-mode">{{ shop.sendMode === 'auto' ? '自动发送' : '审核发送' }}</span>
          </div>
          <button
            v-if="pauseReason && online"
            type="button"
            class="store-ai-paused"
            :title="pauseReason"
            @click.stop="emit('showPauseReason')"
            @keydown.stop
          >
            AI 已暂停 · 查看原因
          </button>
          <span v-else-if="error" class="store-error" :title="error">{{ error }}</span>
          <AppActionButton
            v-if="onboardingPending"
            tone="warning"
            stretch
            size="small"
            class="store-onboarding"
            :aria-label="displayName + '，新手引导未完成，继续引导'"
            :disabled="busy"
            @click.stop="emit('onboarding')"
            @keydown.stop
          >
            新手引导未完成 · 继续 <span aria-hidden="true">›</span>
          </AppActionButton>
        </div>
      </article>
    </div>
    <template #dropdown>
      <ElDropdownMenu class="store-sidebar-menu" @keydown.esc="closeMenu">
        <ElDropdownItem
          v-for="item in menu"
          :key="item.command"
          :command="item.command"
          :disabled="busy"
          :divided="item.command === 'close'"
          :class="{ 'close-item': item.command === 'close' }"
        >
          <span class="menu-icon" aria-hidden="true"><component :is="item.icon" /></span>
          {{ item.label }}
        </ElDropdownItem>
        <ElDropdownItem
          command="review"
          :disabled="busy"
          divided
          :class="{ 'mode-selected': shop.sendMode !== 'auto' }"
        >
          <span class="menu-icon" aria-hidden="true">{{ shop.sendMode !== 'auto' ? '✓' : '' }}</span
          >审核发送
        </ElDropdownItem>
        <ElDropdownItem
          command="auto"
          :disabled="busy"
          :class="{ 'mode-selected': shop.sendMode === 'auto' }"
        >
          <span class="menu-icon" aria-hidden="true">{{ shop.sendMode === 'auto' ? '✓' : '' }}</span
          >自动发送
        </ElDropdownItem>
      </ElDropdownMenu>
    </template>
  </ElDropdown>
</template>

<style scoped>
.store-sidebar-dropdown,
.store-sidebar-trigger {
  display: block;
  width: 100%;
  min-width: 0;
}
.store-sidebar-card {
  box-sizing: border-box;
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 72px;
  padding: 11px 10px 11px 12px;
  border: 1px solid transparent;
  border-left: 3px solid transparent;
  border-radius: 7px;
  color: #25344c;
  cursor: pointer;
  text-align: left;
  background: transparent;
}
.store-sidebar-card:hover {
  background: #f1f5ff;
}
.store-sidebar-card.selected {
  border-color: #e0e8fc;
  border-left-color: #3478fa;
  background: #eaf0fd;
}
.store-sidebar-card:focus-visible {
  outline: 2px solid #3478fa;
  outline-offset: -2px;
}
.store-sidebar-card.busy {
  cursor: progress;
  opacity: 0.65;
}
.store-onboarding {
  margin-top: 6px;
}
.platform-logo,
.platform-placeholder {
  width: 43px;
  height: 43px;
  flex: 0 0 43px;
  object-fit: contain;
  border-radius: 9px;
}
.platform-placeholder {
  display: grid;
  place-items: center;
  background: #dfeaff;
  color: #3478fa;
  font-size: 22px;
}
.store-information {
  flex: 1;
  min-width: 0;
}
.store-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
}
.store-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
  line-height: 22px;
}
.store-more {
  flex: 0 0 24px;
  height: 24px;
  margin-left: auto;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #52627a;
  font-size: 18px;
  cursor: pointer;
}
.store-more:hover,
.store-more:focus-visible {
  background: #dce6ff;
  color: #2453e8;
}
.store-ai-switch {
  display: flex;
  flex: 0 0 30px;
  align-items: center;
  justify-content: space-between;
  width: 30px;
  height: 16px;
  padding: 1px 3px 1px 1px;
  border: 0;
  border-radius: 9px;
  background: #dce2ec;
  color: #8493a9;
  cursor: pointer;
}
.switch-thumb {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: white;
  box-shadow: 0 1px 3px #9aabc4;
}
.switch-label {
  font-size: 8px;
  line-height: 1;
}
.store-ai-switch.enabled {
  background: #3478fa;
  color: white;
  flex-direction: row-reverse;
  padding: 1px 1px 1px 3px;
}
.store-ai-switch:disabled {
  cursor: progress;
}
.store-status-row {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #8a9ab2;
  font-size: 11px;
  line-height: 19px;
}
.store-status {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  color: #8a9ab2;
}
.store-status i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #a9b4c5;
}
.store-status.online {
  color: #3478fa;
}
.store-status.online i {
  background: #3478fa;
}
.platform-label,
.store-error {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.store-error {
  display: block;
  color: #c15e46;
  font-size: 10px;
  line-height: 13px;
  max-width: 100%;
}
.store-ai-paused {
  display: block;
  margin-top: 3px;
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: #fff0e9;
  color: #a13f24;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.store-sidebar-menu {
  box-sizing: border-box;
  width: 154px;
  padding: 6px 0;
}
.store-sidebar-menu :deep(.el-dropdown-menu__item) {
  gap: 10px;
  min-height: 31px;
  padding: 0 15px;
  font-size: 13px;
}
.menu-icon {
  display: grid;
  flex: 0 0 16px;
  place-items: center;
  width: 16px;
  text-align: center;
  font-size: 16px;
}
.menu-icon svg {
  display: block;
  width: 14px;
  height: 14px;
}
.store-sidebar-menu :deep(.close-item:not(.is-disabled)) {
  color: #f04f4f;
}
.send-mode {
  margin-left: auto;
  font-size: 10px;
  white-space: nowrap;
}
.store-sidebar-menu :deep(.mode-selected) {
  color: #3478fa;
}
</style>
