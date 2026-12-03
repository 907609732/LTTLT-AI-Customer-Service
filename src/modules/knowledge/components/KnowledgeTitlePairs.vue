<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import type { KnowledgeProductCard } from '@/shared/contracts/knowledge'
import type { TitlePairInput } from '@/shared/contracts/knowledge-client'
import { tokenizeKnowledge } from '@/shared/knowledge-title-words'
import type { createKnowledgeClient } from '../manager-service'
import KnowledgeProductImage from './KnowledgeProductImage.vue'

const props = defineProps<{
  storeId: string
  stores: { id: string; storeName: string }[]
  client: () => Pick<ReturnType<typeof createKnowledgeClient>, 'query' | 'associateTitlePairs'>
  loadAsset: (id: string) => Promise<string>
}>()
const emit = defineEmits<{ close: []; linked: [] }>()
const modal = ref<HTMLDialogElement>()
const shops = computed(() => props.stores.filter((s) => s.id !== props.storeId))
const other = ref(''),
  pending = ref(false),
  saving = ref(false),
  error = ref('')
type Pair = { left: KnowledgeProductCard; right: KnowledgeProductCard }
const rows = ref<Pair[]>([]),
  selected = ref<string[]>([]),
  unmatched = ref(0)
let ticket = 0
const title = (card: KnowledgeProductCard) =>
  card.displayTitle || card.binding.title || card.canonical.title
const picture = (card: KnowledgeProductCard) =>
  card.imageAssetIds?.[0] || card.sourceSummary.thumbnailAssetId || ''
