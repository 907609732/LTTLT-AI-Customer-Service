<script setup lang="ts">
import { isMerchantWebPlatform } from '@/shared/contracts/merchant-web'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { isNavigationFailure, useRoute, useRouter } from 'vue-router'
import { Check, ZoomIn } from '@element-plus/icons-vue'
import BrandMark from '@/shared/ui/BrandMark.vue'
import ContactQrDialog from '@/shared/ui/ContactQrDialog.vue'
import TopComputeCapsule from '@/app/components/TopComputeCapsule.vue'
import SidebarFooter from '@/app/components/SidebarFooter.vue'
import IconHomeFilled from '@/UI/icons/IconHomeFilled.vue'
import IconArrowDown from '@/UI/icons/IconArrowDown.vue'
import IconShop from '@/UI/icons/IconShop.vue'
import IconMonitor from '@/UI/icons/IconMonitor.vue'
import IconSearch from '@/UI/icons/IconSearch.vue'
import IconPlus from '@/UI/icons/IconPlus.vue'
import IconMinus from '@/UI/icons/IconMinus.vue'
import IconFullScreen from '@/UI/icons/IconFullScreen.vue'
import IconClose from '@/UI/icons/IconClose.vue'
import { openKnowledgeManager } from '@/modules/knowledge'
import { LoginDialog } from '@/modules/settings'
import { AddShopDialog, StoreSidebarCard, useShopSetupStore } from '@/modules/shops'
import { getDesktop } from '@/shared/platform/desktop'
import { managedIssueMessage, managedIssueNeedsSupport } from '@/shared/managed-issue'
import { notifyUnavailable } from '@/shared/ui/feedback'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useTask } from '@/shared/ui/use-task'
import type { LocalStore } from '@/shared/contracts/backend'
import { useAssistLocation } from '@/app/use-assist-location'
const router = useRouter(),
  route = useRoute(),
  desktop = getDesktop(),
  runtime = useRuntimeStore(),
  setup = useShopSetupStore(),
  task = useTask()
const pendingReplyCount = computed(
  () => runtime.snapshot.review.replies.filter((reply) => reply.status === 'pending').length,
)
const handoffCount = computed(
  () =>
    runtime.snapshot.conversations.filter(
      (c) => c.handoffAlert === 'pending' || (!c.handoffAlert && c.status === 'handoff'),
    ).length,
)
const zoomOptions = [75, 100, 125, 150, 175, 200]
const zoomPercent = ref(100)
const zoomMenuOpen = ref(false)
watch(
  () => runtime.platformStoreId,
  () => {
    zoomMenuOpen.value = false
    zoomPercent.value = 100
    if (runtime.platformStoreId && desktop.setStoreZoom) {
      void desktop
        .setStoreZoom({
          workspaceId: runtime.snapshot.workspaceId,
          storeId: runtime.platformStoreId,
          percent: 100,
        })
        .catch(() => {})
    }
  },
)
async function changeZoom(percent: unknown) {
  const storeId = runtime.platformStoreId
  if (!storeId || typeof percent !== 'number' || !zoomOptions.includes(percent)) return
  const workspaceId = runtime.snapshot.workspaceId
  await task.run(async () => {
    if (!desktop.setStoreZoom) throw Error('当前环境不支持网页缩放')
    const applied = await desktop.setStoreZoom({ workspaceId, storeId, percent })
    if (storeId === runtime.platformStoreId && workspaceId === runtime.snapshot.workspaceId)
      zoomPercent.value = applied
  })
}
const inConfigurationCenter = computed(
  () =>
    route.matched.some((record) => record.name === 'shop-manage') ||
    route.name === 'knowledge-manager',
)
const showShopSidebar = computed(
  () => !inConfigurationCenter.value && route.name !== 'shop-recharge',
)
const navigation = [
  { label: '店铺首页', path: '/', icon: IconHomeFilled },
  { label: '配置中心', path: '/shop/manage', icon: IconShop },
  { label: 'AI辅助中心', path: '/float/assist', icon: IconMonitor },
]
useAssistLocation(route, router, runtime, (message) => {
  task.error.value = message
})
const sidebarCollapsed = ref(false),
  shopQuery = ref(''),
  shopStatus = ref('offline'),
  addShopVisible = ref(false),
  loginVisible = ref(false),
  contactVisible = ref(false),
  computeDetailsOpen = ref(false),
  rechargeNavigationPending = ref(false)
