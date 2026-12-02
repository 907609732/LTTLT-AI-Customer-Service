<script setup lang="ts">
import { computed, ref } from 'vue'
import ReceptionAnalytics from './ReceptionAnalytics.vue'
import { dashboardPeriods } from '../dashboard'
import { useDashboard } from '../use-dashboard'
import '../dashboard.css'

const billingRefresh = ref(0)
const analysisStore = ref('')
const { runtime, now, period, ready, busy, errors, snapshotReadAt, refresh } = useDashboard()
const status = computed(() => {
  if (!runtime.available) return '界面预览'
  if (!ready.value && !errors.value) return '正在连接本机工作区'
  if (errors.value) return '部分数据读取失败'
  if (!ready.value || busy.value) return '正在读取'
  return '数据已更新'
})
const updated = computed(() =>
  snapshotReadAt.value
    ? new Date(snapshotReadAt.value).toLocaleTimeString('zh-CN', { hour12: false })
    : '尚未更新',
)
function refreshDashboard() {
  billingRefresh.value++
  void refresh()
}
</script>

<template>
  <section class="shop-dashboard" aria-label="数据看板">
    <header class="shop-dashboard__hero">
      <div class="shop-dashboard__heading">
        <div class="shop-dashboard__title">
          <h1>接待分析</h1>
          <span
            class="shop-dashboard__status"
            :class="{ 'is-warning': errors, 'is-neutral': !ready }"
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
          @click="refreshDashboard"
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
    <ReceptionAnalytics
      v-model="analysisStore"
      :snapshot="runtime.snapshot"
      :period="period"
      :now="now"
      :ready="ready"
      :refresh-key="billingRefresh"
    />
  </section>
</template>
