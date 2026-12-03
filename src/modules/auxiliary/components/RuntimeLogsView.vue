<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch, nextTick, onMounted } from 'vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useTask } from '@/shared/ui/use-task'
import { getDesktop } from '@/shared/platform/desktop'
import type { MessageAiState } from '@/shared/contracts/review'
import { groupConversationLogs, serializeLogRows } from '../conversation-logs'
import { getDeveloperDebugBridge } from '../services/developer-debug'

const DeveloperConsolePanel = defineAsyncComponent(() => import('./DeveloperConsolePanel.vue'))
const developerDebug = getDeveloperDebugBridge()
const commandsOpened = ref(false)
const runtime = useRuntimeStore(),
  task = useTask(),
  desktop = getDesktop()
const pinned = ref<boolean | null>(null)
onMounted(() => {
  const read = desktop.isAlwaysOnTop
  if (read)
    void task.run(async () => {
      pinned.value = await read()
    })
})
async function togglePinned() {
  const set = desktop.setAlwaysOnTop
  if (!set || pinned.value === null) return
  await task.run(async () => {
    pinned.value = await set(!pinned.value)
  })
}
async function clearLogs() {
  await task.run(async () => {
    const result = await runtime.run({ action: 'clear-runtime-logs' })
    traceId.value = ''
    task.message.value = result.message
  })
}
const tab = ref(
  runtime.snapshot.review.replies.some((row) => row.status === 'pending') ? 'pending' : 'logs',
)
const storeId = ref('')
const query = ref('')
const logKind = ref('')
const traceId = ref('')
const selectedLogKey = ref('')
const expandedLogId = ref('')
const follow = ref(true)
const consoleLines = ref<HTMLElement>()
const search = computed(() => query.value.trim().toLowerCase())
const matches = (row: { storeId: string; buyerName: string; uid: string; text?: string }) =>
  (!storeId.value || row.storeId === storeId.value) &&
  (!search.value ||
    `${row.buyerName} ${row.uid} ${tab.value === 'logs' ? (row.text ?? '') : ''}`
      .toLowerCase()
      .includes(search.value))
