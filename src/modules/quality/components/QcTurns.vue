<script setup lang="ts">
import { ref, onMounted, computed, nextTick, watch } from 'vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import type { QualityRecord } from '@/shared/contracts/backend'
import {
  editableTurn,
  turnKey,
  turnQuestion,
  type TurnView,
  type TurnMessage,
  type turnChangeSchema,
} from '@/shared/contracts/qc-turns'
import type { z } from 'zod'
import IconEditPen from '@/UI/icons/IconEditPen.vue'
import IconDocument from '@/UI/icons/IconDocument.vue'
import { Goods, Link } from '@element-plus/icons-vue'
import { describeMessageLink, messageLinkPreview } from '@/shared/ui/message-link'
import QcReplyEvidence from './QcReplyEvidence.vue'
import QcSaveAnswerDialog from './QcSaveAnswerDialog.vue'
const props = defineProps<{
  record: QualityRecord
  messages: TurnMessage[]
  catalog?: { productId?: string; title?: string; imageUrl?: string }[]
}>()
const emit = defineEmits<{ editing: [active: boolean] }>()
const runtime = useRuntimeStore(),
  view = ref<TurnView>({ turns: {}, products: [] })
const options = computed(() => {
  const catalog = props.catalog ?? []
  const bound = new Set(view.value.products.map((item) => item.productId))
  const images = new Map(catalog.map((item) => [item.productId, item.imageUrl]))
  return [
    ...view.value.products.map((item) => ({
      value: 'binding:' + item.id,
      title: item.title,
      subtitle: item.productId,
      imageUrl: images.get(item.productId),
    })),
    ...catalog
      .filter((item) => item.productId && !bound.has(item.productId))
      .map((item) => ({
        value: 'catalog:' + item.productId,
        title: item.title || item.productId!,
        subtitle: item.productId,
        imageUrl: item.imageUrl,
      })),
  ]
})
const active = ref(''),
  answer = ref(''),
  rewriteInput = ref<HTMLTextAreaElement[]>([]),
  saveTarget = ref<{ message: TurnMessage; question: string; answer: string }>()
const busy = ref(false),
  error = ref(''),
  notice = ref('')
const revision = ref(0)
watch([active, saveTarget], () => emit('editing', Boolean(active.value || saveTarget.value)), {
  flush: 'sync',
})
const entry = (m: TurnMessage) => view.value.turns[turnKey(m)]
const effective = (m: TurnMessage) => entry(m)?.edit || m.content
const transcript = computed(() => {
  const titles = new Map(props.catalog?.map((item) => [item.productId, item.title]))
  return props.messages.map((message) => {
    const text = effective(message)
    const link = describeMessageLink(text)
    const title = link?.productId ? titles.get(link.productId) : undefined
    return { message, text, link, title }
  })
})
function begin(m: TurnMessage) {
  revision.value = entry(m)?.revision || 0
  error.value = ''
  notice.value = ''
}
async function openRewrite(m: TurnMessage) {
  begin(m)
  active.value = turnKey(m)
  answer.value = effective(m)
  await nextTick()
  rewriteInput.value[0]?.focus()
}
function openSave(m: TurnMessage) {
  begin(m)
  saveTarget.value = { message: m, question: turnQuestion(props.messages, m), answer: effective(m) }
}
function cancelEdit() {
  if (busy.value) return
  active.value = ''
  saveTarget.value = undefined
  error.value = ''
}
const canRewrite = (m: TurnMessage) =>
  !busy.value && Boolean(answer.value.trim()) && answer.value.trim() !== effective(m).trim()
