<!--
  配置中心（源码级还原）
  原始实现：Vue3 + Element Plus，左侧功能导航 + 右侧动态面板。
  页面按注册面板导航，业务动作由领域模块服务处理。
-->
<script setup lang="ts">
import { computed, ref, watch, type Component } from 'vue'
import { useShopSetupStore } from '@/modules/shops'
import { openKnowledgeManager } from '@/modules/knowledge'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useRoute, useRouter } from 'vue-router'
import SidebarFooter from '@/app/components/SidebarFooter.vue'
import ContactQrDialog from '@/shared/ui/ContactQrDialog.vue'
import { useTask } from '@/shared/ui/use-task'
import {
  navGroups,
  panelRegistry,
  resolvePanelKey,
  type PanelKey,
  type NavItem,
} from '../navigation'
import { Picture } from '@element-plus/icons-vue'
import IconDataLine from '@/UI/icons/IconDataLine.vue'
import IconShop from '@/UI/icons/IconShop.vue'
import IconCopyDocument from '@/UI/icons/IconCopyDocument.vue'
import IconChatDotRound from '@/UI/icons/IconChatDotRound.vue'
const navIcons: Partial<Record<PanelKey, Component>> = {
  home: IconDataLine,
  shops: IconShop,
  media: IconCopyDocument,
  knowledge: IconCopyDocument,
  qc: IconChatDotRound,
  image: Picture,
}
const router = useRouter(),
  route = useRoute()
const setup = useShopSetupStore()
const runtime = useRuntimeStore()
const task = useTask()
const contactVisible = ref(false)
const pendingReplyCount = computed(
  () => runtime.snapshot.review.replies.filter((reply) => reply.status === 'pending').length,
)
// 兼容旧收藏和看板入口，接待配置只保留店铺设置向导。
watch(
  [() => route.query.panel, () => runtime.selectedStoreId],
  ([panel, storeId]) => {
    if (panel !== 'transfer' && panel !== 'welcome') return
    if (!runtime.snapshot.stores.some((shop) => shop.id === storeId)) return
    setup.open(storeId)
    setup.step = 3
    void router.replace('/')
  },
  { immediate: true },
)
async function openLegacyTraining() {
  const requestedPanel = route.query.panel
  // A bookmarked route can mount before the first desktop snapshot arrives.
  await runtime.refresh()
  if (route.query.panel !== requestedPanel) return
  const storeId = runtime.selectedStoreId,
    { source: _source, ...rest } = route.query
  void _source
  await router.replace({ query: { ...rest, panel: 'shops' } })
  await task.run(async () => {
    if (!storeId || !runtime.snapshot.stores.some((shop) => shop.id === storeId))
      throw Error('请先选择店铺，再从知识库打开 AI训练场')
    await openKnowledgeManager(storeId, { tab: 'training' })
  })
}
// 训练场已迁入知识库：旧收藏地址先离开废弃面板，再打开当前店铺的知识库训练 tab。
watch(
  () => route.query.panel,
  (panel) => {
    if (panel === 'training' || panel === 'sim') void openLegacyTraining()
    if ((panel === 'knowledge' || panel === 'qc') && route.name !== 'knowledge-manager')
      void router.replace({
        name: 'knowledge-manager',
        query: panel === 'qc' ? { view: 'problems' } : {},
      })
  },
  { immediate: true },
)
const activeKey = computed(() =>
  route.name === 'knowledge-manager'
    ? route.query.view === 'problems'
      ? 'qc'
      : 'knowledge'
    : resolvePanelKey(route.query.panel),
)
const expanded = ref<Partial<Record<PanelKey, boolean>>>({ shops: true, intent: true })
const currentPanel = computed(() => panelRegistry[activeKey.value].component)
const isNavOn = (key: PanelKey) =>
  key === activeKey.value || (key === 'shops' && ['goods', 'desk'].includes(activeKey.value))
const isChildActive = (item: NavItem) =>
  item.children?.some((child) => child.key === activeKey.value) ?? false
