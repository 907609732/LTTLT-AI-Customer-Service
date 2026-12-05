<script setup lang="ts">
import { ref, onMounted, computed } from 'vue'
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
import ProductSelect from '@/shared/ui/ProductSelect.vue'
import QcReplyEvidence from './QcReplyEvidence.vue'
const props = defineProps<{
  record: QualityRecord
  messages: TurnMessage[]
  catalog?: { productId?: string; title?: string; imageUrl?: string }[]
}>()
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
  mode = ref<'edit' | 'save'>('edit'),
  answer = ref(''),
  question = ref('')
const scope = ref<'store' | 'products'>('store'),
  bindings = ref<string[]>([]),
  busy = ref(false),
  error = ref(''),
  notice = ref('')
const revision = ref(0)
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
function open(m: TurnMessage, action: 'edit' | 'save') {
  active.value = turnKey(m)
  mode.value = action
  answer.value = effective(m)
  question.value = turnQuestion(props.messages, m)
  scope.value = 'store'
  bindings.value = []
  revision.value = entry(m)?.revision || 0
  error.value = ''
  notice.value = ''
}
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
                revision: active.value === turnKey(m) ? revision.value : entry(m)?.revision || 0,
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
      <div v-if="link" class="turn-bubble turn-link">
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
        <div class="actions">
          <el-button link :icon="IconEditPen" :disabled="busy" @click="open(m, 'edit')">
            改写
          </el-button>
          <el-button
            v-if="entry(m)?.edit"
            text
            :disabled="busy"
            @click="request(m, { kind: 'restore' })"
            >恢复原回复</el-button
          >
          <el-button
            v-if="turnQuestion(messages, m)"
            link
            type="primary"
            :icon="IconDocument"
            :disabled="busy"
            @click="open(m, 'save')"
            >补充答案</el-button
          >
        </div>
        <div v-if="active === turnKey(m)" class="form">
          <template v-if="mode === 'edit'"
            ><label>改写回复</label
            ><el-input v-model="answer" type="textarea" :rows="3" maxlength="8000" />
            <el-button
              type="primary"
              :disabled="busy || !answer.trim()"
              @click="request(m, { kind: 'edit', answer })"
              >保存改写</el-button
            ></template
          >
          <template v-else
            ><label>买家问法</label><el-input v-model="question" maxlength="1000" />
            <label>标准答案</label>
            <p>{{ effective(m) }}</p>
            <el-radio-group v-model="scope"
              ><el-radio-button value="store">本店通用</el-radio-button
              ><el-radio-button value="products">指定商品</el-radio-button></el-radio-group
            >
            <ProductSelect
              v-if="scope === 'products'"
              v-model="bindings"
              :options="options"
              label="选择一个或多个商品"
              multiple
            />
            <el-button
              type="primary"
              :disabled="busy || !question.trim() || (scope === 'products' && !bindings.length)"
              @click="
                request(m, {
                  kind: 'save',
                  question,
                  scope,
                  bindings: bindings
                    .filter((id) => id.startsWith('binding:'))
                    .map((id) => id.slice(8)),
                  catalogProductIds: bindings
                    .filter((id) => id.startsWith('catalog:'))
                    .map((id) => id.slice(8)),
                })
              "
              >保存草稿</el-button
            ></template
          >
          <el-button :disabled="busy" @click="active = ''">取消</el-button>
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
    <div v-if="error" role="alert">
      {{ error }} <el-button text @click="request()">刷新</el-button>
    </div>
    <div v-if="notice" role="status">{{ notice }}</div>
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
.form {
  display: grid;
  gap: 8px;
  width: min(100%, 580px);
  box-sizing: border-box;
  padding: 12px;
  background: #f6f8fb;
}
.form .el-button {
  margin: 0;
}
.qc-turns [role='alert'] {
  color: #aa2727;
}
.qc-turns [role='status'] {
  color: #16734e;
}
</style>
