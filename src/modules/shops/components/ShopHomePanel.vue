<script setup lang="ts">
import { computed, ref } from 'vue'
import ReceptionAnalytics from './ReceptionAnalytics.vue'
import PlatformOrderPanel from './PlatformOrderPanel.vue'
import { useRouter } from 'vue-router'
import { dashboardPeriods } from '../dashboard'
import { useDashboard } from '../use-dashboard'
import { getDesktop } from '@/shared/platform/desktop'
import type { AssistOpenTarget } from '@/shared/contracts/assist'
import '../dashboard.css'

const router = useRouter()
const billingRefresh = ref(0)
const analysisStore = ref('')
const showingOrders = ref(false)
const desktop = getDesktop()
const assistError = ref('')
const {
  runtime,
  now,
  period,
  ready,
  summary,
  busy,
  errors,
  intentError,
  intentReadAt,
  snapshotReadAt,
  refresh,
  exportSummary,
} = useDashboard()
const display = (value: number) => (ready.value ? String(value) : '—')
const coverage = computed(() =>
  ready.value && summary.value.covered !== null
    ? `${summary.value.covered}/${summary.value.total}`
    : '—',
)
const coverageNote = computed(() => {
  if (!ready.value) return '未连接本机数据'
  if (intentError.value) return intentReadAt.value ? '上次读取 · 刷新失败' : '读取失败 · 请重试'
  if (summary.value.covered === null) return '正在读取意图包'
  return `${summary.value.uncovered} 店未获整店覆盖${summary.value.productOnly ? `，其中 ${summary.value.productOnly} 店仅绑定部分商品` : ''}`
})
const status = computed(() => {
  if (!runtime.available) return '界面预览'
  if (!ready.value && !errors.value) return '正在连接本机工作区'
  if (errors.value) return '部分数据读取失败'
  if (!ready.value || busy.value) return '正在读取'
  const s = summary.value
  return s.pending + s.handoff + s.workOrders + s.offline + (s.uncovered ?? 0) + s.welcomeMissing >
    0
    ? '有待办'
    : '数据已更新'
})
const updated = computed(() =>
  snapshotReadAt.value
    ? new Date(snapshotReadAt.value).toLocaleTimeString('zh-CN', { hour12: false })
    : '尚未更新',
)
const risks = computed(() => [
  {
    key: 'offline',
    label: '店铺未连接接待',
    value: display(summary.value.offline),
    action: '去登录',
    panel: 'shops',
  },
  {
    key: 'intent',
    label: '未获整店意图覆盖',
    value: ready.value && summary.value.uncovered !== null ? String(summary.value.uncovered) : '—',
    action: '去绑定',
    panel: 'intent',
  },
  {
    key: 'welcome',
    label: '进店欢迎未开启',
    value: display(summary.value.welcomeMissing),
    action: '去配置',
    panel: 'welcome',
  },
])
async function openAssist(target: AssistOpenTarget = { tab: 'consult' }) {
  assistError.value = ''
  try {
    if (!desktop.isElectron) {
      await router.push({
        path: '/float/assist',
        query: {
          assistTab: target.tab,
          ...(target.ticketMode ? { assistTicketMode: target.ticketMode } : {}),
        },
      })
      return
    }
    if (!desktop.openAssist) throw new Error('辅助中心窗口尚未接入，请更新桌面程序')
    await desktop.openAssist(target)
  } catch (error) {
    assistError.value = error instanceof Error ? error.message : '辅助中心打开失败'
  }
}
function navigate(panel?: string, assist?: AssistOpenTarget) {
  if (assist) void openAssist(assist)
  else if (panel) void router.push({ path: '/shop/manage', query: { panel } })
}
function processStore(storeId: string) {
  runtime.selectedStoreId = storeId
  navigate(undefined, { tab: 'consult' })
}
function navigateMetric(key: string, panel?: string, assist?: AssistOpenTarget) {
  const storeId = summary.value.targets[key as keyof typeof summary.value.targets]
  if (storeId) runtime.selectedStoreId = storeId
  navigate(panel, assist)
}
</script>

