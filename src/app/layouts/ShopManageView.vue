<!--
  配置中心（源码级还原）
  原始实现：Vue3 + Element Plus，左侧功能导航 + 右侧动态面板。
  页面按注册面板导航，业务动作由领域模块服务处理。
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useShopSetupStore } from '@/modules/shops'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useRoute, useRouter } from 'vue-router'
import BrandMark from '@/shared/ui/BrandMark.vue'
import ContactQrDialog from '@/shared/ui/ContactQrDialog.vue'
import SidebarFooter from '@/app/components/SidebarFooter.vue'
import TopComputeCapsule from '@/app/components/TopComputeCapsule.vue'
import { useSidebarBalance } from '@/app/sidebar-footer'
import { LoginDialog } from '@/modules/settings'
import { QuickReplyDialog } from '@/modules/workbench'
import { useTask } from '@/shared/ui/use-task'
import IconHomeFilled from '@/shared/icons/IconHomeFilled.vue'
import IconShop from '@/shared/icons/IconShop.vue'
import IconMonitor from '@/shared/icons/IconMonitor.vue'
import IconMinus from '@/shared/icons/IconMinus.vue'
import IconFullScreen from '@/shared/icons/IconFullScreen.vue'
import IconClose from '@/shared/icons/IconClose.vue'
import { getDesktop } from '@/shared/platform/desktop'
import { notifyUnavailable } from '@/shared/ui/feedback'
import {
  navGroups,
  panelRegistry,
  resolvePanelKey,
  type PanelKey,
  type NavItem,
} from '../navigation'
const router = useRouter(),
  route = useRoute(),
  desktop = getDesktop()
const setup = useShopSetupStore()
const runtime = useRuntimeStore()
const task = useTask()
const sidebarBalance = useSidebarBalance()
const pendingReplyCount = computed(
  () => runtime.snapshot.review.replies.filter((reply) => reply.status === 'pending').length,
)
// 本机配置中心仍是独立路由，弹窗由当前布局持有，不能依赖尚未合入的父工作台。
const loginVisible = ref(false),
  contactVisible = ref(false),
  quickReplyVisible = ref(false)
async function openMonitor() {
  await task.run(async () => {
    await runtime.run({ action: 'open-reply-monitor' })
  })
}
async function openRecharge() {
  await router.push('/shop/recharge')
}

const navigation = [
  { label: '店铺首页', path: '/', icon: IconHomeFilled },
  { label: '配置中心', path: '/shop/manage', icon: IconShop },
  { label: 'AI辅助中心', path: '/float/assist', icon: IconMonitor },
]

async function navigate(path: string) {
  if (setup.visible) {
    if (path === '/') setup.dismiss()
    else setup.pauseForConfiguration()
  }
  if (path === '/shop/manage') {
    return
  }
  if (path !== '/float/assist' || !desktop.isElectron) {
    await router.push(path)
    return
  }
  if (!desktop.openAssist) {
    notifyUnavailable('辅助中心窗口尚未接入，请更新桌面程序')
    return
  }
  try {
    await desktop.openAssist()
  } catch {
    notifyUnavailable('辅助中心窗口打开失败')
  }
}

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
const __stub = notifyUnavailable
const activeKey = computed(() => resolvePanelKey(route.query.panel))
const expanded = ref<Partial<Record<PanelKey, boolean>>>({ shops: true, intent: true })
const crumb = computed(() => panelRegistry[activeKey.value].title)
const currentPanel = computed(() => panelRegistry[activeKey.value].component)
const isNavOn = (key: PanelKey) =>
  key === activeKey.value || (key === 'shops' && ['goods', 'desk'].includes(activeKey.value))
const isChildActive = (item: NavItem) =>
  item.children?.some((child) => child.key === activeKey.value) ?? false
function toggle(key: PanelKey) {
  expanded.value[key] = !expanded.value[key]
}
function select(key: PanelKey) {
  const { source: _source, ...rest } = route.query
  void _source
  void router.replace({
    query: { ...rest, panel: key, ...(key === 'intent-chat' ? { source: 'chats' } : {}) },
  })
}
</script>