async function request(m?: TurnMessage, operation?: z.infer<typeof turnChangeSchema>['operation']) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await runtime.run({
      action: m ? 'qc-change-turn' : 'qc-turn-details',
      storeId: props.record.storeId,
      conversationId: props.record.uid,
      values: {
        id: props.record.id,
        version: props.record.version,
        ...(m
          ? {
              change: {
                key: turnKey(m),
                original: m.content,
                revision:
                  active.value === turnKey(m) || operation?.kind === 'save'
                    ? revision.value
                    : entry(m)?.revision || 0,
                operation,
              },
            }
          : {}),
      },
    })
    if (result.status !== 'ok') throw Error(result.message)
    view.value = result.data as unknown as TurnView
    if (m) {
      active.value = ''
      saveTarget.value = undefined
      notice.value =
        operation?.kind === 'save'
          ? '补充答案已保存，可在记录中查看审核状态'
          : operation?.kind === 'restore'
            ? '已恢复原回复'
            : '改写已保存'
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
onMounted(() => request())
</script>
<template>
  <section class="qc-turns" aria-label="对话内容" :aria-busy="busy">
    <article
      v-for="({ message: m, text, link, title }, index) in transcript"
      :key="turnKey(m) + index"
      :class="'turn-' + m.from"
    >
      <header>
        <b>{{
          m.from === 'buyer'
            ? record.name || record.uid
            : m.from === 'seller'
              ? m.replySource === 'ai'
                ? 'AI 回复'
                : '客服回复'
              : '系统'
        }}</b>
        <time>{{ new Date(m.ts).toLocaleString() }}</time>
      </header>
      <form
        v-if="active === turnKey(m)"
        class="turn-rewrite"
        @submit.prevent="canRewrite(m) && request(m, { kind: 'edit', answer })"
      >
        <textarea
          ref="rewriteInput"
          v-model="answer"
          aria-label="改写回复"
          rows="3"
          maxlength="8000"
          :disabled="busy"
        />
        <div class="turn-rewrite-actions">
          <el-button text :disabled="busy" @click="cancelEdit">取消</el-button>
          <el-button type="primary" native-type="submit" :disabled="!canRewrite(m)" :loading="busy">
            保存改写
          </el-button>
        </div>
      </form>
      <div v-else-if="link" class="turn-bubble turn-link">
        <span class="turn-link-icon" aria-hidden="true">
          <component :is="link.productId ? Goods : Link" />
        </span>
        <div class="turn-link-copy">
          <strong>{{ title || (link.productId ? '商品链接' : '链接') }}</strong>
          <span>{{ link.productId ? '商品编号 ' + link.productId : link.hostname }}</span>
        </div>
      </div>
      <p v-else class="turn-bubble">{{ text }}</p>
      <details v-if="entry(m)?.edit">
        <summary>查看原回复</summary>
        <p>{{ messageLinkPreview(m.content) }}</p>
      </details>
      <QcReplyEvidence v-if="m.from === 'seller'" :evidence="m.qcEvidence" />
      <template v-if="editableTurn(m)">
        <div v-if="active !== turnKey(m)" class="actions">
          <el-button link :icon="IconEditPen" :disabled="busy || !!active" @click="openRewrite(m)">
            改写
          </el-button>
          <el-button
            v-if="entry(m)?.edit"
            text
            :disabled="busy || !!active"
            @click="request(m, { kind: 'restore' })"
            >恢复原回复</el-button
          >
          <el-button
            v-if="turnQuestion(messages, m)"
            link
            type="primary"
            :icon="IconDocument"
            :disabled="busy || !!active"
            @click="openSave(m)"
            >存进知识库</el-button
          >
        </div>
        <details v-if="entry(m)?.saves.length">
          <summary>存入记录（{{ entry(m).saves.length }}）</summary>
          <section v-for="(saved, i) in entry(m).saves" :key="i">
            <b
              >{{ saved.label }} · {{ saved.outcome
              }}{{
                saved.removed
                  ? ' · 已移除'
                  : saved.reviewStatus === 'pending'
                    ? ' · 待审核'
                    : saved.reviewStatus === 'published'
                      ? ' · 已发布'
                      : ' · 已被更新版本替代'
              }}</b
            >
            <time>{{ new Date(saved.at).toLocaleString() }}</time>
            <p>{{ saved.question }}</p>
            <p>{{ saved.answer }}</p>
          </section>
          <el-button text :disabled="busy" @click="request()">刷新记录</el-button>
        </details>
      </template>
    </article>
    <div v-if="error && !saveTarget" role="alert">
      {{ error }} <el-button text @click="request()">刷新</el-button>
    </div>
    <div v-if="notice" role="status">{{ notice }}</div>
    <QcSaveAnswerDialog
      v-if="saveTarget"
      :workspace-id="runtime.snapshot.workspaceId"
      :question="saveTarget.question"
      :answer="saveTarget.answer"
      :options="options"
      :saving="busy"
      :error="error"
      @close="cancelEdit"
      @save="(operation) => saveTarget && request(saveTarget.message, operation)"
    />
  </section>
</template>
<style scoped>
.qc-turns {
  display: flex;
  flex-direction: column;
  gap: clamp(14px, 2.6dvh, 24px);
}
.qc-turns article {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.qc-turns .turn-seller {
  align-items: flex-end;
}
.qc-turns .turn-system {
  align-items: center;
}
.qc-turns .turn-bubble {
  max-width: min(82%, 600px);
  margin: 0;
  padding: 12px 16px;
  border: 1px solid #dfe4ed;
  border-radius: 5px 14px 14px;
  box-shadow: 0 2px 5px #202c380a;
  background: white;
  color: #202c38;
  font-size: 15px;
  line-height: 1.55;
}
.qc-turns .turn-seller .turn-bubble {
  border-color: #cbdcff;
  border-radius: 14px 5px 14px 14px;
  background: #edf3ff;
}
.qc-turns .turn-system .turn-bubble {
  border: 0;
  border-radius: 8px;
  background: #f4f6f9;
  color: #59697a;
}
.turn-link {
  display: flex;
  align-items: center;
  gap: 10px;
}
.turn-link-icon {
  display: grid;
  place-items: center;
  flex: 0 0 34px;
  height: 34px;
  border-radius: 8px;
  color: #315bcc;
  background: #eaf0ff;
}
.turn-link-icon svg {
  width: 18px;
}
.turn-link-copy {
  display: grid;
  gap: 2px;
  overflow-wrap: anywhere;
}
.turn-link-copy span {
  color: #59697a;
  font-size: 12px;
}
.actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 12px;
  padding-inline: 4px;
}
.actions .el-button {
  min-height: 22px;
  height: auto;
  padding: 2px 0;
  font-size: 13px;
  font-weight: 500;
  margin: 0;
}
.actions .el-button :deep(.el-icon + span) {
  margin-left: 5px;
}
.qc-turns header b {
  overflow-wrap: anywhere;
}
.qc-turns header time {
  flex-shrink: 0;
}
.qc-turns header {
  display: flex;
  align-items: center;
  gap: 10px;
}
.qc-turns time {
  color: #697887;
  font-size: 12px;
}
.qc-turns p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 6px 0;
}
.qc-turns summary {
  cursor: pointer;
  color: #385d82;
}
.turn-rewrite {
  display: grid;
  gap: 8px;
  width: min(84%, 560px);
  min-width: 0;
}
.turn-rewrite textarea {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 90px;
  padding: 11px 13px;
  border: 1px solid #9bb0de;
  border-radius: 11px 4px 11px 11px;
  background: #fff;
  color: #202c38;
  font: inherit;
  line-height: 1.55;
  resize: vertical;
}
.turn-rewrite textarea:focus-visible {
  outline: 2px solid #4c72e3;
  outline-offset: 1px;
}
.turn-rewrite-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}
.turn-rewrite-actions .el-button {
  margin: 0;
}
.qc-turns [role='alert'] {
  color: #aa2727;
}
.qc-turns [role='status'] {
  color: #16734e;
}
</style>
