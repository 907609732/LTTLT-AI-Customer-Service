<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElDropdown, ElDropdownItem, ElDropdownMenu } from 'element-plus'
import type { LocalStore } from '@/shared/contracts/backend'
import pdd from '@/UI/images/workbench-platform-pdd.png'
import douyin from '@/UI/images/workbench-platform-doudian.png'
import qianniu from '@/UI/images/workbench-platform-qianniu.png'
import qianfan from '@/UI/images/workbench-platform-qianfan.png'
import kuaishou from '@/UI/images/workbench-platform-kuaishou.png'
import jd from '@/UI/images/workbench-platform-jingmai.png'
import wechat from '@/UI/images/workbench-platform-wechat.png'
import xianyu from '@/UI/images/workbench-platform-xianyu.png'

const props = withDefaults(
  defineProps<{
    disabled?: boolean
    storeId: string
    stores: LocalStore[]
    platforms?: { id: string; label: string }[]
  }>(),
  { platforms: () => [] },
)
const emit = defineEmits<{ change: [storeId: string] }>()
const expanded = ref(false)
const current = computed(() => props.stores.find((store) => store.id === props.storeId))
const icons: Record<string, string> = {
  'pdd-web': pdd,
  'pdd-client': pdd,
  'doudian-web': douyin,
  'doudian-client': douyin,
  qianniu,
  qianfan,
  kuaishou,
  jd,
  wechat,
  xianyu,
}
const labels: Record<string, string> = {
  'pdd-web': '拼多多',
  'pdd-client': '拼多多客户端',
  'doudian-web': '抖店',
  'doudian-client': '抖店客户端',
  qianniu: '千牛',
  qianfan: '千帆',
  kuaishou: '快手',
  jd: '京麦',
  wechat: '微信',
  xianyu: '闲鱼',
  'sim-local': '本机模拟',
}
const platformLabel = (shop?: LocalStore) =>
  props.platforms.find((row) => row.id === shop?.platform)?.label ||
  labels[shop?.platform || ''] ||
  shop?.platform ||
  ''
const authenticated = (shop?: LocalStore) =>
  shop?.runtime.authenticated === true && shop.runtime.online
const status = (shop?: LocalStore) =>
  !shop
    ? '未选择店铺'
    : shop.runtime.authenticated === false || !shop.runtime.online
      ? '未登录'
      : !authenticated(shop)
        ? '登录状态待确认'
        : shop.aiEnabled
          ? 'AI 已开启'
          : 'AI 已关闭'
function choose(id: string) {
  if (!props.disabled && id !== props.storeId && props.stores.some((store) => store.id === id))
    emit('change', id)
}
</script>

<template>
  <ElDropdown
    trigger="click"
    placement="bottom-end"
    :disabled="disabled || !stores.length"
    popper-class="knowledge-store-menu"
    @command="choose"
    @visible-change="expanded = $event"
  >
    <button
      type="button"
      class="knowledge-store-card"
      :class="{ expanded }"
      data-testid="knowledge-store"
      :data-store-id="storeId"
      aria-label="切换知识库店铺"
      :aria-expanded="expanded"
      :disabled="disabled || !stores.length"
    >
      <img
        v-if="current && icons[current.platform]"
        :src="icons[current.platform]"
        :alt="platformLabel(current)"
      />
      <span v-else class="knowledge-store-icon" aria-hidden="true">店</span>
      <span class="knowledge-store-copy">
        <strong :title="current?.storeName">{{
          current?.storeName || current?.id || '选择店铺'
        }}</strong>
        <span class="knowledge-store-meta"
          ><span>{{ platformLabel(current) }}</span
          ><span
            class="knowledge-store-status"
            :class="{
              online: authenticated(current) && current?.aiEnabled,
              paused: authenticated(current) && !current?.aiEnabled,
            }"
            ><i aria-hidden="true"></i>{{ status(current) }}</span
          ></span
        >
      </span>
      <svg class="knowledge-store-chevron" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m4 6 4 4 4-4" />
      </svg>
    </button>
    <template #dropdown>
      <ElDropdownMenu class="knowledge-store-options">
        <ElDropdownItem
          v-for="shop in stores"
          :key="shop.id"
          :command="shop.id"
          :data-store-option="shop.id"
          class="knowledge-store-option"
          :class="{ selected: shop.id === storeId }"
          :aria-current="shop.id === storeId ? 'true' : undefined"
        >
          <img v-if="icons[shop.platform]" :src="icons[shop.platform]" :alt="platformLabel(shop)" />
          <span v-else class="knowledge-store-icon" aria-hidden="true">店</span>
          <span class="knowledge-store-copy"
            ><strong :title="shop.storeName">{{ shop.storeName || shop.id }}</strong
            ><span class="knowledge-store-meta"
              ><span>{{ platformLabel(shop) }}</span
              ><span
                class="knowledge-store-status"
                :class="{
                  online: authenticated(shop) && shop.aiEnabled,
                  paused: authenticated(shop) && !shop.aiEnabled,
                }"
                ><i aria-hidden="true"></i>{{ status(shop) }}</span
              ></span
            ></span
          >
        </ElDropdownItem>
      </ElDropdownMenu>
    </template>
  </ElDropdown>
</template>

<style scoped>
.knowledge-store-card {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 286px;
  max-width: 100%;
  min-width: 0;
  padding: 12px 16px;
  border: 1px solid #e4e8f0;
  border-radius: 14px;
  background: #fff;
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
}
.knowledge-store-card:hover {
  border-color: #adc3ff;
}
.knowledge-store-card:focus-visible,
.knowledge-store-card.expanded {
  border-color: #3976ff;
  box-shadow: 0 0 0 3px #3976ff1a;
  outline: none;
}
.knowledge-store-card img,
.knowledge-store-option img,
.knowledge-store-icon {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  flex: none;
  object-fit: contain;
}
.knowledge-store-icon {
  display: grid;
  place-items: center;
  background: #edf3ff;
  color: #3976ff;
  font-size: 22px;
}
.knowledge-store-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.knowledge-store-copy strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #24344e;
  font-size: 15px;
  line-height: 20px;
}
.knowledge-store-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #8490a3;
  line-height: 16px;
}
.knowledge-store-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
.knowledge-store-status i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #a7b0bf;
}
.knowledge-store-status.online {
  color: #188954;
}
.knowledge-store-status.online i {
  background: #20af6a;
}
.knowledge-store-status.paused {
  color: #b87919;
}
.knowledge-store-status.paused i {
  background: #c58a2d;
}
.knowledge-store-chevron {
  flex: none;
  width: 16px;
  height: 16px;
  fill: none;
  stroke: #8691a1;
  stroke-width: 1.6;
  transition: transform 0.15s;
}
.expanded .knowledge-store-chevron {
  transform: rotate(180deg);
}
.knowledge-store-options {
  width: 310px;
  max-width: calc(100vw - 32px);
  max-height: 400px;
  overflow-y: auto;
  padding: 6px;
  border-radius: 16px;
}
.knowledge-store-option {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  border-radius: 12px;
}
.knowledge-store-option.selected {
  background: #edf2ff;
}
@media (max-width: 600px) {
  .knowledge-store-card {
    width: 218px;
    padding: 10px 12px;
    gap: 8px;
  }
}
</style>
<style>
.knowledge-store-menu.el-popper {
  border-radius: 18px;
  box-shadow: 0 10px 32px #24344e24;
}
.knowledge-store-menu .el-popper__arrow {
  display: none;
}
</style>