const replies = computed(() =>
  runtime.snapshot.review.replies
    .filter(matches)
    .slice()
    .sort((a, b) => a.at - b.at),
)
const pendingCount = computed(
  () => runtime.snapshot.review.replies.filter((r) => r.status === 'pending').length,
)
const messageKinds = ['买家消息', '客服消息', '系统消息']
const selectedStoreLogs = computed(() =>
  runtime.snapshot.review.logs.filter((row) => !storeId.value || row.storeId === storeId.value),
)
function matchesLogSearch(row: {
  storeName: string
  buyerName: string
  uid: string
  text: string
}) {
  return (
    !search.value ||
    `${row.storeName} ${row.buyerName} ${row.uid} ${row.text}`.toLowerCase().includes(search.value)
  )
}
const sessions = computed(() =>
  groupConversationLogs(selectedStoreLogs.value).filter((session) =>
    session.rows.some(matchesLogSearch),
  ),
)
watch(
  sessions,
  (groups) => {
    if (!groups.some((group) => group.key === selectedLogKey.value)) {
      selectedLogKey.value = groups[0]?.key ?? ''
      expandedLogId.value = ''
    }
  },
  { immediate: true },
)
const selectedSession = computed(() =>
  sessions.value.find((session) => session.key === selectedLogKey.value),
)
const logs = computed(() =>
  (selectedSession.value?.rows ?? [])
    .filter((row) => {
      if (!matchesLogSearch(row)) return false
      if (!logKind.value) return true
      return logKind.value === '运行事件'
        ? !messageKinds.includes(row.kind)
        : row.kind === logKind.value
    })
    .map((row) => {
      const preview = messagePreview(row.text)
      return {
        ...row,
        preview,
        hasDetails:
          !!row.ai || preview !== row.text || row.text.length > 48 || row.text.includes('\n'),
      }
    }),
)
function chooseSession(key: string) {
  selectedLogKey.value = key
  expandedLogId.value = ''
  if (!follow.value && consoleLines.value) consoleLines.value.scrollTop = 0
}
function exportJsonl() {
  if (!logs.value.length) return
  const data = new Blob([serializeLogRows(logs.value)], {
    type: 'application/x-ndjson;charset=utf-8',
  })
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = 'reception-logs.jsonl'
  link.click()
  requestAnimationFrame(() => URL.revokeObjectURL(url))
}
watch(tab, (value) => {
  if (value === 'commands') commandsOpened.value = true
})
watch(
  () => [
    logs.value.at(-1)?.id,
    consoleLines.value,
    selectedLogKey.value,
    tab.value,
    follow.value,
    storeId.value,
    search.value,
    logKind.value,
  ],
  async () => {
    if (follow.value && tab.value === 'logs') {
      await nextTick()
      const element = consoleLines.value
      if (element) element.scrollTop = element.scrollHeight
    }
  },
  { flush: 'post' },
)
const statusLabels: Record<MessageAiState['stage'], string> = {
  unknown: '无记录',
  waiting: '排队中',
  blocked: '未接待',
  preparing: '准备回复',
  requesting: '生成中',
  generated: '已生成',
  confirming: '待确认',
  sending: '发送中',
  sent: '已发送',
  skipped: '已跳过',
  failed: '处理失败',
  canceled: '已取消',
}
function messagePreview(text: string) {
  const value = text.trim()
  if (/^https?:\/\/[^\s]+$/i.test(value)) {
    try {
      const address = new URL(value)
      const goodsId = address.searchParams.get('goods_id')
      if (
        address.hostname === 'mobile.yangkeduo.com' &&
        address.pathname === '/goods.html' &&
        goodsId &&
        /^\d+$/.test(goodsId)
      ) {
        return '商品链接 · ' + goodsId
      }
      return '链接 · ' + address.hostname
    } catch {
      return text
    }
  }
  return text
}
function toggleLog(id: string) {
  expandedLogId.value = expandedLogId.value === id ? '' : id
}
const traces = computed(() =>
  runtime.snapshot.review.traces
    .filter(matches)
    .slice()
    .sort((a, b) => b.at - a.at),
)
const selectedTrace = computed(() =>
  runtime.snapshot.review.traces.find((t) => t.id === traceId.value),
)
const labels = {
  pending: '等待确认',
  sending: '发送中',
  sent: '已发送',
  rejected: '已取消',
  expired: '已失效',
  failed: '需核对发送',
}
const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
const time = (at: number) => new Date(at).toLocaleString('zh-CN', { hour12: false })
const duration = (milliseconds: number) =>
  milliseconds < 1000
    ? `${Math.round(milliseconds)} 毫秒`
    : `${(milliseconds / 1000).toFixed(2)} 秒`