watch(
  () => route.path,
  () => {
    computeDetailsOpen.value = false
  },
)
// 只跟随当前打开的店铺；其他店铺的心跳不应切换用户正在浏览的分组。
const onlinePlatformStore = computed(() => {
  const id = runtime.platformStoreId || runtime.selectedStoreId
  const shop = runtime.snapshot.stores.find((item) => item.id === id)
  return shop?.runtime.online ? shop.id : ''
})
watch(
  onlinePlatformStore,
  (id) => {
    if (id) shopStatus.value = 'online'
  },
  { immediate: true },
)
const shops = computed(() =>
  runtime.snapshot.stores.filter(
    (shop) =>
      (shopStatus.value === 'online' ? shop.runtime.online : !shop.runtime.online) &&
      [shop.storeName, shop.platformStoreName || '', shop.platform].some((value) =>
        value.includes(shopQuery.value),
      ),
  ),
)
const platformViewVisible = computed(
  () =>
    route.path === '/' &&
    Boolean(runtime.platformStoreId) &&
    runtime.snapshot.stores.some((s) => s.id === runtime.platformStoreId) &&
    !addShopVisible.value &&
    !loginVisible.value &&
    !contactVisible.value &&
    // The native WebContentsView would cover the renderer's quota dialog regardless of its CSS.
    !computeDetailsOpen.value &&
    !zoomMenuOpen.value &&
    !rechargeNavigationPending.value &&
    !setup.visible,
)
watch(
  [
    () => runtime.platformStoreId,
    platformViewVisible,
    () => setup.onboardingPhase,
    () => setup.returnAvailable,
  ],
  ([storeId, visible]) => {
    const presentation =
      setup.onboardingPhase === 'login' && !setup.returnAvailable
        ? runtime.presentStore(storeId, visible, 'onboarding-login')
        : runtime.presentStore(storeId, visible)
    void presentation.catch((error) => {
      task.error.value = error instanceof Error ? error.message : String(error)
    })
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  void runtime.presentStore('', false).catch(() => {})
})
async function windowAction(action: 'minimize' | 'toggleMaximize' | 'close') {
  if (!desktop.isElectron) {
    notifyUnavailable('浏览器预览不支持窗口控制')
    return
  }
  try {
    await desktop[action]()
  } catch {
    notifyUnavailable('窗口操作失败')
  }
}
async function openShop(shop: LocalStore) {
  sidebarCollapsed.value = false
  if (setup.visible && setup.onboardingPhase && setup.storeId === shop.id) return
  if (setup.visible || (setup.storeId && setup.storeId !== shop.id)) setup.dismiss()
  const workspace = runtime.snapshot.workspaceId
  await task.run(async () => {
    // 知识库可能因草稿未保存而阻止离开；取消导航时不能打开原生店铺页覆盖编辑器。
    const navigation = await router.push('/')
    if (isNavigationFailure(navigation) && route.path !== '/') return
    if (route.path !== '/' || workspace !== runtime.snapshot.workspaceId) return
    runtime.selectedStoreId = shop.id
    const firstOpen = !shop.runtime.open
    await runtime.run({ action: 'open-store', storeId: shop.id })
    if (
      workspace !== runtime.snapshot.workspaceId ||
      runtime.selectedStoreId !== shop.id ||
      !runtime.snapshot.stores.some((item) => item.id === shop.id)
    )
      return
    if (isMerchantWebPlatform(shop.platform)) {
      runtime.platformStoreId = ''
      return
    }
    // 仅首次点击源码 GM 创建的模拟验收店时进入正常新店引导；真实店铺不受影响。
    if (firstOpen && shop.developerSimulation && !setup.visible) setup.queueAfterLogin(shop.id)
    if (route.path !== '/') {
      await runtime.presentStore(shop.id, false)
      return
    }
    if (workspace !== runtime.snapshot.workspaceId || runtime.selectedStoreId !== shop.id) return
    runtime.platformStoreId = shop.id
    await runtime.presentStore(shop.id, platformViewVisible.value)
  })
}
async function openOnboarding(shop: LocalStore, basicSettings = false) {
  const workspace = runtime.snapshot.workspaceId
  await openShop(shop)
  if (
    route.path === '/' &&
    runtime.selectedStoreId === shop.id &&
    runtime.snapshot.workspaceId === workspace
  ) {
    if (basicSettings) setup.openBasicSettings(shop.id)
    else setup.resumeOnboarding(shop.id)
  }
}
async function closeShop(shop: LocalStore) {
  if (setup.storeId === shop.id) setup.dismiss()
  const workspace = runtime.snapshot.workspaceId
  await task.run(async () => {
    await runtime.run({ action: 'close-store', storeId: shop.id })
    if (workspace === runtime.snapshot.workspaceId && runtime.platformStoreId === shop.id)
      runtime.platformStoreId = ''
  })
}
async function setAi(shop: LocalStore) {
  const cancelRestore =
    shop.aiRestore?.desiredEnabled && ['waiting', 'restoring'].includes(shop.aiRestore.status)
  const enabled = !shop.aiEnabled && !cancelRestore
  if (enabled && runtime.snapshot.modelIssue) {
    loginVisible.value = true
    return
  }
  await task.run(async () => {
    const r = await runtime.run({
      action: 'set-ai',
      storeId: shop.id,
      values: { enabled },
    })
    task.message.value = r.message
  })
}
const aiEnabledCount = computed(
  () => runtime.snapshot.stores.filter((shop) => shop.aiEnabled).length,
)
const canEnableAi = (shop: LocalStore) =>
  !shop.aiEnabled &&
  shop.runtime.open &&
  shop.runtime.online &&
  shop.runtime.authenticated === true &&
  !shop.runtime.identityError
