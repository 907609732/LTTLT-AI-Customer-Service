import type { KnowledgeRepository } from './knowledge/repository'
import type { KnowledgeEntry, KnowledgeScope } from '../src/shared/contracts/knowledge'
import {
  editableTurn,
  turnKey,
  turnQuestion,
  turnChangeSchema,
  type TurnEntry,
  type TurnMessage,
  type TurnView,
  type SavedTurnKnowledge,
} from '../src/shared/contracts/qc-turns'
type State = 'edited' | 'saved'
const metadataKey = (store: string) => 'qc-turn-index-v1:' + JSON.stringify(store)
const recordKey = (store: string, id: string) => 'qc-turn-record-v1:' + JSON.stringify([store, id])

export class QcTurnRepository {
  constructor(private repo: KnowledgeRepository) {}
  private read(store: string, id: string): Record<string, TurnEntry> {
    return JSON.parse(this.repo.getMetadata(recordKey(store, id)) || '{}')
  }
  summaries(store: string): Map<string, State | null> {
    return new Map(JSON.parse(this.repo.getMetadata(metadataKey(store)) || '[]'))
  }
  clear(store: string) {
    this.repo.transaction(() => {
      for (const id of this.summaries(store).keys())
        this.repo.setMetadata(recordKey(store, id), '{}')
      this.repo.setMetadata(metadataKey(store), '[]')
    })
  }
  private products(store: string) {
    return this.repo
      .listBindings()
      .filter((b) => b.storeId === store && b.active && !b.skuId)
      .map((b) => ({ id: b.id, title: b.title || b.productId, productId: b.productId }))
  }
  details(store: string, id: string): TurnView {
    const turns = this.read(store, id)
    for (const t of Object.values(turns))
      for (const s of t.saves) {
        const e = this.repo.getEntry(s.entryId)
        s.removed = !e || e.status === 'withdrawn'
      }
    return { turns, products: this.products(store) }
  }
  change(
    store: string,
    id: string,
    messages: TurnMessage[],
    input: unknown,
    catalog: Map<string, string> = new Map(),
  ) {
    const change = turnChangeSchema.parse(input)
    const sorted = [...messages].sort((a, b) => a.ts - b.ts)
    const matching = sorted.filter((m) => turnKey(m) === change.key)
    const reply = matching[0]
    if (matching.length !== 1 || !editableTurn(reply) || reply.content !== change.original)
      throw Error('原对话已变化，请刷新')
    return this.repo.transaction(() => {
      const turns = this.read(store, id)
      const turn = (turns[change.key] ||= { revision: 0, saves: [] })
      if (turn.revision !== change.revision) throw Error('该回复已更新，请刷新后重试')
      const op = change.operation
      if (op.kind === 'restore') delete turn.edit
      else if (op.kind === 'edit') {
        if (op.answer === reply.content.trim()) delete turn.edit
        else turn.edit = op.answer
      } else {
        const question = turnQuestion(sorted, reply)
        if (!question) throw Error('缺少对应的买家提问')
        const answer = (turn.edit || reply.content).trim()
        const products = new Map(this.products(store).map((b) => [b.id, b.title]))
        const scopes: { scope: KnowledgeScope; label: string }[] = []
        if (op.scope === 'store')
          scopes.push({ scope: { kind: 'store', storeId: store }, label: '本店通用' })
        else
          for (const bindingId of new Set(op.bindings)) {
            const label = products.get(bindingId)
            if (!label) throw Error('商品已变化，请重新选择')
            scopes.push({ scope: { kind: 'binding', bindingId }, label })
          }
        if (op.scope === 'products')
          for (const productId of new Set(op.catalogProductIds)) {
            const label = catalog.get(productId)
            if (!label) throw Error('商品已不在本店目录，请刷新')
            const matches = this.repo
              .listBindings()
              .filter((b) => b.storeId === store && b.productId === productId && !b.skuId)
            if (matches.some((b) => !b.active) && !matches.some((b) => b.active))
              throw Error('该商品知识已停用，请先重新采集')
            const existing = matches.filter((b) => b.active)
            if (existing.length > 1) throw Error('该商品有多个知识绑定，请在知识库中确认')
            const binding =
              existing[0] ||
              this.repo.bindProduct({
                storeId: store,
                productId,
                title: label,
                canonicalId: this.repo.saveCanonical({ title: label }).id,
              })
            if (!scopes.some((s) => s.scope.kind === 'binding' && s.scope.bindingId === binding.id))
              scopes.push({ scope: { kind: 'binding', bindingId: binding.id }, label })
          }
        if (!scopes.length) throw Error('请选择商品')
        for (const { scope, label } of scopes) {
          const saved = this.saveKnowledge(scope, op.question, answer)
          turn.saves.push({ ...saved, label, question: op.question, answer, at: Date.now() })
        }
      }
      turn.revision++
      this.repo.setMetadata(recordKey(store, id), JSON.stringify(turns))
      const rows = Object.values(turns)
      const states = this.summaries(store)
      states.set(
        id,
        rows.some((t) => t.saves.length) ? 'saved' : rows.some((t) => t.edit) ? 'edited' : null,
      )
      this.repo.setMetadata(metadataKey(store), JSON.stringify([...states]))
    })
  }
  private saveKnowledge(scope: KnowledgeScope, question: string, answer: string) {
    const entries = this.repo
      .rows<KnowledgeEntry>('entries')
      .filter(
        (e) => e.status !== 'withdrawn' && JSON.stringify(e.draft.scope) === JSON.stringify(scope),
      )
    const exact = entries.filter((e) => [e.draft.question, ...e.draft.keywords].includes(question))
    if (exact.length > 1) throw Error('有多条同名知识，请在知识库中确认')
    const editable = (e: KnowledgeEntry) =>
      e.status === 'approved' &&
      e.draft.field === 'fact' &&
      e.draft.origin === 'manual' &&
      !e.draft.sourceRefs.length &&
      !e.draft.modelEvidence
    const same = entries.filter((e) => editable(e) && e.draft.answer === answer)
    const old =
      exact[0] ||
      (same.length === 1 && same[0].draft.keywords.length < 100 && question.length <= 200
        ? same[0]
        : undefined)
    if (old && !editable(old)) throw Error('已有知识需要在知识库中审核')
    if (exact.length && old?.draft.answer === answer)
      return { entryId: old.id, revision: old.revision, outcome: '已存在' as const }
    const alias = Boolean(old && !exact.length)
    const draft = this.repo.saveDraft({
      ...(old ? { id: old.id, expectedRevision: old.revision } : {}),
      scope,
      question: old?.draft.question ?? question,
      answer,
      keywords: alias && old ? [...old.draft.keywords, question] : old?.draft.keywords || [],
      origin: 'manual',
      field: 'fact',
      sourceRefs: [],
    })
    this.repo.publishReviewed(
      { entryId: draft.id, expectedDraftRevision: draft.revision, expectedSourceRevisions: {} },
      'manual-correction',
    )
    const outcome: SavedTurnKnowledge['outcome'] = alias ? '新增问法' : old ? '更新' : '新增'
    return { entryId: draft.id, revision: draft.revision, outcome }
  }
}
