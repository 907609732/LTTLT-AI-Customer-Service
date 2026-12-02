<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { billingTransportKey, createBillingClient } from '@/modules/billing'
import type { ManagedSessionState } from '@/shared/contracts/managed'
import type { DashboardPeriod } from '../dashboard'

const props = defineProps<{
  session: ManagedSessionState
  workspace: string
  period: DashboardPeriod
  now: number
  refreshKey?: number
}>()
const transport = inject(billingTransportKey, null)
const client = transport && createBillingClient(transport)
const records = ref<{ date: string; points: number }[]>([])
const message = ref('')
const dayMs = 86_400_000
const dayNumber = computed(() => Math.floor((props.now + 8 * 3_600_000) / dayMs))
watch(
  [
    () => props.workspace,
    () => props.session.account?.userId,
    () => props.session.status,
    () => props.refreshKey,
    dayNumber,
  ],
  async (_, __, onCleanup) => {
    let active = true
    onCleanup(() => {
      active = false
    })
    records.value = []
    if (!client || props.session.status !== 'signed_in' || !props.session.account) {
      message.value = '登录托管账号后查看每日消耗'
      return
    }
    message.value = '正在读取每日消耗'
    try {
      const result = await client.catalog()
      if (!active) return
      records.value = result.daily_compute ?? []
      message.value = ''
    } catch {
      if (active) message.value = '读取失败，请刷新重试'
    }
  },
  { immediate: true },
)
const days = computed(() => {
  const count = props.period === 'month' ? 30 : props.period === 'week' ? 7 : 1
  const end = dayNumber.value - Number(props.period === 'yesterday')
  const points = new Map(records.value.map((row) => [row.date, row.points]))
  return Array.from({ length: count }, (_, i) => {
    const date = new Date((end - count + 1 + i) * dayMs).toISOString().slice(0, 10)
    return { date, points: points.get(date) }
  })
})
const complete = computed(() => days.value.every((d) => d.points !== undefined))
const total = computed(() => days.value.reduce((sum, d) => sum + (d.points ?? 0), 0))
const average = computed(() => total.value / days.value.length)
const peak = computed(() => Math.max(1, ...days.value.map((d) => d.points ?? 0)))
const format = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 1 })
</script>
<template>
  <article class="daily-compute">
    <header>
      <h3>算力消耗</h3>
      <small
        >全账号<span v-if="complete"> · 日均 {{ format(average) }} 点</span></small
      >
    </header>
    <div class="plot" role="group" aria-label="每日算力消耗">
      <div
        v-for="d in days"
        :key="d.date"
        class="slot"
        tabindex="0"
        :aria-label="d.date + '：' + (d.points === undefined ? '暂无明细' : d.points + ' 点')"
      >
        <i :style="{ height: ((d.points ?? 0) / peak) * 100 + '%' }"></i>
        <span class="tip"
          >{{ d.date.slice(5) }} ·
          {{ d.points === undefined ? '暂无明细' : d.points + ' 点' }}</span
        >
      </div>
      <div
        v-if="complete && total"
        class="mean"
        :style="{ bottom: (average / peak) * 100 + '%' }"
      ></div>
      <span v-if="!complete || !total" class="empty">{{
        message || (complete ? '本期无算力消耗' : '暂无每日消耗明细')
      }}</span>
    </div>
    <footer>
      <span>{{ days[0]?.date.slice(5) }}</span
      ><strong v-if="complete">合计 {{ format(total) }} 点</strong
      ><span>{{ days.length > 1 ? days.at(-1)?.date.slice(5) : '' }}</span>
    </footer>
  </article>
</template>
<style scoped>
.daily-compute header,
.daily-compute footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.daily-compute header small,
.daily-compute footer {
  color: #63778b;
  font-size: 12px;
}
.daily-compute .plot {
  position: relative;
  height: 128px;
  margin: 20px 0 8px;
  display: flex;
  gap: 3px;
  border-bottom: 1px solid #dce3eb;
  background: repeating-linear-gradient(to top, transparent 0 31px, #f1f3f5 31px 32px);
}
.slot {
  position: relative;
  flex: 1;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  min-width: 0;
}
.slot i {
  display: block;
  width: 90%;
  max-width: 58px;
  background: #346aea;
  border-radius: 3px 3px 0 0;
}
.tip {
  display: none;
  position: absolute;
  top: 0;
  background: #25364b;
  color: white;
  padding: 4px 7px;
  border-radius: 4px;
  white-space: nowrap;
  font-size: 12px;
  z-index: 2;
}
.slot:hover .tip,
.slot:focus-visible .tip {
  display: block;
}
.slot:first-child .tip {
  left: 0;
}
.slot:last-of-type .tip {
  right: 0;
}
.mean {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px dashed #bc852e;
  pointer-events: none;
}
.empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: #718191;
  font-size: 13px;
  pointer-events: none;
}
</style>