function reset() {
  ticket++
  rows.value = []
  selected.value = []
  error.value = ''
  other.value = ''
  pending.value = false
}
async function choose(id: string) {
  reset()
  other.value = id
  const request = ticket
  pending.value = true
  try {
    const service = props.client()
    async function read(storeId: string) {
      const cards: KnowledgeProductCard[] = []
      while (request === ticket) {
        const page = await service.query({
          type: 'products',
          page: { storeId, offset: cards.length, limit: 100 },
        })
        cards.push(...page.items)
        if (cards.length >= page.total) break
        if (!page.items.length) throw Error('商品列表已变化，请重新加载')
      }
      return cards
    }
    const [left, right] = await Promise.all([read(props.storeId), read(id)])
    if (request !== ticket) return
    const candidates = right.map((card) => ({
      card,
      words: new Set(tokenizeKnowledge(title(card))),
    }))
    let missing = 0
    const matches: Pair[] = []
    for (const card of left) {
      if (right.some((r) => r.canonical.id === card.canonical.id)) continue
      const words = new Set(tokenizeKnowledge(title(card)))
      let best: KnowledgeProductCard | undefined,
        score = 0,
        tied = false
      for (const candidate of candidates) {
        const overlap = [...candidate.words].filter((w) => words.has(w)).length
        const similarity = overlap / Math.max(candidate.words.size, words.size, 1)
        if (similarity < 0.5) continue
        if (similarity > score) {
          best = candidate.card
          score = similarity
          tied = false
        } else if (similarity === score) tied = true
      }
      if (best && !tied) matches.push({ left: card, right: best })
      else missing++
    }
    rows.value = matches
    unmatched.value = missing
  } catch (e) {
    if (request === ticket) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (request === ticket) pending.value = false
  }
}
async function link() {
  if (saving.value || !selected.value.length) return
  const service = props.client(),
    request = ticket
  saving.value = true
  error.value = ''
  try {
    const pairs: TitlePairInput[] = []
    for (const row of rows.value.filter((r) => selected.value.includes(r.left.binding.id))) {
      const { binding } = row.left
      const detail = await service.query({
        type: 'detail',
        canonicalId: binding.canonicalId,
        storeId: props.storeId,
      })
      const family = detail.bindings.filter(
        (b) => b.storeId === props.storeId && b.productId === binding.productId,
      )
      if (!family.some((b) => b.id === binding.id && b.revision === binding.revision))
        throw Error('商品已变化，请重新匹配')
      pairs.push({
        rootBindingId: binding.id,
        canonicalId: row.right.canonical.id,
        expectedCanonicalRevision: row.right.canonical.revision,
        targetBindingId: row.right.binding.id,
        targetBindingRevision: row.right.binding.revision,
        bindings: family.map((b) => ({ id: b.id, expectedRevision: b.revision })),
      })
    }
    if (ticket !== request) return
    await service.associateTitlePairs(props.storeId, other.value, pairs)
    if (ticket === request) emit('linked')
  } catch (e) {
    if (ticket === request) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}
onMounted(() => {
  modal.value?.showModal?.()
  if (shops.value.length === 1) void choose(shops.value[0]!.id)
})
onBeforeUnmount(() => {
  ticket++
})
</script>
<template>
  <dialog
    ref="modal"
    class="pair-dialog"
    aria-labelledby="pair-heading"
    @cancel.prevent="!saving && emit('close')"
  >
    <header>
      <h2 id="pair-heading">按标题批量关联</h2>
      <button aria-label="关闭" :disabled="saving" @click="emit('close')">×</button>
    </header>
    <main>
      <template v-if="!other"
        ><h3>选择要关联的店铺</h3>
        <button v-for="shop in shops" :key="shop.id" class="shop" @click="choose(shop.id)">
          {{ shop.storeName }} ›
        </button>
        <p v-if="!shops.length">暂无其他店铺可关联</p></template
      >
      <template v-else>
        <div class="tools">
          <button :disabled="saving" @click="reset">‹ 换一家店</button
          ><b>{{ shops.find((s) => s.id === other)?.storeName }}</b
          ><span>已选 {{ selected.length }}/{{ rows.length }}</span
          ><button
            class="all"
            :disabled="saving || !rows.length"
            @click="
              selected = selected.length === rows.length ? [] : rows.map((r) => r.left.binding.id)
            "
          >
            {{ rows.length && selected.length === rows.length ? '取消全选' : '全选' }}
          </button>
        </div>
        <p v-if="pending" role="status">正在匹配商品…</p>
        <template v-else>
          <div v-if="rows.length" class="titles">
            <b>这家店</b><b>{{ shops.find((s) => s.id === other)?.storeName }}</b>
          </div>
          <label v-for="row in rows" :key="row.left.binding.id" class="pair">
            <input
              v-model="selected"
              type="checkbox"
              :value="row.left.binding.id"
              :disabled="saving"
            />
            <span class="product"
              ><KnowledgeProductImage
                :asset-id="picture(row.left)"
                :load-asset="loadAsset"
                alt=""
              />{{ title(row.left) }}</span
            ><i aria-hidden="true">⇄</i>
            <span class="product"
              ><KnowledgeProductImage
                :asset-id="picture(row.right)"
                :load-asset="loadAsset"
                alt=""
              />{{ title(row.right) }}</span
            ><small>标题相近</small>
            <span
              v-if="row.left.sharedAcrossStores || row.right.sharedAcrossStores"
              class="group-note"
            >
              {{
                row.left.sharedAcrossStores
                  ? '本店商品已关联其他店铺，勾选后将移入右侧共享组。'
                  : '右侧商品已关联其他店铺，勾选后将加入同一共享组。'
              }}
            </span>
          </label>
          <p v-if="!rows.length && !error">没有可批量关联的商品</p>
          <p v-if="unmatched && !error" class="note">
            另有 {{ unmatched }} 件商品未找到唯一匹配，可在商品的「手动关联与共享设置」中选择。
          </p>
        </template></template
      >
      <p v-if="error" role="alert">
        {{ error }} <button :disabled="saving" @click="choose(other)">重新匹配</button>
      </p>
    </main>
    <footer>
      <span v-if="selected.length">选中的本店商品及其全部 SKU 将加入右侧商品的共享组。</span
      ><button :disabled="saving" @click="emit('close')">取消</button
      ><button class="primary" :disabled="saving || !selected.length" @click="link">
        {{ saving ? '关联中…' : '关联' }}
      </button>
    </footer>
  </dialog>
</template>
<style scoped>
.pair-dialog {
  color: #252a32;
  border: 1px solid #e1dfda;
  padding: 0;
  border-radius: 16px;
  width: min(960px, 94vw);
  max-width: 94vw;
  height: min(740px, 86vh);
  max-height: 90vh;
  box-sizing: border-box;
}
.pair-dialog[open] {
  display: flex;
  flex-direction: column;
}
.pair-dialog::backdrop {
  background: #20202066;
}
header,
footer,
.tools {
  display: flex;
  align-items: center;
  gap: 10px;
}
header,
footer {
  padding: 14px 18px;
}
header {
  border-bottom: 1px solid #e5e5e5;
  justify-content: space-between;
}
header h2 {
  margin: 0;
  font-size: 17px;
}
main {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px;
}
.tools {
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.tools span,
small {
  border-radius: 12px;
  padding: 3px 8px;
  background: #eef3ff;
  color: #3557a0;
}
.tools .all {
  margin-left: auto;
}
.pair,
.titles {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr) 20px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
}
.titles b:first-child {
  grid-column: 2;
}
.titles b:last-child {
  grid-column: 4;
}
.pair {
  margin-bottom: 6px;
  border: 1px solid #dedede;
  border-radius: 9px;
  cursor: pointer;
}
.pair:has(:checked) {
  background: #f5f8ff;
  border-color: #759be5;
}
.product {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-wrap: anywhere;
}
.product :deep(img),
.product :deep(.knowledge-product-image) {
  width: 38px;
  height: 38px;
  object-fit: cover;
  flex: none;
  border-radius: 5px;
}
.group-note {
  grid-column: 2 / -1;
  color: #626975;
  font-size: 13px;
}
.pair i {
  color: #386ae0;
}
small {
  color: #666;
  background: #f2f1ef;
  white-space: nowrap;
}
.note,
footer span {
  color: #677080;
  font-size: 13px;
}
.shop {
  margin: 4px;
}
footer {
  border-top: 1px solid #e5e5e5;
  justify-content: flex-end;
}
footer span {
  margin-right: auto;
}
@media (max-width: 600px) {
  .pair,
  .titles {
    grid-template-columns: 16px minmax(0, 1fr) 12px minmax(0, 1fr);
    gap: 5px;
    padding: 6px;
  }
  .pair small {
    grid-column: 4;
    justify-self: start;
  }
  .product {
    flex-direction: column;
    align-items: start;
  }
}
</style>