<template>
  <div class="shop-manage" data-v-105c9fec="">
    <div class="app" data-v-105c9fec="">
      <header
        class="topbar"
        data-window-drag
        data-v-105c9fec=""
        @dblclick="windowAction('toggleMaximize')"
      >
        <div class="topbar-left" data-v-105c9fec="">
          <div class="brand-block" data-v-105c9fec="">
            <BrandMark size="md" data-v-105c9fec="" />
          </div>
          <div class="top-nav-capsule">
            <nav class="top-navigation" data-v-105c9fec="" aria-label="主导航">
              <button
                v-for="item in navigation"
                :key="item.path"
                :class="{ active: item.path === '/shop/manage' }"
                type="button"
                data-v-105c9fec=""
                @click="navigate(item.path)"
              >
                <el-icon class="nav-icon"><component :is="item.icon" /></el-icon
                ><span>{{ item.label }}</span>
              </button>
            </nav>
            <span class="top-nav-divider" aria-hidden="true"></span>
            <TopComputeCapsule @recharge="openRecharge" @login="loginVisible = true" />
          </div>
        </div>
        <div class="topbar-center" data-v-105c9fec="">
          <div class="topbar-title" role="heading" aria-level="1" data-v-105c9fec="">
            <strong data-v-105c9fec="">客服系统配置中心</strong>
            <em data-v-105c9fec="">{{ crumb }}</em>
          </div>
        </div>
        <div class="top-actions" data-v-105c9fec="">
          <button
            class="btn-site"
            type="button"
            v-if="activeKey !== 'goods' && activeKey !== 'desk'"
            @click="router.push('/shop/manage?panel=intent-doc&source=products')"
          >
            商品自动学习
          </button>
          <div class="top-actions__billing" data-v-105c9fec="">
            <button
              class="btn-site"
              type="button"
              @click="__stub('灵兔AI电商客服 官网')"
              data-v-105c9fec=""
            >
              灵兔AI电商客服 官网
            </button>
          </div>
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

      <div class="shell" data-v-105c9fec="">
        <aside class="sider" aria-label="功能导航" data-v-105c9fec="">
          <div class="sider__heading" data-v-105c9fec="">功能列表</div>
          <nav class="sider__nav" data-v-105c9fec="">
            <template v-for="(group, gi) in navGroups" :key="group.label">
              <div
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
                  {{ item.title }}
                </button>
              </template>
            </template>
          </nav>
          <SidebarFooter
            :account="sidebarBalance"
            :pending-count="pendingReplyCount"
            :monitor-busy="task.pending.value"
            :monitor-error="task.error.value"
            @quick-reply="quickReplyVisible = true"
            @reply-monitor="openMonitor"
            @contact="contactVisible = true"
            @login="loginVisible = true"
            @recharge="openRecharge"
          />
        </aside>

        <main class="main" data-v-105c9fec="">
          <div
            class="crumb-bar"
            data-v-105c9fec=""
            style="display: flex; align-items: center; justify-content: space-between"
          >
            <div
              v-if="activeKey !== 'goods' && activeKey !== 'desk'"
              class="crumb"
              data-v-105c9fec=""
            >
              {{ crumb }}
            </div>
            <button
              v-if="activeKey === 'goods' || activeKey === 'desk'"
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
            <component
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
    <LoginDialog v-model="loginVisible" />
    <ContactQrDialog v-model="contactVisible" />
    <QuickReplyDialog v-model="quickReplyVisible" />
  </div>
</template>

<style scoped>
/* 保留独立配置页及旧 data-v 样式，菜单与 footer 各自滚动。 */
.shop-manage .sider {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  min-height: 0;
  overflow: hidden;
}
.sider__nav {
  min-height: 0;
  overflow-y: auto;
}
.topbar-left {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
}
.topbar-left .top-navigation {
  margin-left: 0;
  flex-shrink: 0;
}
.window-controls {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  margin-left: 8px;
  padding-left: 6px;
  border-left: 1px solid #e8e8eb;
  -webkit-app-region: no-drag;
}
.window-controls button {
  display: grid;
  width: 32px;
  height: 32px;
  place-items: center;
  border: 0;
  color: #64748b;
  background: transparent;
  cursor: pointer;
  font-size: 16px;
  border-radius: 4px;
}
.window-controls button:hover {
  background: #0f172a0f;
}
.window-controls button.close:hover {
  color: #fff;
  background: #e81123d9;
}
</style>
