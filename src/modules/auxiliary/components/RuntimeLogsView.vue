<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch, nextTick, onMounted } from 'vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useTask } from '@/shared/ui/use-task'
import { messageLinkPreview } from '@/shared/ui/message-link'
import { getDesktop } from '@/shared/platform/desktop'
import type { LogEntry, MessageAiState, ModelTrace } from '@/shared/contracts/review'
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
    expandedLogId.value = ''
    task.message.value = result.message
  })
}
const tab = ref(
  runtime.snapshot.review.replies.some((row) => row.status === 'pending') ? 'pending' : 'logs',
)
const storeId = ref('')
const query = ref('')
const logKind = ref('')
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
const traceIndex = computed(
  () => new Map(runtime.snapshot.review.traces.map((row) => [row.id, row])),
)
function logTrace(row: LogEntry) {
  const id = row.traceId ?? row.ai?.traceId
  const trace = id ? traceIndex.value.get(id) : undefined
  return trace?.storeId === row.storeId && trace.uid === row.uid ? trace : undefined
}
const allLogs = computed(() => {
  const rows = runtime.snapshot.review.logs
  const associated = new Set(rows.map((row) => logTrace(row)?.id))
  const missing = runtime.snapshot.review.traces
    .filter((trace) => !associated.has(trace.id))
    .map(({ id, at, storeId, storeName, uid, buyerName, model, purpose }) => ({
      id: 'trace-' + id,
      at,
      storeId,
      storeName,
      uid,
      buyerName,
      traceId: id,
      kind: purpose === 'compression' ? '上下文摘要请求' : 'AI 请求',
      text: model,
    }))
  return [...rows, ...missing]
})
const selectedStoreLogs = computed(() =>
  allLogs.value.filter((row) => !storeId.value || row.storeId === storeId.value),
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
const previousErrors = computed(() => {
  const rows = selectedSession.value?.rows ?? []
  const index = rows.findIndex((row) => row.id === expandedLogId.value)
  if (!rows[index]?.ai?.code.startsWith('suppressed_')) return []
  const errors = []
  for (let i = index - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.kind === 'reply:sent' || row.kind === 'AI 上下文准备') break
    if (
      [
        '发送前复核取消',
        'AI 失败',
        '候选未放行',
        '确认暂未放行',
        'reply:failed',
        'reply:error',
      ].includes(row.kind)
    )
      errors.unshift(row)
    if (row.kind === '买家消息' && !row.ai?.code.startsWith('suppressed_')) break
  }
  return errors
})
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
      const preview = messageLinkPreview(row.text)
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
    if (follow.value && tab.value === 'logs' && !expandedLogId.value) {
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
function toggleLog(id: string) {
  expandedLogId.value = expandedLogId.value === id ? '' : id
}
function traceInputPreview(messages: string): string {
  try {
    const decoded: unknown = JSON.parse(messages)
    if (!Array.isArray(decoded)) return ''
    const input: unknown = decoded.reverse().find((item) => item?.role === 'user')?.content
    if (typeof input === 'string') return input.trim().slice(0, 220)
    if (!Array.isArray(input)) return ''
    return input
      .map((part) => {
        if (part?.type === 'text' && typeof part.text === 'string') return part.text
        return part?.type === 'image_url' ? '[图片]' : ''
      })
      .filter(Boolean)
      .join(' ')
      .trim()
      .slice(0, 220)
  } catch {
    // Bounded traces may end in a truncation marker. The recorded text remains expandable.
    return ''
  }
}
const isTrace = (trace: ModelTrace | undefined): trace is ModelTrace => trace !== undefined
function traceStatus(row: ModelTrace) {
  if (row.error) return row.submittedAt === undefined ? '请求未发出' : '请求失败'
  if (row.reply) return row.submittedAt === undefined ? '有回复，未记录模型请求' : '已返回'
  if (row.completedAt !== undefined) return '已结束'
  return row.submittedAt === undefined ? '准备中' : '等待返回'
}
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
async function showTrace(id: string, store: string, uid: string) {
  const row = allLogs.value.find(
    (row) => row.storeId === store && row.uid === uid && logTrace(row)?.id === id,
  )
  if (!row) return
  query.value = ''
  logKind.value = ''
  storeId.value = store
  tab.value = 'logs'
  await nextTick()
  chooseSession(JSON.stringify([store, uid]))
  expandedLogId.value = row.id
  await nextTick()
  consoleLines.value?.querySelectorAll<HTMLElement>('[data-log-id]').forEach((element) => {
    if (element.dataset.logId === row.id) element.scrollIntoView?.({ block: 'nearest' })
  })
}
async function resume(storeId: string, uid: string) {
  await task.run(async () => {
    const result = await runtime.run({
      action: 'resume-conversation',
      storeId,
      conversationId: uid,
    })
    task.message.value = result.message
  })
}
</script>
<template>
  <main class="logs-window">
    <header class="logs-header">
      <h1>接待日志</h1>
      <div v-if="tab !== 'commands'" class="logs-toolbar" data-no-drag>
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
      <div class="logs-header-actions" data-no-drag>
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
              <el-button
                v-if="row.traceId && traceIndex.has(row.traceId)"
                @click="showTrace(row.traceId, row.storeId, row.uid)"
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
                :data-session-key="session.key"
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
                <div class="console-actions">
                  <el-button
                    size="small"
                    data-jsonl-export
                    :disabled="!logs.length"
                    @click="exportJsonl"
                  >
                    下载 JSONL
                  </el-button>
                </div>
              </header>
              <div ref="consoleLines" class="console-lines" data-log-console>
                <p v-if="!logs.length" class="console-empty">
                  {{ selectedSession ? '没有符合条件的记录。' : '请选择会话。' }}
                </p>
                <article
                  v-for="logRow in logs"
                  :key="logRow.id"
                  class="console-entry"
                  :data-log-id="logRow.id"
                  :data-trace-id="logTrace(logRow)?.id"
                >
                  <div class="console-line">
                    <time :title="time(logRow.at)"
                      >{{ date.format(logRow.at) }} {{ clock.format(logRow.at) }}</time
                    >
                    <span class="message-kind" :class="{ buyer: logRow.kind === '买家消息' }">
                      [{{
                        logRow.kind === '买家消息'
                          ? '买家'
                          : logRow.kind === '客服消息'
                            ? '店铺侧'
                            : logRow.kind
                      }}]
                    </span>
                    <span class="message-preview" :class="{ clamped: logRow.hasDetails }">{{
                      logRow.preview
                    }}</span>
                    <span v-if="logRow.ai" class="message-ai-state" :data-stage="logRow.ai.stage">
                      [{{ statusLabels[logRow.ai.stage] }}]
                    </span>
                    <button
                      type="button"
                      class="message-details-button"
                      :aria-expanded="expandedLogId === logRow.id"
                      @click="toggleLog(logRow.id)"
                    >
                      {{ expandedLogId === logRow.id ? '收起' : '详情' }}
                    </button>
                  </div>
                  <div v-if="expandedLogId === logRow.id" class="message-detail">
                    <pre
                      v-if="
                        logRow.preview !== logRow.text ||
                        logRow.text.length > 48 ||
                        logRow.text.includes('\n')
                      "
                      >{{ logRow.text }}</pre
                    >
                    <template v-if="logRow.ai">
                      <p v-if="logRow.ai.reason">{{ logRow.ai.reason }}</p>
                      <template
                        v-if="
                          logRow.ai.stage === 'skipped' || logRow.ai.code.startsWith('suppressed_')
                        "
                      >
                        <p>跳过原因码：{{ logRow.ai.code }}</p>
                        <p v-for="error in previousErrors" :key="error.id">
                          {{ time(error.at) }} · {{ error.kind }} · {{ error.text }}
                        </p>
                        <p v-if="logRow.ai.code === 'suppressed_quality' && !previousErrors.length">
                          当前日志未保留上次异常的详细记录。
                        </p>
                      </template>
                      <div class="runtime-actions">
                        <el-button
                          v-if="logRow.ai.code.startsWith('suppressed_')"
                          size="small"
                          :disabled="task.pending.value"
                          @click="resume(logRow.storeId, logRow.uid)"
                          >恢复本会话 AI</el-button
                        >
                      </div>
                    </template>
                    <article
                      v-for="row in [logTrace(logRow)].filter(isTrace)"
                      :key="row.id"
                      class="logs-card trace-card"
                    >
                      <header class="logs-meta trace-meta">
                        <b
                          >{{ row.storeName || '店铺' }} ·
                          {{ row.buyerName || row.uid || '训练 / 测试' }}</b
                        >
                        <div>
                          <span v-if="row.purpose === 'compression'" class="trace-kind"
                            >对话摘要</span
                          >
                          <span class="trace-status" :class="{ 'trace-status--error': row.error }">
                            {{ traceStatus(row) }}
                          </span>
                          <time>{{ time(row.startedAt ?? row.at) }}</time>
                        </div>
                      </header>
                      <div class="trace-pair">
                        <section class="trace-panel">
                          <h3>{{ row.submittedAt === undefined ? '请求准备' : '发给 AI' }}</h3>
                          <p v-if="row.submittedAt === undefined" class="trace-muted">
                            本次未记录请求发出。
                          </p>
                          <p
                            v-else-if="traceInputPreview(row.messages)"
                            class="trace-input-preview"
                          >
                            <span>最后一条输入</span>
                            {{ traceInputPreview(row.messages) }}
                          </p>
                          <details v-if="row.messages" open>
                            <summary>
                              {{ row.submittedAt === undefined ? '查看准备内容' : '查看请求正文' }}
                            </summary>
                            <pre class="trace-request" tabindex="0">{{ row.messages }}</pre>
                          </details>
                        </section>
                        <section class="trace-panel trace-panel--reply">
                          <h3>
                            {{
                              row.purpose === 'compression'
                                ? '摘要结果'
                                : row.submittedAt === undefined
                                  ? '本次回复'
                                  : 'AI 返回'
                            }}
                          </h3>
                          <p v-if="row.reply" class="trace-reply">{{ row.reply }}</p>
                          <p v-else-if="!row.error" class="trace-muted">
                            {{
                              row.completedAt === undefined && row.submittedAt !== undefined
                                ? '正在等待 AI 回复…'
                                : '暂无返回内容'
                            }}
                          </p>
                          <p v-if="row.error" class="trace-error">{{ row.error }}</p>
                        </section>
                      </div>
                      <details class="trace-technical">
                        <summary>调试详情</summary>
                        <p class="trace-timing">
                          {{ row.model }} ·
                          {{
                            row.submittedAt !== undefined
                              ? '模型请求已提交'
                              : row.error
                                ? '模型请求未提交'
                                : '模型请求尚未提交'
                          }}
                          <template v-if="row.durationMs !== undefined">
                            · {{ row.purpose === 'compression' ? '摘要耗时' : 'AI 回复耗时' }}：{{
                              duration(row.durationMs)
                            }}
                          </template>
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
                          <summary>
                            压缩摘要（保留 {{ row.compression.keptMessages }} 条最近原始消息）
                          </summary>
                          <pre>{{ row.compression.summary }}</pre>
                          <p v-if="row.compression.clipped">
                            模型摘要超过预算，已收紧摘要；可能有信息遗漏，请核对。
                          </p>
                        </details>
                        <details v-for="round in row.productRounds" :key="round.round">
                          <summary>
                            商品工具第 {{ round.round }} 轮 ·
                            {{ round.submittedAt ? '已提交' : '未提交' }}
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
                              <span v-if="material.snapshot"
                                >v{{ material.snapshot.revision }}</span
                              >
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
                          <summary>原始对话（含时间）</summary>
                          <pre>{{ row.thread }}</pre>
                        </details>
                      </details>
                    </article>
                    <p v-if="!logTrace(logRow)">当前记录没有可查看的 AI 请求与回复。</p>
                  </div>
                </article>
              </div>
            </section>
          </div>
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
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px 14px;
  padding: 6px 12px;
  background: #edf4fd;
  border-bottom: 1px solid #ccdcf4;
}
.logs-header h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
  white-space: nowrap;
}
.logs-header-actions {
  display: flex;
  grid-column: 3;
  justify-self: end;
  gap: 8px;
}
.logs-header-actions .el-button {
  margin: 0;
  white-space: nowrap;
}
.logs-body {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 10px;
  padding: 4px 12px 0;
}
.logs-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}
.logs-toolbar .el-select {
  width: min(132px, 100%);
}
.logs-toolbar .log-kind-filter {
  width: min(112px, 100%);
}
.logs-toolbar .logs-search {
  flex: 1 1 min(210px, 100%);
  max-width: 275px;
  min-width: 0;
}
.logs-toolbar .el-checkbox {
  margin-right: 0;
}
@media (max-width: 820px) {
  .logs-header {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .logs-header-actions {
    grid-column: 2;
    grid-row: 1;
  }
  .logs-toolbar {
    grid-column: 1 / -1;
    grid-row: 2;
  }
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
.console-actions {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-left: auto;
}
.console-actions .el-button {
  margin: 0;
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
  margin-left: auto;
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
.message-detail > pre {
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
.trace-card {
  padding: 12px;
  margin: 8px 0 10px;
  color: #21344b;
}
.trace-meta {
  align-items: center;
  gap: 6px 12px;
  margin-bottom: 10px;
}
.trace-meta > div {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.trace-meta time,
.trace-muted {
  color: #566781;
}
.trace-meta .trace-status,
.trace-meta .trace-kind {
  padding: 2px 7px;
  border-radius: 5px;
  background: #edf3fd;
  color: #345784;
  font-size: 12px;
}
.trace-meta .trace-status--error,
.trace-error {
  color: #9b2a30;
}
.trace-meta .trace-status--error {
  background: #fff0ef;
}
.trace-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.trace-panel {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid #e2eaf3;
  border-radius: 8px;
  background: #f7f9fc;
}
.trace-panel--reply {
  background: #f1f7ff;
}
.trace-panel h3 {
  margin: 0 0 5px;
  font-size: 13px;
  font-weight: 650;
}
.trace-panel p {
  margin: 0;
  overflow-wrap: anywhere;
}
.trace-input-preview {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.trace-input-preview span {
  margin-right: 6px;
  color: #566781;
  font-size: 12px;
}
.trace-reply {
  white-space: pre-wrap;
}
.trace-card summary {
  padding: 5px 0;
  font-size: 13px;
}
.trace-request {
  max-height: 240px;
  margin: 0;
  overflow: auto;
  border: 1px solid #e2eaf3;
  background: #fff;
}
.trace-technical {
  margin-top: 6px;
}
@media (max-width: 680px) {
  .trace-pair {
    grid-template-columns: minmax(0, 1fr);
  }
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