function toggle(key: PanelKey) {
  expanded.value[key] = !expanded.value[key]
}
function select(key: PanelKey) {
  if (key === 'knowledge' || key === 'qc') {
    void router.push({ name: 'knowledge-manager', query: key === 'qc' ? { view: 'problems' } : {} })
    return
  }
  const { source: _source, ...rest } = route.query
  void _source
  void router.replace({
    name: 'shop-manage',
    query: { ...rest, panel: key, ...(key === 'intent-chat' ? { source: 'chats' } : {}) },
  })
}
async function openMonitor() {
  await task.run(async () => {
    await runtime.run({ action: 'open-reply-monitor' })
  })
}
</script>

<template>
  <div class="shop-manage" data-v-105c9fec="">
    <div class="app" data-v-105c9fec="">
      <div class="shell" data-v-105c9fec="">
        <aside class="sider" aria-label="功能导航" data-v-105c9fec="">
          <nav class="sider__nav" data-v-105c9fec="">
            <template v-for="(group, gi) in navGroups" :key="group.label ?? gi">
              <div
                v-if="group.label"
                class="sider__group"
                :class="{ 'sider__group--first': gi === 0 }"
                data-v-105c9fec=""
              >
                {{ group.label }}
              </div>
              <template v-for="item in group.items" :key="item.key">
                <div
                  v-if="item.children && item.children.length"
                  class="sider-fold"
                  data-v-105c9fec=""
                >
                  <div
                    class="sider-fold__row"
                    :class="{ 'is-on': isNavOn(item.key), 'is-in': isChildActive(item) }"
                    data-v-105c9fec=""
                  >
                    <button
                      type="button"
                      class="sider-fold__main"
                      @click="select(item.key)"
                      data-v-105c9fec=""
                    >
                      <span class="nav-icon" aria-hidden="true"
                        ><component :is="navIcons[item.key]"
                      /></span>
                      {{ item.title }}
                    </button>
                    <span
                      class="sider-fold__caret"
                      :class="{ 'is-open': expanded[item.key] }"
                      role="button"
                      tabindex="0"
                      :aria-expanded="expanded[item.key] ? 'true' : 'false'"
                      @click="toggle(item.key)"
                      data-v-105c9fec=""
                    >
                      ▾
                    </span>
                  </div>
                  <div v-show="expanded[item.key]" class="sider-fold__kids" data-v-105c9fec="">
                    <button
                      v-for="child in item.children"
                      :key="child.key"
                      type="button"
                      class="sider-fold__child"
                      :class="{ 'is-on': activeKey === child.key }"
                      @click="select(child.key)"
                      data-v-105c9fec=""
                    >
                      {{ child.title }}
                    </button>
                  </div>
                </div>
                <button
                  v-else
                  :key="item.key"
                  type="button"
                  :class="{ 'is-on': isNavOn(item.key) }"
                  @click="select(item.key)"
                  data-v-105c9fec=""
                >
                  <span class="nav-icon" aria-hidden="true"
                    ><component :is="navIcons[item.key]"
                  /></span>
                  {{ item.title }}
                </button>
              </template>
            </template>
          </nav>
          <SidebarFooter
            :pending-count="pendingReplyCount"
            :monitor-busy="task.pending.value"
            :monitor-error="task.error.value"
            @reply-monitor="openMonitor"
            @contact="contactVisible = true"
          />
        </aside>

        <main
          :class="{
            'analysis-main':
              activeKey === 'home' || activeKey === 'qc' || activeKey === 'knowledge',
          }"
          class="main config-aligned-main"
          data-v-105c9fec=""
        >
          <div v-if="activeKey === 'goods' || activeKey === 'desk'" class="return-actions">
            <button
              class="btn-site goods-back"
              style="margin-left: auto"
              data-no-drag
              type="button"
              @click="select('shops')"
            >
              ← 返回店铺列表
            </button>
          </div>
          <div class="shop-main-panel-host is-active" data-v-105c9fec="">
            <router-view v-if="route.name === 'knowledge-manager'" class="shop-main-panel" />
            <component
              v-else
              :is="currentPanel"
              :key="activeKey"
              :view-key="activeKey"
              :source-key="route.query.source"
              @return-products="select('goods')"
              class="shop-main-panel"
            />
          </div>
        </main>
      </div>
    </div>
    <ContactQrDialog v-model="contactVisible" />
  </div>
</template>