async function decide(id: string, approve: boolean) {
  await task.run(async () => {
    await runtime.run({ action: 'review-reply', values: { id, approve } })
  })
}
function showTrace(id: string) {
  traceId.value = id
  tab.value = 'traces'
}
async function resume(storeId: string, uid: string) {
  await task.run(async () => {
    await runtime.run({ action: 'resume-conversation', storeId, conversationId: uid })
  })
}
</script>
<template>
  <main class="logs-window">
    <header class="logs-header">
      <h1>接待日志</h1>
      <div class="runtime-actions" data-no-drag>
        <el-button :disabled="task.pending.value || !runtime.available" @click="clearLogs"
          >清除日志</el-button
        >
        <el-button
          :disabled="task.pending.value || pinned === null"
          :aria-pressed="pinned === true"
          @click="togglePinned"
          >{{ pinned ? '取消置顶' : '置顶' }}</el-button
        >
      </div>
    </header>
    <section class="logs-body">
      <el-alert
        v-if="!runtime.available"
        title="浏览器仅预览；实时消息和确认发送需要桌面版。"
        type="info"
        :closable="false"
      />
      <el-alert
        v-if="task.error.value || runtime.error"
        :title="task.error.value || runtime.error"
        type="error"
        :closable="false"
      />
      <el-alert
        v-if="task.message.value"
        :title="task.message.value"
        type="success"
        :closable="false"
      />
      <div v-if="tab !== 'commands'" class="logs-toolbar runtime-actions">
        <el-select v-model="storeId" aria-label="筛选店铺" placeholder="所有店铺" clearable>
          <el-option
            v-for="shop in runtime.snapshot.stores"
            :key="shop.id"
            :label="shop.storeName"
            :value="shop.id"
          />
        </el-select>
        <el-select
          v-if="tab === 'logs'"
          v-model="logKind"
          aria-label="筛选消息类型"
          placeholder="全部记录"
          clearable
          class="log-kind-filter"
        >
          <el-option
            v-for="kind in [...messageKinds, '运行事件']"
            :key="kind"
            :label="kind"
            :value="kind"
          />
        </el-select>
        <el-input
          v-model="query"
          :placeholder="tab === 'logs' ? '搜索消息、买家或用户 ID' : '搜索买家或用户 ID'"
          clearable
          class="logs-search"
        />
        <el-checkbox v-if="tab === 'logs'" v-model="follow">跟随最新</el-checkbox>
      </div>
      <el-tabs v-model="tab" class="logs-tabs">
        <el-tab-pane :label="`发送确认（${pendingCount}）`" name="pending">
          <p v-if="!replies.length">
            暂无候选。开启店铺 AI 并收到买家消息后，审核模式的生成结果会在这里等待确认。
          </p>
          <article v-for="row in replies" :key="row.id" class="logs-card" :data-review-id="row.id">
            <div class="logs-meta">
              <b>{{ row.storeName }} / {{ row.buyerName }}</b
              ><span>用户 {{ row.uid }} · {{ time(row.at) }} · {{ labels[row.status] }}</span>
            </div>
            <pre>{{ row.text }}</pre>
            <p>{{ row.reason }}</p>
            <div class="runtime-actions">
              <el-button v-if="row.traceId" @click="showTrace(row.traceId)"
                >查看发给 AI 的上下文</el-button
              ><template v-if="row.status === 'pending'"
                ><el-button
                  type="primary"
                  :disabled="task.pending.value"
                  @click="decide(row.id, true)"
                  >确定发送这条消息</el-button
                ><el-button :disabled="task.pending.value" @click="decide(row.id, false)"
                  >取消，不发送</el-button
                ></template
              ><el-button
                v-if="['expired', 'rejected', 'failed'].includes(row.status)"
                :disabled="task.pending.value"
                @click="resume(row.storeId, row.uid)"
                >恢复本会话 AI</el-button
              >
            </div>
          </article>
        </el-tab-pane>
        <el-tab-pane label="消息与运行日志" name="logs">
          <div class="session-layout">
            <aside class="session-list" aria-label="会话列表">
              <p v-if="!sessions.length" class="empty-sessions">没有符合条件的会话。</p>
              <button
                v-for="session in sessions"
                :key="session.key"
                type="button"
                class="session-button"
                data-log-session
                :aria-pressed="session.key === selectedLogKey"
                @click="chooseSession(session.key)"
              >
                <span class="session-top"
                  ><b>{{ session.buyerName }}</b
                  ><time>{{ clock.format(session.lastAt) }}</time></span
                >
                <small>{{ session.storeName }}</small>
              </button>
            </aside>
            <section class="console" aria-label="当前会话日志">
              <header class="console-toolbar">
                <div v-if="selectedSession" class="console-title">
                  <b>{{ selectedSession.buyerName }}</b
                  ><span>{{ selectedSession.storeName }}</span>
                </div>
                <el-button
                  size="small"
                  data-jsonl-export
                  :disabled="!logs.length"
                  @click="exportJsonl"
                >
                  下载 JSONL
                </el-button>
              </header>
              <div ref="consoleLines" class="console-lines" data-log-console>
                <p v-if="!logs.length" class="console-empty">
                  {{ selectedSession ? '没有符合条件的记录。' : '请选择会话。' }}
                </p>
                <article
                  v-for="row in logs"
                  :key="row.id"
                  class="console-entry"
                  :data-log-id="row.id"
                >
                  <div class="console-line">
                    <time :title="time(row.at)"
                      >{{ date.format(row.at) }} {{ clock.format(row.at) }}</time
                    >
                    <span class="message-kind" :class="{ buyer: row.kind === '买家消息' }">
                      [{{
                        row.kind === '买家消息'
                          ? '买家'
                          : row.kind === '客服消息'
                            ? '店铺侧'
                            : row.kind
                      }}]
                    </span>
                    <span class="message-preview" :class="{ clamped: row.hasDetails }">{{
                      row.preview
                    }}</span>
                    <span v-if="row.ai" class="message-ai-state" :data-stage="row.ai.stage">
                      [{{ statusLabels[row.ai.stage] }}]
                    </span>
                    <button
                      v-if="row.hasDetails"
                      type="button"
                      class="message-details-button"
                      :aria-expanded="expandedLogId === row.id"
                      @click="toggleLog(row.id)"
                    >
                      {{ expandedLogId === row.id ? '收起' : '详情' }}
                    </button>
                  </div>
                  <div v-if="expandedLogId === row.id" class="message-detail">
                    <pre
                      v-if="
                        row.preview !== row.text || row.text.length > 48 || row.text.includes('\n')
                      "
                      >{{ row.text }}</pre
                    >
                    <template v-if="row.ai">
                      <p v-if="row.ai.reason">{{ row.ai.reason }}</p>
                      <div class="runtime-actions">
                        <el-button
                          v-if="row.ai.traceId"
                          size="small"
                          @click="showTrace(row.ai.traceId)"
                        >
                          查看 AI 请求
                        </el-button>
                        <el-button
                          v-if="row.ai.code.startsWith('suppressed_')"
                          size="small"
                          :disabled="task.pending.value"
                          @click="resume(row.storeId, row.uid)"
                          >恢复本会话 AI</el-button
                        >
                      </div>
                    </template>
                  </div>
                </article>
              </div>
            </section>
          </div>
        </el-tab-pane>
        <el-tab-pane label="AI 上下文调试" name="traces">
          <p>查看发给 AI 的消息、知识资料及生成结果。记录含买家消息，请勿随意分享。</p>
          <p v-if="!traces.length">暂无 AI 上下文调试记录。</p>
          <article
            v-for="row in traces"
            :key="row.id"
            class="logs-card"
            :class="{ selected: row.id === traceId }"
          >
            <div class="logs-meta">
              <b
                >{{ row.purpose === 'compression' ? '上下文摘要' : '回复生成' }} ·
                {{ row.storeName }} / {{ row.buyerName }} · {{ row.model }}</b
              ><span>{{ time(row.startedAt ?? row.at) }} · 用户 {{ row.uid || '训练' }}</span>
            </div>
            <p class="trace-timing">
              {{
                row.submittedAt !== undefined
                  ? '模型请求已提交'
                  : row.error
                    ? '模型请求未提交'
                    : '模型请求尚未提交'
              }}
              · {{ row.purpose === 'compression' ? '摘要耗时' : 'AI 回复耗时' }}：{{
                row.durationMs !== undefined
                  ? duration(row.durationMs)
                  : row.error
                    ? '失败，暂无计时'
                    : row.reply
                      ? '旧记录未计时'
                      : '生成中…'
              }}<span v-if="row.error && row.durationMs !== undefined">（失败）</span>
            </p>
            <p v-if="row.compression">
              {{ row.compression.triggered ? '已压缩' : '未达到压缩阈值' }}：{{
                row.compression.beforeTokens
              }}
              → {{ row.compression.afterTokens }} 估算 token；16K 触发 / 8K 目标。{{
                row.compression.tokenizer
              }}
            </p>
            <details v-if="row.compression?.triggered">
              <summary>压缩摘要（保留 {{ row.compression.keptMessages }} 条最近原始消息）</summary>
              <pre>{{ row.compression.summary }}</pre>
              <p v-if="row.compression.clipped">
                模型摘要超过预算，已收紧摘要；可能有信息遗漏，请核对。
              </p>
            </details>
            <details :open="row.id === traceId">
              <summary>实际模型请求 messages</summary>
              <pre>{{ row.messages }}</pre>
            </details>
            <details v-for="round in row.productRounds" :key="round.round">
              <summary>
                商品工具第 {{ round.round }} 轮 · {{ round.submittedAt ? '已提交' : '未提交' }}
                <span v-if="round.productMaterials?.length"> · 商品原始资料</span>
              </summary>
              <!-- 资料是本次详情调用的只读快照；正文下方仍保留实际模型请求。 -->
              <details
                v-for="material in round.productMaterials"
                :key="material.callId"
                class="tool-material"
                :data-tool-call-id="material.callId"
                open
              >
                <summary>
                  商品原始资料 · {{ material.snapshot?.title ?? material.productId }}
                  <span v-if="material.snapshot">v{{ material.snapshot.revision }}</span>
                </summary>
                <template v-if="material.snapshot">
                  <p>
                    版本 v{{ material.snapshot.revision }} · 来源店铺
                    {{ row.storeName || row.storeId }}（本店）
                  </p>
                  <p>平台采集快照，导入只保存原料，不代表知识已审核。</p>
                  <pre>{{ material.snapshot.body }}</pre>
                </template>
                <p v-else>本次未取得可展示的商品详情快照。</p>
              </details>
              <pre>{{ round.wire }}</pre>
              <p v-if="round.error">{{ round.error }}</p>
            </details>
            <details>
              <summary>排序后的原始对话（含时间）</summary>
              <pre>{{ row.thread }}</pre>
            </details>
            <pre v-if="row.reply"
              >{{ row.purpose === 'compression' ? '模型摘要' : 'AI 生成正文' }}：{{
                row.reply
              }}</pre
            >
            <p v-if="row.error">模型失败：{{ row.error }}</p>
          </article>
          <p v-if="traceId && !selectedTrace">该请求已超出最近 40 次的内存保留范围。</p>
        </el-tab-pane>
        <el-tab-pane v-if="developerDebug" label="GM / CMD" name="commands">
          <DeveloperConsolePanel
            v-if="commandsOpened"
            :key="runtime.snapshot.workspaceId"
            :expanded="tab === 'commands'"
            :workspace-id="runtime.snapshot.workspaceId"
            :stores="runtime.snapshot.stores"
            :selected-store-id="storeId || selectedSession?.rows[0]?.storeId || ''"
          />
        </el-tab-pane>
      </el-tabs>
    </section>
  </main>
