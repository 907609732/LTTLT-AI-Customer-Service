import { ref } from 'vue'
import { createKnowledgeClient } from './manager-service'
import {
  setupQuestions,
  setupTopics,
  setupTopicFor,
  type SetupTopic,
} from '@/shared/knowledge/setup-questions'
import { setupAnswerEditSchema, type KnowledgeEntry } from '@/shared/contracts/knowledge'

function fields(topic: SetupTopic, entry?: KnowledgeEntry) {
  const item = entry?.approved
  return {
    question: item?.question ?? setupQuestions[topic][0]!,
    keywords: (item?.keywords ?? setupQuestions[topic].slice(1)).join('\n'),
    category: item?.category ?? '',
    matchEnabled: item?.matchEnabled !== false,
    answerImageIds: [...(item?.answerImageIds ?? [])],
  }
}
export type SetupFaqFields = ReturnType<typeof fields>
const faqInputSchema = setupAnswerEditSchema.omit({
  entryId: true,
  storeId: true,
  expectedRevision: true,
})
type Row = { entryId?: string; baseline: SetupFaqFields; draft: SetupFaqFields }
type Rows = Partial<Record<SetupTopic, Row>>
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const copy = (data: SetupFaqFields) => ({ ...data, answerImageIds: [...data.answerImageIds] })

export function parseSetupFaqKeywords(value: string) {
  const keywords = value
    .split(/\r?\n/)
    .map((keyword) => keyword.trim())
    .filter(Boolean)
  return [...new Set(keywords)]
}

/** The published FAQ owns its matching data; the setup guide only stages edits. */
export function createSetupFaqDrafts(
  clientFor: (
    workspace: string,
  ) => Pick<
    ReturnType<typeof createKnowledgeClient>,
    'general' | 'command'
  > = createKnowledgeClient,
) {
  const rows = ref<Rows>({})
  const loaded = ref(false)
  const conflict = ref<{ topic: SetupTopic; latest: Row }>()
  const loading = ref(false)
  const error = ref('')
  let generation = 0
  function reset(pending: Rows = {}) {
    generation++
    loaded.value = false
    conflict.value = undefined
    rows.value = pending
    loading.value = false
    error.value = ''
  }
  function pending() {
    return Object.fromEntries(
      Object.entries(rows.value).filter(([, row]) => !same(row.draft, row.baseline)),
    ) as Rows
  }
  async function entries(workspace: string, storeId: string) {
    const client = clientFor(workspace)
    const page = await client.general({ storeId, limit: 100 }, 'setup')
    const indexed: Partial<Record<SetupTopic, KnowledgeEntry>> = {}
    for (const entry of page.items) {
      const value = entry.approved
      const topic = value && setupTopicFor(value.conflictKey)
      if (topic && value?.scope.kind === 'store' && value.scope.storeId === storeId)
        indexed[topic] = entry
    }
    return { client, indexed }
  }
  async function load(workspace: string, storeId: string) {
    const lease = ++generation
    loading.value = true
    error.value = ''
    try {
      const { indexed } = await entries(workspace, storeId)
      if (lease !== generation) return
      const edited = pending()
      const next: Rows = {}
      for (const topic of setupTopics) {
        const baseline = fields(topic, indexed[topic])
        next[topic] = edited[topic] ?? {
          entryId: indexed[topic]?.id,
          baseline,
          draft: copy(baseline),
        }
      }
      rows.value = next
      loaded.value = true
    } catch (e) {
      if (lease === generation) error.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (lease === generation) loading.value = false
    }
  }
  function validate(topic: SetupTopic) {
    const draft = rows.value[topic]?.draft
    if (!draft?.question.trim()) throw Error('请填写问题')
    const data = { ...draft, keywords: parseSetupFaqKeywords(draft.keywords) }
    const result = faqInputSchema.safeParse(data)
    if (!result.success) throw Error('请核对问题、相似问法和回答图片')
    return result.data
  }
  async function save(
    workspace: string,
    storeId: string,
    assertCurrent: () => void,
    only?: SetupTopic,
  ) {
    const edits = pending()
    if (only ? !edits[only] : !Object.keys(edits).length) return
    // Refresh after the policy write, which can create entries or advance their revisions.
    const { client, indexed } = await entries(workspace, storeId)
    for (const topic of setupTopics) {
      assertCurrent()
      const row = edits[topic]
      if (!row || (only && only !== topic)) continue
      const entry = indexed[topic]
      const current = fields(topic, entry)
      if (
        !entry ||
        (row.entryId && entry.id !== row.entryId) ||
        (!same(current, row.baseline) && !same(current, row.draft))
      ) {
        conflict.value = {
          topic,
          latest: { entryId: entry?.id, baseline: current, draft: copy(current) },
        }
        throw Error('「' + setupQuestions[topic][0] + '」已变化，请载入本项最新问答后再编辑')
      }
      if (!same(current, row.draft)) {
        const keywords = parseSetupFaqKeywords(row.draft.keywords)
        const result = setupAnswerEditSchema.safeParse({
          ...row.draft,
          keywords,
          entryId: entry.id,
          storeId,
          expectedRevision: entry.revision,
        })
        if (!result.success) {
          if (!row.draft.question.trim())
            throw Error('请填写「' + setupQuestions[topic][0] + '」的问题')
          throw Error(
            '请核对「' +
              setupQuestions[topic][0] +
              '」的问答设置。相似问法最多100种，每种最多200字。',
          )
        }
        await client.command({ type: 'edit-setup-answer', edit: result.data })
        assertCurrent()
        row.draft.keywords = keywords.join('\n')
        row.draft.question = result.data.question
        row.draft.category = result.data.category ?? ''
      }
      row.entryId = entry.id
      row.baseline = copy(row.draft)
    }
  }
  function acceptLatest() {
    const value = conflict.value
    if (value) rows.value[value.topic] = value.latest
    conflict.value = undefined
  }
  function clearWarranty() {
    const baseline = fields('warranty')
    rows.value.warranty = { baseline, draft: copy(baseline) }
    if (conflict.value?.topic === 'warranty') conflict.value = undefined
  }
  return {
    rows,
    loaded,
    loading,
    error,
    conflict,
    validate,
    acceptLatest,
    clearWarranty,
    reset,
    pending,
    load,
    save,
  }
}
