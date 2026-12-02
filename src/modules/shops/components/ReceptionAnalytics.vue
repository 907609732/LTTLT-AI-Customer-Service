<script setup lang="ts">
import { computed, watch } from 'vue'
import DailyComputeChart from './DailyComputeChart.vue'
import { periodBounds, type DashboardPeriod } from '../dashboard'
import type { BackendSnapshot } from '@/shared/contracts/backend'
import { platformBrand } from '@/shared/ui/platform-brand'

const props = defineProps<{
  snapshot: BackendSnapshot
  period: DashboardPeriod
  now: number
  ready: boolean
  refreshKey?: number
}>()
const selected = defineModel<string>({ default: '' })
const stores = computed(() => props.snapshot.stores.filter((s) => s.platform !== 'sim-local'))
watch(stores, (rows) => {
  if (!rows.some((s) => s.id === selected.value)) selected.value = ''
})
const metricIcons = [
  'M4 5h16v12H9l-5 4z',
  'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9a8 8 0 0 1 16 0',
  'M12 3v3M5 7h14v12H5zM9 11v2m6-2v2m-6 3h6',
  'M4 9l2-5h12l2 5v2H4zM6 12v8h12v-8m-9 8v-6h5v6',
  'M4 5h16v11H9l-5 4zM8 9h8m-8 3h5',
]
const colors = ['#3975dc', '#e9a132', '#259c80', '#9370d4', '#35a3bf']
const data = computed(() => {
  const [start, end] = periodBounds(props.period, props.now)
  const hourly = props.period === 'today' || props.period === 'yesterday'
  const bins = []
  for (const date = new Date(start); date.getTime() < end && date.getTime() <= props.now; ) {
    bins.push({ time: date.getTime(), buyer: 0, seller: 0 })
    if (hourly) date.setHours(date.getHours() + 1)
    else date.setDate(date.getDate() + 1)
  }
  const byTime = new Map(bins.map((b) => [b.time, b]))
  const rows = stores.value
    .filter((s) => !selected.value || s.id === selected.value)
    .map((s) => ({
      id: s.id,
      name: s.storeName,
      platform: s.platform,
      buyers: new Set<string>(),
      buyer: 0,
      seller: 0,
      sources: { ai: 0, human: 0, unknown: 0 },
    }))
  const indexed = new Map(rows.map((s) => [s.id, s]))
  let imageMessages = 0
  const hours = Array<number>(24).fill(0)
  for (const conversation of props.snapshot.conversations) {
    const row = indexed.get(conversation.storeId)
    if (!row) continue
    for (const m of conversation.messages) {
      if (
        !(m.ts >= start && m.ts < end && m.ts <= props.now) ||
        (m.from !== 'buyer' && m.from !== 'seller')
      )
        continue
      const date = new Date(m.ts)
      if (m.from === 'buyer') {
        if (conversation.uid) row.buyers.add(conversation.uid)
        if (m.type === 'image') imageMessages++
        hours[date.getHours()]++
      }
      if (m.from === 'seller') row.sources[m.replySource ?? 'unknown']++
      row[m.from]++
      if (hourly) date.setMinutes(0, 0, 0)
      else date.setHours(0, 0, 0, 0)
      const bin = byTime.get(date.getTime())
      if (bin) bin[m.from]++
    }
  }
  const platforms = new Map<string, number>()
  for (const row of rows)
    platforms.set(row.platform, (platforms.get(row.platform) ?? 0) + row.buyer)
  return {
    bins,
    hours,
    imageMessages,
    rows: rows.sort((a, b) => b.buyer - a.buyer),
    platforms: [...platforms].sort((a, b) => b[1] - a[1]),
    buyer: rows.reduce((n, s) => n + s.buyer, 0),
    seller: rows.reduce((n, s) => n + s.seller, 0),
    buyers: rows.reduce((n, s) => n + s.buyers.size, 0),
  }
})
const popularProducts = computed(() => {
  const [start, end] = periodBounds(props.period, props.now)
  const ids = new Set(data.value.rows.map((s) => s.id))
  const products = new Map<string, { key: string; title: string; buyers: Set<string> }>()
  for (const t of props.snapshot.review.traces) {
    if (
      !ids.has(t.storeId) ||
      t.purpose !== 'reply' ||
      !t.uid ||
      !t.product?.title ||
      t.at < start ||
      t.at >= end ||
      t.at > props.now
    )
      continue
    const key = JSON.stringify([t.storeId, t.product.productId || t.product.title])
    const row = products.get(key) ?? { key, title: t.product.title, buyers: new Set<string>() }
    row.buyers.add(t.uid)
    products.set(key, row)
  }
  return [...products.values()].sort((a, b) => b.buyers.size - a.buyers.size).slice(0, 10)
})
const handoff = computed(() => {
  const [start, end] = periodBounds(props.period, props.now)
  const ids = new Set(data.value.rows.map((row) => row.id))
  const rows = (props.snapshot.handoffTimes ?? []).filter(
    (r) => ids.has(r.storeId) && r.entered >= start && r.entered < end && r.entered <= props.now,
  )
  const waits = rows.flatMap((r) =>
    r.accepted !== null && r.accepted >= r.entered && r.accepted <= props.now
      ? [r.accepted - r.entered]
      : [],
  )
  const sec = waits.length
    ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length / 1000)
    : null
  return {
    entries: rows.length,
    samples: waits.length,
    average:
      sec === null
        ? '—'
        : sec < 60
          ? sec + ' 秒'
          : Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒',
    pending: props.snapshot.conversations.filter(
      (c) => ids.has(c.storeId) && c.status === 'handoff' && !c.handoffAcceptedAt,
    ).length,
  }
})
const firstResponse = computed(() => {
  const [start, end] = periodBounds(props.period, props.now)
  const ids = new Set(data.value.rows.map((row) => row.id))
  const durations = (props.snapshot.firstResponses ?? [])
    .filter(
      (s) =>
        ids.has(s.storeId) &&
        s.first >= start &&
        s.first < end &&
        s.reply <= props.now &&
        s.reply > s.first,
    )
    .map((s) => s.reply - s.first)
    .sort((a, b) => a - b)
  const n = durations.length
  const counts = [0, 0, 0, 0, 0]
  for (const ms of durations)
    counts[ms <= 10000 ? 0 : ms <= 30000 ? 1 : ms <= 60000 ? 2 : ms <= 300000 ? 3 : 4]++
  const middle = Math.floor(n / 2)
  return {
    n,
    counts,
    max: Math.max(1, ...counts),
    median: n
      ? Number(
          (
            (n % 2 ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2) / 1000
          ).toFixed(1),
        )
      : null,
    p90: n ? Math.ceil(durations[Math.ceil(n * 0.9) - 1] / 1000) : null,
  }
})
const peak = computed(() => Math.max(1, ...data.value.bins.flatMap((b) => [b.buyer, b.seller])))
const points = (role: 'buyer' | 'seller') =>
  data.value.bins
    .map((b, i) =>
      [
        4 + (i * 692) / Math.max(1, data.value.bins.length - 1),
        158 - (b[role] * 148) / peak.value,
      ].join(','),
    )
    .join(' ')