</template>
<style scoped>
.logs-window {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: #f4f7fc;
  color: #263958;
}
.logs-header {
  flex-shrink: 0;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 20px;
  background: #edf4fd;
  border-bottom: 1px solid #ccdcf4;
}
.logs-header h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
}
.logs-body {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 10px;
  padding: 12px 20px 0;
}
.logs-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.logs-toolbar .el-select {
  width: 155px;
}
.logs-toolbar .log-kind-filter {
  width: 130px;
}
.logs-toolbar .logs-search {
  width: min(275px, 100%);
}
.logs-tabs {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
}
.logs-tabs :deep(.el-tabs__header) {
  order: -1;
  flex-shrink: 0;
  margin-bottom: 6px;
}
.logs-tabs :deep(.el-tabs__content) {
  flex: 1;
  overflow: auto;
}
.logs-tabs :deep(#pane-logs),
.logs-tabs :deep(#pane-commands) {
  height: 100%;
  box-sizing: border-box;
}
.session-layout {
  display: grid;
  height: 100%;
  min-height: 0;
  grid-template-columns: clamp(140px, 22vw, 254px) minmax(0, 1fr);
  gap: 10px;
  padding-bottom: 10px;
  box-sizing: border-box;
}
.session-list {
  min-height: 0;
  overflow: auto;
  background: #fff;
  border: 1px solid #dbe4f1;
  border-radius: 8px;
}
.session-button {
  display: flex;
  width: 100%;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
  padding: 10px 9px;
  border: 0;
  border-bottom: 1px solid #e8edf5;
  border-left: 3px solid transparent;
  background: #fff;
  color: #263958;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.session-button:hover,
.session-button[aria-pressed='true'] {
  background: #eef4ff;
}
.session-button[aria-pressed='true'] {
  border-left-color: #2869cc;
}
.session-top {
  display: flex;
  width: 100%;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}
.session-top b,
.session-button small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-top time,
.session-button small,
.empty-sessions {
  color: #536884;
  font-size: 12px;
}
.empty-sessions {
  padding: 0 12px;
}
.console {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  border: 1px solid #26394f;
  border-radius: 8px;
  overflow: hidden;
  background: #141e2a;
  color: #dce6f4;
}
.console-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-bottom: 1px solid #34465e;
  background: #1d2b3e;
}
.console-title {
  display: flex;
  min-width: 0;
  align-items: baseline;
  gap: 10px;
  overflow-wrap: anywhere;
}
.console-title span {
  color: #b0c4df;
  font-size: 12px;
}
.console-toolbar .el-button {
  margin-left: auto;
}
.console-lines {
  min-height: 0;
  flex: 1;
  overflow: auto;
  padding: 8px 10px;
  font:
    13px/1.55 'Cascadia Mono',
    Consolas,
    'Microsoft YaHei',
    monospace;
}
.console-entry + .console-entry {
  border-top: 1px solid #263548;
}
.console-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  column-gap: 8px;
  row-gap: 2px;
  padding: 5px 3px;
}
.console-line time {
  color: #a6b9d2;
  white-space: nowrap;
}
.console-line .message-kind {
  color: #bee1bc;
}
.console-line .message-kind.buyer {
  color: #a5ceff;
}
.message-preview {
  flex: 1 1 135px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.message-preview.clamped {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.message-ai-state {
  color: #bac7db;
}
.message-ai-state[data-stage='sent'] {
  color: #9ee2bd;
}
.message-ai-state[data-stage='confirming'],
.message-ai-state[data-stage='blocked'] {
  color: #f3d490;
}
.message-ai-state[data-stage='failed'] {
  color: #ffb4b8;
}
.console-empty {
  margin: 3px 0;
  color: #b0c4df;
}
.message-details-button {
  padding: 0 2px;
  border: 0;
  background: transparent;
  color: #a5ceff;
  font: inherit;
  cursor: pointer;
}
.message-detail {
  margin: 4px 0 8px 10px;
  padding: 4px 0 4px 10px;
  border-left: 2px solid #45658e;
}
.message-detail pre {
  margin: 0;
  background: #1d2b3e;
  color: inherit;
  font-family: inherit;
}
@media (max-width: 600px) {
  .logs-body {
    padding-inline: 10px;
  }
  .session-layout {
    grid-template-columns: 120px minmax(0, 1fr);
    gap: 6px;
  }
  .session-top {
    display: block;
  }
  .session-top b {
    display: block;
  }
}
.logs-card {
  padding: 18px;
  margin: 14px 0;
  background: #fff;
  border: 1px solid #dce5f2;
  border-radius: 12px;
}
.logs-card.selected {
  border-color: #3985ff;
}
.logs-meta {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  font-size: 13px;
}
.logs-meta span {
  color: #7486a0;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font:
    13px/1.7 Consolas,
    monospace;
  background: #f6f8fc;
  padding: 12px;
  border-radius: 6px;
}
summary {
  cursor: pointer;
  padding: 12px 0;
  color: #2679ef;
}
p {
  font-size: 13px;
  line-height: 1.7;
}
.tool-material {
  margin: 0 0 12px;
  padding: 0 12px 8px;
  border: 1px solid #dce5f2;
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.tool-material summary span {
  margin-left: 4px;
  font-size: 12px;
}
.tool-material pre {
  font-family: inherit;
}
p {
  font-size: 13px;
  line-height: 1.7;
}
</style>