<template>
  <PlatformOrderPanel v-if="showingOrders" @back="showingOrders = false" />
  <section v-else class="shop-dashboard" aria-label="数据看板">
    <header class="shop-dashboard__hero">
      <div class="shop-dashboard__heading">
        <div class="shop-dashboard__title">
          <h1>接待分析</h1>
          <span
            class="shop-dashboard__status"
            :class="{ 'is-warning': errors || status === '有待办', 'is-neutral': !ready }"
            >{{ status }}</span
          >
        </div>
      </div>
      <div class="shop-dashboard__tools">
        <div class="shop-dashboard__periods" aria-label="统计周期">
          <button
            v-for="option in dashboardPeriods"
            :key="option.key"
            type="button"
            :data-period="option.key"
            :aria-pressed="period === option.key"
            :class="{ 'is-active': period === option.key }"
            @click="period = option.key"
          >
            {{ option.label }}
          </button>
        </div>
        <select v-model="analysisStore" aria-label="分析店铺">
          <option value="">全部店铺</option>
          <option
            v-for="s in runtime.snapshot.stores.filter((s) => s.platform !== 'sim-local')"
            :key="s.id"
            :value="s.id"
          >
            {{ s.storeName }}
          </option>
        </select>
        <span class="shop-dashboard__updated"
          >{{ updated }} <template v-if="snapshotReadAt">更新</template></span
        >
        <button
          type="button"
          data-action="refresh"
          :disabled="busy || !runtime.available"
          @click="billingRefresh++; refresh()"
        >
          {{ busy ? '读取中…' : '刷新' }}
        </button>
      </div>
    </header>
    <div v-if="runtime.available && !ready && !errors" class="shop-dashboard__notice" role="status">
      正在连接本机工作区，尚无可用数据。
    </div>
    <div v-if="errors" class="shop-dashboard__notice is-error" role="alert">
      部分数据读取失败：{{ errors }}。已读取的值可能为上次数据，请刷新重试。
    </div>
    <div v-if="assistError" class="shop-dashboard__notice is-error" role="alert">
      辅助中心打开失败：{{ assistError }}
    </div>
    <ReceptionAnalytics
      v-model="analysisStore"
      :snapshot="runtime.snapshot"
      :period="period"
      :now="now"
      :ready="ready"
      :summary="summary"
      :refresh-key="billingRefresh"
    />
    <div class="shop-dashboard__tools secondary-tools">
      <button type="button" @click="showingOrders = true">平台订单</button>
      <button type="button" data-action="export" :disabled="!ready || busy" @click="exportSummary">
        导出全店汇总
      </button>
      <button
        type="button"
        class="shop-dashboard__assist"
        @click="navigate(undefined, { tab: 'consult' })"
      >
        辅助中心
      </button>
    </div>
    <div class="shop-dashboard__body">
      <section class="shop-dashboard__overview" aria-label="接待概况">
        <article class="shop-dashboard__overview-card" data-metric="ai">
          <h3>AI 已开启</h3>
          <strong>{{ ready ? `${summary.aiOnline}/${summary.online}` : '—' }}</strong>
          <p>
            在线店铺 · 回复仍需逐条确认<template v-if="ready && summary.aiOffline"
              >；{{ summary.aiOffline }} 店离线开启</template
            >
          </p>
        </article>
        <article class="shop-dashboard__overview-card" data-metric="coverage">
          <h3>意图包覆盖</h3>
          <strong>{{ coverage }}</strong>
          <p>{{ coverageNote }}</p>
        </article>
        <article class="shop-dashboard__overview-card is-quota" data-metric="quota">
          <h3>套餐余量</h3>
          <strong :class="{ 'is-text': summary.quota.value === '不适用' }">{{
            ready ? summary.quota.value : '—'
          }}</strong>
          <p>{{ ready ? summary.quota.note : '未连接账号数据' }}</p>
        </article>
      </section>
      <div class="shop-dashboard__columns">
        <section class="shop-dashboard__panel" aria-label="待回积压店铺">
          <header>
            <h2>待回积压店铺</h2>
            <span>实时 · 仅显示有待办的店</span>
          </header>
          <div v-if="!ready" class="shop-dashboard__empty">未连接本机数据</div>
          <div v-else-if="!summary.backlog.length" class="shop-dashboard__empty">
            当前已采集会话中暂无积压待回。
          </div>
          <ul v-else class="shop-dashboard__backlog">
            <li v-for="store in summary.backlog" :key="store.storeId">
              <div>
                <b :title="store.name">{{ store.name }}<em v-if="store.simulated">本机模拟</em></b
                ><small
                  >待回 {{ store.pending }} · 超时 {{ store.overdue }} · 待人工
                  {{ store.handoff }}</small
                >
              </div>
              <button
                type="button"
                :data-backlog="store.storeId"
                @click="processStore(store.storeId)"
              >
                去处理
              </button>
            </li>
          </ul>
        </section>
        <section class="shop-dashboard__panel" aria-label="风险待办">
          <header>
            <h2>风险待办</h2>
            <span>点击跳转处理</span>
          </header>
          <ul class="shop-dashboard__risks">
            <li v-for="risk in risks" :key="risk.key">
              <span>{{ risk.label }}</span
              ><strong>{{ risk.value }}</strong
              ><button
                type="button"
                :data-risk="risk.key"
                :disabled="!ready"
                @click="navigateMetric(risk.key, risk.panel)"
              >
                {{ risk.action }}
              </button>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </section>
</template>