const label = (time: number) =>
  new Date(time).toLocaleString(
    'zh-CN',
    props.period === 'today' || props.period === 'yesterday'
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: 'numeric', day: 'numeric' },
  )
const value = (n: number) => (props.ready ? n : '—')
const composition = computed(() => {
  let offset = 0
  return (['ai', 'human', 'unknown'] as const).map((key, i) => {
    const count = data.value.rows.reduce((sum, row) => sum + row.sources[key], 0)
    const percent = data.value.seller ? (100 * count) / data.value.seller : 0
    const color = [colors[0], colors[1], '#9aa7b5'][i]
    const segment = color + ' ' + offset + '% ' + (offset + percent) + '%'
    offset += percent
    return { key, label: ['AI 回复', '人工回复', '未知来源'][i], count, percent, color, segment }
  })
})
const slices = computed(() => {
  let offset = 0
  return data.value.platforms
    .map(([, n], i) => {
      const start = offset
      offset += (100 * n) / (data.value.buyer || 1)
      return colors[i % colors.length] + ' ' + start + '% ' + offset + '%'
    })
    .join(',')
})
</script>
<template>
  <section class="analytics" aria-label="接待分析">
    <div class="kpis">
      <article
        v-for="([name, n], index) in [
          ['买家消息', value(data.buyer)],
          ['咨询买家（分店去重）', value(data.buyers)],
          ['AI 回复', value(composition[0].count)],
          [
            '当前在线店铺',
            value(
              stores.filter((s) => (!selected || s.id === selected) && s.runtime.online).length,
            ),
          ],
          ['客服消息', value(data.seller)],
        ]"
        :key="name"
      >
        <svg
          class="metric-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path :d="metricIcons[index]" />
        </svg>
        <small>{{ name }}</small
        ><b>{{ n }}</b>
      </article>
    </div>
    <div class="charts">
      <article class="trend">
        <h3>消息趋势</h3>
        <small class="trend-key"><i />买家消息 <i />客服消息</small
        ><template v-if="ready && data.buyer + data.seller"
          ><svg
            preserveAspectRatio="none"
            viewBox="0 0 700 170"
            role="img"
            :aria-label="'消息趋势，最高 ' + peak + ' 条'"
          >
            <path
              v-for="y in [10, 59, 109, 158]"
              :key="y"
              :d="'M4 ' + y + ' H696'"
              stroke="#e2eaf0"
            />
            <polyline
              v-for="role in ['buyer', 'seller'] as const"
              :key="role"
              :points="points(role)"
              fill="none"
              :stroke="role === 'buyer' ? colors[0] : colors[2]"
              vector-effect="non-scaling-stroke"
              stroke-width="2.5"
            />
          </svg>
          <footer>
            <span>{{ label(data.bins[0].time) }}</span
            ><span>峰值 {{ peak }} 条</span
            ><span>{{ label(data.bins[data.bins.length - 1].time) }}</span>
          </footer></template
        >
        <p v-else>{{ ready ? '本期暂无已采集消息' : '等待本机数据' }}</p>
      </article>
      <article>
        <h3>平台分布</h3>
        <div v-if="ready && data.buyer" class="distribution">
          <div class="ring" :style="{ background: 'conic-gradient(' + slices + ')' }">
            <strong>{{ data.buyer }}</strong>
          </div>
          <div>
            <div v-for="([id, n], i) in data.platforms" :key="id" class="legend">
              <i :style="{ background: colors[i % colors.length] }" />{{ platformBrand(id).label }}
              <b>{{ n }} 条</b>
            </div>
          </div>
        </div>
        <div v-else class="distribution">
          <div class="ring empty">
            <strong>{{ value(0) }}</strong>
          </div>
          <small>{{ ready ? '暂无买家消息' : '等待本机数据' }}</small>
        </div>
      </article>
      <article>
        <h3>回复构成</h3>
        <div v-if="ready && data.seller" class="distribution">
          <div
            class="ring"
            :style="{
              background: 'conic-gradient(' + composition.map((s) => s.segment).join(',') + ')',
            }"
          >
            <strong>{{ data.seller }}</strong>
          </div>
          <div>
            <div v-for="s in composition" :key="s.key" class="legend">
              <i :style="{ background: s.color }" />{{ s.label }}
              <b>{{ s.count }} 条 · {{ Number(s.percent.toFixed(1)) }}%</b>
            </div>
          </div>
        </div>
        <div v-else class="distribution">
          <div class="ring empty">
            <strong>{{ value(0) }}</strong>
          </div>
          <small>{{ ready ? '本期暂无客服回复' : '等待本机数据' }}</small>
        </div>
      </article>
    </div>
    <div class="details">
      <article>
        <h3>买家咨询时段</h3>
        <div class="hours">
          <i
            v-for="(n, i) in data.hours"
            :key="i"
            :style="{ opacity: 0.12 + (0.88 * n) / Math.max(1, ...data.hours) }"
            :title="i + ' 点 · ' + value(n) + ' 条'"
          />
        </div>
        <footer><span>0 点</span><span>12 点</span><span>24 点</span></footer>
      </article>
      <article>
        <h3>首响时长</h3>
        <template v-if="ready && firstResponse.n">
          <div class="response-bars">
            <div v-for="(n, i) in firstResponse.counts" :key="i">
              <strong>{{ n }}</strong>
              <div class="response-track">
                <i :style="{ height: (100 * n) / firstResponse.max + '%' }" />
              </div>
              <small>{{ ['≤10秒', '10–30秒', '30–60秒', '1–5分', '>5分'][i] }}</small>
            </div>
          </div>
          <footer>
            中位 {{ firstResponse.median }} 秒 · 90% 在 {{ firstResponse.p90 }} 秒内回复 ·
            {{ firstResponse.n }} 个有效样本
          </footer>
        </template>
        <p v-else>{{ ready ? '所选范围暂无可核实的首响样本' : '等待本机数据' }}</p>
      </article>
      <article>
        <h3>人工处理时效</h3>
        <div class="handoff-stats">
          <div>
            <small>进入人工</small><b>{{ value(handoff.entries) }}</b>
          </div>
          <div>
            <small>平均接手</small><b>{{ ready ? handoff.average : '—' }}</b>
          </div>
          <div class="handoff">
            <small>当前待接手</small><b>{{ value(handoff.pending) }}</b>
          </div>
        </div>
        <small v-if="ready">平均用时计入 {{ handoff.samples }} 次已接手记录</small>
      </article>
    </div>
    <div class="usage-grid">
      <DailyComputeChart
        :session="snapshot.managed.session"
        :workspace="snapshot.workspaceId"
        :period="period"
        :now="now"
        :refresh-key="refreshKey"
      />
      <article>
        <h3>图片消息占比</h3>
        <b>{{
          ready && data.buyer ? Math.round((data.imageMessages * 100) / data.buyer) + '%' : '—'
        }}</b>
        <div v-if="ready && data.buyer" class="image-share">
          <i :style="{ width: (100 * data.imageMessages) / data.buyer + '%' }" />
        </div>
        <small
          >图片 {{ value(data.imageMessages) }} 条 · 其他买家消息
          {{ value(data.buyer - data.imageMessages) }} 条</small
        >
      </article>
    </div>
    <div class="ranking-grid">
      <article>
        <h3>按店铺</h3>
        <div v-for="(s, i) in ready ? data.rows : []" :key="s.id" class="rank-line">
          <span
            >{{ s.name
            }}<small
              >{{ platformBrand(s.platform).label }} · 回复 {{ s.seller }} 条 ·
              {{ s.buyers.size }} 买家</small
            ></span
          >
          <div>
            <i
              :style="{
                width: (100 * s.buyer) / Math.max(1, data.rows[0].buyer) + '%',
                background: colors[i % colors.length],
              }"
            />
          </div>
          <strong>{{ s.buyer }} 条</strong>
        </div>
        <p v-if="!ready || !data.rows.length">{{ ready ? '暂无店铺' : '等待本机数据' }}</p>
      </article>
      <article>
        <h3>热门商品</h3>
        <small>按咨询买家数排名</small>
        <div v-for="(p, i) in ready ? popularProducts : []" :key="p.key" class="rank-line">
          <span :title="p.title">{{ p.title }}</span>
          <div>
            <i
              :style="{
                width: (100 * p.buyers.size) / popularProducts[0].buyers.size + '%',
                background: colors[i % colors.length],
              }"
            />
          </div>
          <strong>{{ p.buyers.size }} 人</strong>
        </div>
        <p v-if="!ready || !popularProducts.length">
          {{ ready ? '本期暂无已识别商品的咨询' : '等待本机数据' }}
        </p>
      </article>
    </div>
  </section>