const canEnableAllAi = computed(() => runtime.snapshot.stores.some(canEnableAi))

async function setAllAi(enabled: boolean) {
  if (enabled && runtime.snapshot.modelIssue) {
    loginVisible.value = true
    return
  }
  await task.run(async () => {
    if (!enabled) {
      const result = await runtime.run({ action: 'batch', values: { operation: 'disable' } })
      task.message.value = result.message
      return
    }
    const workspace = runtime.snapshot.workspaceId
    const targets = runtime.snapshot.stores.filter(canEnableAi)
    let succeeded = 0
    let firstError = ''
    for (const { id } of targets) {
      if (workspace !== runtime.snapshot.workspaceId) return
      const shop = runtime.snapshot.stores.find((item) => item.id === id)
      if (!shop || !canEnableAi(shop)) continue
      try {
        await runtime.run({ action: 'set-ai', storeId: id, values: { enabled: true } })
        succeeded++
      } catch (error) {
        firstError ||= error instanceof Error ? error.message : String(error)
      }
    }
    if (workspace === runtime.snapshot.workspaceId)
      task.message.value =
        succeeded === targets.length
          ? `已开启 ${succeeded} 家店铺的 AI`
          : `已开启 ${succeeded}/${targets.length} 家店铺的 AI${firstError ? `：${firstError}` : ''}`
  })
}
async function openLogs() {
  await task.run(async () => {
    await runtime.run({ action: 'open-reply-monitor' })
  })
}
async function setSendMode(shop: LocalStore, mode: 'review' | 'auto') {
  await task.run(async () => {
    const result = await runtime.run({
      action: 'set-store-send-mode',
      values: { storeId: shop.id, mode },
    })
    task.message.value = result.message
  })
}
async function openBackend(shop: LocalStore) {
  await task.run(async () => {
    const result = await runtime.run({ action: 'open-store-backend', storeId: shop.id })
    task.message.value = result.message
  })
}
async function openRecharge() {
  rechargeNavigationPending.value = true
  try {
    await navigate('/shop/recharge')
  } finally {
    rechargeNavigationPending.value = false
  }
}
async function navigate(path: string) {
  if (path === '/' && setup.onboardingPhase && !setup.returnAvailable) return
  if (setup.visible) {
    if (path === '/') setup.dismiss()
    else setup.pauseForConfiguration()
  }
  if (path !== '/float/assist' || !desktop.isElectron) {
    await router.push(path)
    return
  }
  await task.run(async () => {
    if (!desktop.openAssist) throw new Error('辅助中心窗口尚未接入，请更新桌面程序')
    await desktop.openAssist({ tab: 'handoff' })
  })
}
</script>
<template>
  <div
    class="workbench-shell"
    :class="{
      'sidebar-collapsed': sidebarCollapsed,
      'setup-intro-view':
        setup.visible &&
        setup.onboardingPhase === 'settings' &&
        setup.step === 0 &&
        !setup.viewingOnboardingProducts,
    }"
  >
    <header class="workbench-titlebar" data-window-drag @dblclick="windowAction('toggleMaximize')">
      <div class="top-brand-block"><BrandMark size="md" /></div>
      <nav class="top-navigation">
        <button
          v-for="item in navigation"
          :key="item.path"
          :class="{
            active: item.path === '/shop/manage' ? inConfigurationCenter : route.path === item.path,
          }"
          @click="navigate(item.path)"
        >
          <el-icon class="nav-icon"><component :is="item.icon" /></el-icon
          ><span>{{ item.label }}</span
          ><strong
            v-if="item.path === '/float/assist' && handoffCount"
            class="handoff-count"
            :aria-label="`转人工待回复 ${handoffCount} 条`"
            >{{ handoffCount }}</strong
          >
        </button>
      </nav>
      <TopComputeCapsule
        v-model:open="computeDetailsOpen"
        @recharge="openRecharge"
        @login="loginVisible = true"
      />
      <div class="titlebar-drag-region" aria-hidden="true"></div>
      <div class="top-actions">
        <el-dropdown
          v-if="runtime.platformStoreId"
          trigger="click"
          placement="bottom-end"
          popper-class="platform-zoom-menu"
          :disabled="task.pending.value"
          @command="changeZoom"
          @visible-change="zoomMenuOpen = $event"
        >
          <button
            type="button"
            class="platform-zoom-trigger"
            :class="{ 'is-open': zoomMenuOpen }"
            :aria-label="`平台网页缩放，当前 ${zoomPercent}%`"
            :disabled="task.pending.value"
            title="平台网页缩放"
            data-no-drag
          >
            <ZoomIn class="platform-zoom-icon" aria-hidden="true" />
            <span class="platform-zoom-label">网页缩放</span>
            <span>{{ zoomPercent }}%</span>
            <IconArrowDown class="platform-zoom-chevron" aria-hidden="true" />
          </button>
          <template #dropdown>
            <el-dropdown-menu aria-label="网页缩放选项">
              <el-dropdown-item
                v-for="percent in zoomOptions"
                :key="percent"
                :command="percent"
                :class="{ 'platform-zoom-selected': percent === zoomPercent }"
                :aria-label="percent === zoomPercent ? `当前缩放 ${percent}%` : undefined"
              >
                <span>{{ percent }}%</span>
                <span v-if="percent === 100" class="platform-zoom-default">原始</span>
                <Check
                  v-if="percent === zoomPercent"
                  class="platform-zoom-check"
                  aria-hidden="true"
                />
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <div class="window-controls" data-no-drag>
          <button aria-label="最小化" title="最小化" @click="windowAction('minimize')">
            <el-icon><IconMinus /></el-icon></button
          ><button
            aria-label="最大化或还原"
            title="最大化或还原"
            @click="windowAction('toggleMaximize')"
          >
            <el-icon><IconFullScreen /></el-icon></button
          ><button class="close" aria-label="关闭" title="关闭" @click="windowAction('close')">
            <el-icon><IconClose /></el-icon>
          </button>
        </div>
      </div>
    </header>
    <div class="workbench-body">
      <aside
        v-show="showShopSidebar"
        :class="['store-sidebar my-platform', { 'is-collapsed': sidebarCollapsed }]"
      >
        <el-alert
          v-if="runtime.snapshot.modelIssue"
          title="AI 接待已暂停"
          type="error"
          show-icon
          :closable="false"
          @click="loginVisible = true"
        >
          <p>{{ managedIssueMessage(runtime.snapshot.modelIssue) }}</p>
          <el-button size="small" @click.stop="loginVisible = true">查看原因</el-button>
          <el-button
            v-if="managedIssueNeedsSupport(runtime.snapshot.modelIssue.code)"
            size="small"
            @click.stop="contactVisible = true"
            >联系客服</el-button
          >
        </el-alert>
        <el-alert
          v-if="task.error.value || runtime.error"
          :title="task.error.value || runtime.error"
          type="error"
          :closable="true"
          @close="task.error.value = ''"
        />
        <el-alert
          v-if="task.message.value"
          :title="task.message.value"
          type="success"
          show-icon
          @close="task.message.value = ''"
        />
        <div class="sidebar-panel">
          <div class="store-search">
            <el-input
              v-if="!sidebarCollapsed"
              v-model="shopQuery"
              clearable
              placeholder="搜索账号 / 平台"
              :prefix-icon="IconSearch"
            /><button
              class="store-add-btn"
              aria-label="添加店铺"
              title="添加店铺"
              @click="addShopVisible = true"
            >
              <el-icon><IconPlus /></el-icon>
            </button>
          </div>
        </div>
        <div
          v-show="!sidebarCollapsed"
          class="store-tabs platform-tabs"
          role="tablist"
          aria-label="店铺状态筛选"
        >
          <button
            v-for="status in ['online', 'offline']"
            :key="status"
            role="tab"
            :aria-selected="shopStatus === status"
            :class="{ active: shopStatus === status }"
            @click="shopStatus = status"
          >
            <span class="store-tab-label">{{ status === 'online' ? '在线' : '未登录' }}</span
            ><span class="store-tab-count">{{
              runtime.snapshot.stores.filter((s) =>
                status === 'online' ? s.runtime.online : !s.runtime.online,
              ).length
            }}</span>
          </button>
        </div>
        <div
          v-show="!sidebarCollapsed"
          class="sidebar-ai-controls"
          role="group"
          aria-label="店铺 AI 批量操作"
        >
          <span role="status">{{ aiEnabledCount }} 家店铺 AI 已开启</span>
          <button
            type="button"
            :disabled="task.pending.value || !canEnableAllAi"
            title="开启已登录在线店铺的 AI"
            @click="setAllAi(true)"
          >
            全部开启 AI
          </button>
          <button
            type="button"
            class="stop-ai"
            :disabled="task.pending.value || !runtime.snapshot.stores.length"
            @click="setAllAi(false)"
          >
            全部关闭 AI
          </button>
        </div>
        <div v-show="!sidebarCollapsed" class="store-list">
          <div v-if="!shops.length" class="store-list-empty">
            <p>{{ shopStatus === 'online' ? '暂无在线店铺' : '暂无未登录店铺' }}</p>
            <button @click="addShopVisible = true">添加店铺</button>
          </div>
          <StoreSidebarCard
            v-for="shop in shops"
            :key="shop.id"
            :shop="shop"
            :onboarding-pending="
              setup.hasPendingOnboarding(shop.id) &&
              !(setup.storeId === shop.id && setup.onboardingPhase && !setup.returnAvailable)
            "
            :pause-reason="managedIssueMessage(runtime.snapshot.modelIssue)"
            :selected="runtime.platformStoreId === shop.id"
            :busy="task.pending.value"
            @open="openShop(shop)"
            @toggle-ai="setAi(shop)"
            @show-pause-reason="loginVisible = true"
            @send-mode="setSendMode(shop, $event)"
            @onboarding="openOnboarding(shop)"
            @setup="runtime.onboardingSupported ? openOnboarding(shop, true) : setup.open(shop.id)"
            @import-knowledge="task.run(() => openKnowledgeManager(shop.id))"
            @settings="notifyUnavailable('店铺设置入口已预留，功能暂未接入')"
            @backend="openBackend(shop)"
            @close="closeShop(shop)"
          />
        </div>
        <button
          class="sidebar-collapse"
          :disabled="Boolean(runtime.platformStoreId) || setup.visible"
          :aria-expanded="!sidebarCollapsed"
          title="折叠或展开店铺栏"
          @click="sidebarCollapsed = !sidebarCollapsed"
        >
          {{ sidebarCollapsed ? '›' : '‹' }}
        </button>
        <SidebarFooter
          :pending-count="pendingReplyCount"
          :monitor-busy="task.pending.value"
          @reply-monitor="openLogs"
          @contact="contactVisible = true"
        />
      </aside>
      <main class="workbench-main" :inert="setup.visible">
        <router-view />
      </main>
    </div>
    <LoginDialog v-model="loginVisible" />
    <AddShopDialog v-model="addShopVisible" />
    <ContactQrDialog v-model="contactVisible" />
  </div>
