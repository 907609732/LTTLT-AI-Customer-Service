import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { PRODUCT_NAME } from '@/shared/brand'

/**
 * 路由表按原始应用还原使用 hash 模式，便于 Electron file:// 直接加载。
 * 页面路由本身不做登录守卫；真实能力由主进程的受信窗口、工作区租约、
 * 业务命令白名单和平台适配器校验，未接通能力必须明确提示。
 */
export const routes: RouteRecordRaw[] = [
  { path: '/store-sync', redirect: '/shop/manage?panel=shops' },
  {
    path: '/reply-monitor',
    name: 'reply-monitor',
    component: () => import('@/modules/auxiliary').then((m) => m.ReplyMonitorView),
    meta: { title: '回复监控', float: true },
  },
  {
    path: '/logs',
    name: 'runtime-logs',
    component: () => import('@/modules/auxiliary').then((m) => m.RuntimeLogsView),
    meta: { title: '实时日志', float: true },
  },
  {
    path: '/login',
    name: 'login',
    component: /* lazy module entry */ () => import('@/modules/account').then((m) => m.LoginView),
    meta: { public: true, title: '登录' },
  },
  { path: '/float/messages', redirect: { name: 'float-assist' } },
  {
    path: '/float/assist',
    name: 'float-assist',
    component: /* lazy module entry */ () =>
      import('@/modules/auxiliary').then((m) => m.AiAssistCenterView),
    props: { visible: true, standalone: true },
    meta: { title: 'AI辅助中心', float: true },
  },
  {
    path: '/float/mascot',
    name: 'float-mascot',
    component: /* lazy module entry */ () =>
      import('@/modules/auxiliary').then((m) => m.MascotFloatView),
    meta: { title: '灵兔AI电商客服 助手', float: true },
  },
  {
    path: '/sim',
    name: 'sim-console',
    component: /* lazy module entry */ () =>
      import('@/modules/simulation').then((m) => m.SimConsoleView),
    meta: { title: '模拟客服台' },
  },
  {
    path: '/shop/login',
    name: 'shop-login',
    component: /* lazy module entry */ () => import('@/modules/account').then((m) => m.LoginView),
    meta: { public: true, title: '登录', shop: true },
  },
  {
    path: '/shop/forgot-password',
    name: 'shop-forgot-password',
    component: /* lazy module entry */ () =>
      import('@/modules/account').then((m) => m.ShopForgotPasswordView),
    meta: { public: true, title: '忘记密码', shop: true },
  },
  {
    // 旧营销首页已废弃；保留 URL 兼容，数据看板由配置中心 home 面板提供。
    path: '/shop/home',
    redirect: '/shop/manage?panel=home',
  },
  {
    path: '/shop/aftersale-warning',
    name: 'shop-aftersale-warning',
    component: /* lazy module entry */ () =>
      import('@/modules/quality').then((m) => m.ShopAftersaleWarningView),
    meta: { public: true, title: '售后预警', shop: true },
  },
  {
    path: '/hub',
    name: 'backend-hub',
    component: /* lazy module entry */ () =>
      import('@/modules/auxiliary').then((m) => m.BackendHubView),
    meta: { public: true, title: '商家后台聚合', hub: true },
  },
  {
    path: '/snap-overlay',
    name: 'snap-overlay',
    component: /* lazy module entry */ () =>
      import('@/modules/auxiliary').then((m) => m.SnapOverlayView),
    meta: { public: true, title: '弹层', overlay: true },
  },
  {
    path: '/',
    component: () => import('@/app/layouts/MainLayout.vue'),
    children: [
      {
        path: 'shop/recharge',
        name: 'shop-recharge',
        component: /* lazy module entry */ () =>
          import('@/modules/billing').then((m) => m.ShopRechargeView),
        meta: { public: true, title: '充值选购', shop: true },
      },
      {
        path: 'shop/manage',
        name: 'shop-manage',
        component: () => import('@/app/layouts/ShopManageView.vue'),
        meta: { public: true, title: '配置中心', shop: true },
        children: [
          {
            path: '/knowledge',
            name: 'knowledge-manager',
            component: () => import('@/modules/knowledge').then((m) => m.KnowledgeManagerView),
            props: (route) => ({ embedded: true, problemEntry: route.query.view === 'problems' }),
            meta: { public: false, title: '知识库' },
          },
        ],
      },

      {
        path: '',
        name: 'dashboard',
        component: /* lazy module entry */ () =>
          import('@/modules/workbench').then((m) => m.DashboardView),
        meta: { title: '工作台' },
      },
      {
        path: 'settings',
        name: 'settings',
        redirect: '/shop/manage',
        meta: { title: '设置' },
      },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

router.afterEach((to) => {
  const title = to.meta?.title
  if (title) document.title = `${title} · ${PRODUCT_NAME}`
})

export default router