</template>
<style scoped>
.analytics {
  display: grid;
  gap: 12px;
  margin: 14px 0;
  color: #20354a;
}
.analytics header,
.analytics footer,
.legend,
.distribution {
  display: flex;
  align-items: center;
  gap: 10px;
}
.analytics select {
  margin-left: auto;
  padding: 6px 12px;
  border: 1px solid #d6e1eb;
  border-radius: 8px;
  background: white;
}
.analytics article {
  min-width: 0;
  background: white;
  border: 1px solid #dde6ed;
  border-radius: 15px;
  padding: 16px 19px;
}
.analytics small,
.analytics footer,
.analytics p {
  color: #63788a;
}
.analytics article > b {
  display: block;
  font-size: 29px;
  margin: 6px 0;
}
.kpis,
.charts,
.details {
  display: grid;
  gap: 12px;
}
.kpis {
  grid-template-columns: repeat(5, 1fr);
}
.charts {
  grid-template-columns: 2fr 1fr;
}
.trend {
  grid-row: span 2;
}
.trend svg {
  display: block;
  width: 100%;
}
.analytics footer {
  justify-content: space-between;
  font-size: 12px;
}
.analytics h3 {
  font-size: 17px;
  margin-bottom: 10px;
}
.analytics p {
  padding: 24px 0;
}
.details {
  grid-template-columns: 1fr 1fr;
}
.response-bars {
  display: flex;
  gap: 6px;
  margin: 12px 0;
}
.response-bars > div {
  flex: 1;
  text-align: center;
}
.response-track {
  height: 44px;
  display: flex;
  align-items: flex-end;
}
.response-track i {
  width: 100%;
  background: #3975dc;
  border-radius: 3px 3px 0 0;
}
.analytics .details {
  grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
}
.store-rank {
  overflow-x: auto;
  grid-column: 1/-1;
}
.hours {
  display: flex;
  gap: 3px;
  margin: 18px 0 7px;
}
.hours i {
  background: #3975dc;
  height: 44px;
  flex: 1;
  border-radius: 3px;
}
.ring {
  border-radius: 50%;
  width: 82px;
  height: 82px;
  display: grid;
  place-items: center;
  flex: none;
}
.ring strong {
  border-radius: 50%;
  background: white;
  width: 60px;
  height: 60px;
  display: grid;
  place-items: center;
}
.legend i {
  width: 9px;
  height: 9px;
  border-radius: 3px;
}
.legend b {
  margin-left: auto;
}
.analytics table {
  width: 100%;
  text-align: left;
  border-collapse: collapse;
}
.analytics th,
.analytics td {
  padding: 6px;
  border-bottom: 1px solid #edf1f4;
}
.analytics th {
  color: #64798a;
}
@container (max-width:760px) {
  .kpis {
    grid-template-columns: repeat(2, 1fr);
  }
  .charts,
  .details {
    grid-template-columns: 1fr;
  }
  .trend {
    grid-row: auto;
  }
}