<style scoped>
/* 配置中心复用工作台标题栏，只占用其下方的可用内容高度。 */
.shop-manage[data-v-105c9fec] {
  height: 100%;
  min-height: 0;
}
.shop-manage .app {
  grid-template-rows: minmax(0, 1fr);
}
.shop-manage .sider {
  /* 菜单与底栏分别滚动，窄窗口也能访问帮助和更新。 */
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
}
.sider__nav {
  min-height: 0;
  overflow-y: auto;
}
.shop-manage .analysis-main {
  display: flex;
  flex-direction: column;
  background: #f5f5f2;
}
.analysis-main .shop-main-panel-host {
  padding: 0;
  min-height: 0;
  flex: 1;
  overflow: auto;
}

.shop-manage .sider .sider__nav button,
.shop-manage .sider .sider-fold__row {
  border-radius: 8px;
  color: #424953;
  font-weight: 500;
  box-shadow: none;
}
.shop-manage .sider .sider__nav > button,
.shop-manage .sider .sider-fold__main {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 38px;
}
.nav-icon {
  display: inline-grid;
  place-items: center;
  width: 23px;
  height: 23px;
  flex: none;
  border-radius: 7px;
  background: #f4f3f0;
  color: #606772;
}
.nav-icon :deep(svg) {
  width: 15px;
  height: 15px;
  fill: currentColor;
}
.shop-manage .sider .sider__nav button.is-on,
.shop-manage .sider .sider-fold__row.is-on {
  background: #f0f4fc;
  color: #34568b;
  box-shadow: none;
  font-weight: 600;
}
.shop-manage .sider .sider-fold__row.is-on :is(.sider-fold__main, .sider-fold__caret) {
  color: #34568b;
  background: transparent;
}
.shop-manage .sider .is-on .nav-icon {
  background: #e5ecfa;
  color: #476ba0;
}
.shop-manage .sider .sider-fold__kids {
  border-color: #e5e7eb;
}

.shop-manage[data-v-105c9fec] {
  --config-canvas: #f5f4f1;
  background: var(--config-canvas);
}
.shop-manage .app,
.shop-manage .shell,
.shop-manage .main,
.shop-manage .main > .shop-main-panel-host,
.shop-manage .main :deep(.shops-restored) {
  background: var(--config-canvas);
}
.shop-manage .main {
  border: 0;
  border-radius: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.shop-manage .sider {
  background: white;
  border-color: #e8e5df;
  box-shadow: none;
  backdrop-filter: none;
}
.shop-manage .main > .shop-main-panel-host {
  padding: 0;
}
/* Match the sidebar bounds and replace the legacy host and per-page insets. */
.shop-manage .main.config-aligned-main > .shop-main-panel-host.is-active {
  padding: 0;
}
.shop-manage .main.config-aligned-main > .shop-main-panel-host > :deep(.shop-main-panel) {
  box-sizing: border-box;
  padding: 10px clamp(12px, 1.6vw, 24px) 12px;
  background: var(--config-canvas);
}
.shop-manage .main > .return-actions {
  padding: 8px 16px 0;
  text-align: right;
}

/* Typography shared by configuration pages, scoped away from the workbench and dialogs. */
.shop-manage .main > .shop-main-panel-host {
  --config-title: 24px;
  --config-section: 16px;
  --config-body: 14px;
  --config-caption: 12px;
  font-size: var(--config-body);
  line-height: 1.55;
}
.shop-manage .main .shop-main-panel-host :deep(h1) {
  font-size: var(--config-title);
  line-height: 1.35;
  font-weight: 650;
  letter-spacing: 0;
  color: #202832;
  margin-block: 0;
}
.shop-manage .main .shop-main-panel-host :deep(:is(h2, h3, .panel__title)) {
  font-size: var(--config-section);
  line-height: 1.45;
  font-weight: 600;
  color: #2c343e;
}
.shop-manage
  .main
  .shop-main-panel-host
  :deep(
    :is(.el-button, .el-input__inner, .el-select__selected-item, .el-table, .runtime-form label)
  ) {
  font-size: var(--config-body);
}
.shop-manage
  .main
  .shop-main-panel-host
  :deep(:is(.page-head p, .runtime-page__head p, .library header > span, small)) {
  font-size: var(--config-caption);
  line-height: 1.6;
  font-weight: 400;
  color: #626d7a;
}
</style>