</template>
<style scoped>
.platform-zoom-trigger {
  -webkit-app-region: no-drag;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid #dbe4f0;
  border-radius: 8px;
  background: #f5f8fd;
  color: #344963;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.platform-zoom-label {
  white-space: nowrap;
  font-weight: 500;
}
.platform-zoom-trigger:enabled:hover,
.platform-zoom-trigger.is-open {
  border-color: #c8d9fa;
  background: #eaf2ff;
  color: #2456d8;
}
.platform-zoom-trigger:focus-visible {
  outline: 2px solid #3e6cdb;
  outline-offset: 2px;
}
.platform-zoom-trigger:disabled {
  opacity: 0.55;
  cursor: default;
}
.platform-zoom-icon,
.platform-zoom-chevron,
.platform-zoom-check {
  width: 14px;
  height: 14px;
  flex: 0 0 auto;
}
.platform-zoom-chevron {
  width: 11px;
  height: 11px;
  color: #647791;
}
:global(.platform-zoom-menu.el-popper) {
  z-index: 5400 !important;
  border-color: #dce6f4;
  border-radius: 9px;
}
:global(.platform-zoom-menu .el-dropdown-menu) {
  min-width: 112px;
  padding: 5px;
}
:global(.platform-zoom-menu .el-dropdown-menu__item) {
  gap: 7px;
  height: 32px;
  padding: 0 9px;
  border-radius: 5px;
  font-variant-numeric: tabular-nums;
}
:global(.platform-zoom-menu .platform-zoom-selected) {
  background: #edf3ff;
  color: #2456d8;
  font-weight: 600;
}
.platform-zoom-default {
  color: #63748a;
  font-size: 11px;
}
.platform-zoom-check {
  margin-left: auto;
}