.analytics {
  gap: clamp(12px, 1cqw, 22px);
  color: #202c38;
}
.analytics article {
  border: 1px solid #e3e3dd;
  border-radius: 18px;
  padding: clamp(16px, 1.35cqw, 28px);
  box-shadow: 0 3px 12px #29323d09;
}
.kpis,
.charts,
.details {
  gap: clamp(12px, 1cqw, 22px);
}
.kpis article {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: clamp(92px, 7.3cqw, 150px);
}
.kpis small {
  font-weight: 600;
  font-size: clamp(13px, 0.95cqw, 19px);
}
.kpis b {
  font-size: clamp(26px, 2cqw, 42px);
  line-height: 1.15;
  margin: 10px 0 0;
}
.charts {
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  grid-template-rows: repeat(2, minmax(clamp(155px, 14cqw, 300px), auto));
}
.trend {
  position: relative;
  display: flex;
  flex-direction: column;
}
.trend-key {
  align-self: flex-end;
  margin-top: -28px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.trend-key i {
  width: 9px;
  height: 9px;
  border-radius: 3px;
  background: #3975dc;
}
.trend-key i:last-child {
  background: #259c80;
}
.trend svg {
  flex: 1;
  min-height: 175px;
  margin: 20px 0 8px;
}
.trend p {
  flex: 1;
  display: grid;
  place-items: center;
  background: repeating-linear-gradient(
    to top,
    transparent 0,
    transparent calc(25% - 1px),
    #e7e9e9 25%
  );
  margin: 22px 0 8px;
}
.charts article:not(.trend) {
  display: flex;
  flex-direction: column;
}
.distribution {
  flex: 1;
  gap: clamp(12px, 2cqw, 40px);
}
.distribution > div:last-child:not(.ring) {
  flex: 1;
}
.ring {
  width: clamp(82px, 8cqw, 164px);
  height: auto;
  aspect-ratio: 1;
}
.ring strong {
  width: 69%;
  height: 69%;
  font-size: clamp(18px, 1.6cqw, 33px);
}
.ring.empty {
  background: #e9edf1;
}
.legend {
  padding: 5px 0;
}
.analytics h3 {
  font-size: clamp(16px, 1.12cqw, 23px);
}
.analytics .details {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.details article {
  min-height: 155px;
}
.hours i,
.response-track {
  height: clamp(58px, 7.4cqw, 150px);
}
.handoff {
  background: #fff5dd;
  padding: 16px;
  border-radius: 12px;
}
.handoff b {
  display: block;
  margin-top: 10px;
  font-size: 25px;
}
@container (max-width:760px) {
  .charts,
  .analytics .details {
    grid-template-columns: 1fr;
  }
  .trend {
    min-height: 250px;
  }
  .trend-key {
    margin-top: 0;
  }
  .kpis {
    grid-template-columns: repeat(2, 1fr);
  }
}
.kpis article {
  position: relative;
}
.metric-icon {
  position: absolute;
  right: 14px;
  top: 13px;
  width: 28px;
  height: 28px;
  padding: 6px;
  border-radius: 9px;
  color: #316ee2;
  background: #edf2ff;
}
.kpis article:nth-child(4) .metric-icon {
  color: #178368;
  background: #e8f5ed;
}
.kpis small {
  padding-right: 29px;
}
.handoff-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: 14px 0;
}
.handoff-stats > div {
  padding: 10px;
  background: #f3f5f8;
  border-radius: 9px;
}
.handoff-stats > .handoff {
  background: #fff5dd;
}
.handoff-stats b {
  display: block;
  margin-top: 8px;
  font-size: clamp(15px, 1.2cqw, 23px);
}

.analytics .usage-grid,
.analytics .ranking-grid {
  display: grid;
  gap: 12px;
  grid-template-columns: 2fr 1fr;
}
.analytics .ranking-grid {
  grid-template-columns: 1fr 1fr;
}
.rank-line {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(35px, 1fr) auto;
  gap: 10px;
  align-items: center;
  margin: 12px 0;
}
.rank-line span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rank-line small {
  display: block;
}
.rank-line div,
.image-share {
  height: 8px;
  background: #efede8;
  border-radius: 8px;
  overflow: hidden;
}
.rank-line i,
.image-share i {
  display: block;
  height: 100%;
}
.image-share {
  background: #3975dc;
  margin: 12px 0;
}
.image-share i {
  background: #e9a132;
}
@media (max-width: 900px) {
  .analytics .usage-grid,
  .analytics .ranking-grid {
    grid-template-columns: 1fr;
  }
}
</style>