.sidebar-ai-controls {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  font-size: 12px;
  color: #53647b;
}
.sidebar-ai-controls span {
  flex: 1 0 auto;
}
.sidebar-ai-controls button {
  padding: 4px 6px;
  border: 1px solid #cbd9ff;
  border-radius: 7px;
  background: #edf2ff;
  color: #2453e8;
  font-size: 11px;
  cursor: pointer;
}
.sidebar-ai-controls .stop-ai {
  border-color: #e9c5c9;
  background: #fff6f7;
  color: #a72c3c;
}
.sidebar-ai-controls button:disabled {
  opacity: 0.55;
  cursor: default;
}

.setup-intro-view .sidebar-ai-controls {
  gap: 10px;
  padding-block: 10px;
}
.setup-intro-view .sidebar-ai-controls span {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.setup-intro-view .sidebar-ai-controls button {
  flex: 1;
  min-height: 30px;
}
.setup-intro-view .sidebar-ai-controls .stop-ai {
  border-color: #d6dfe9;
  background: #fff;
  color: #33445d;
}

/* 低窗口优先保证店铺列表可滚动，footer 在自身高度内滚动而不是压住列表。 */
.store-list {
  min-height: 64px;
}
.workbench-main {
  flex: 1;
  min-width: 0;
  overflow: auto;
}
.sidebar-collapse {
  position: absolute;
  right: -8px;
  top: 48%;
  border: 0;
  border-radius: 6px;
  background: #edf5ff;
  color: #6698d9;
  z-index: 2;
}
.store-sidebar {
  position: relative;
}
</style>

<style scoped>
.handoff-count {
  border-radius: 10px;
  padding: 1px 6px;
  color: white;
  background: #bd372b;
  font-size: 12px;
  line-height: 16px;
}
</style>
