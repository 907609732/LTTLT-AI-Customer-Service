import type { KnowledgeRepository } from './knowledge/repository'
import { knowledgeDraftSchema } from '../src/shared/contracts/knowledge'
import { questionConflictKey } from './knowledge/conflict-keys'
import type {
  KnowledgeCommand,
  KnowledgeDraftInput,
  KnowledgeEntry,
  KnowledgeMiss,
  KnowledgeScope,
  KnowledgeVersion,
} from '../src/shared/contracts/knowledge'
import {
  editableTurn,
  turnKey,
  turnQuestion,
  turnChangeSchema,
  type TurnEntry,
  type TurnMessage,
  type TurnView,
  type SavedTurnKnowledge,
  type SaveTurnKnowledge,
} from '../src/shared/contracts/qc-turns'
type State = 'edited' | 'saved'
const metadataKey = (store: string) => 'qc-turn-index-v1:' + JSON.stringify(store)
const recordKey = (store: string, id: string) => 'qc-turn-record-v1:' + JSON.stringify([store, id])

const answerKey = (id: string) => 'question-answer-v1:' + id
type AnswerLink = { missId: string; count: number }
const sameQuestion = (left: string, right: string) =>
  left.normalize('NFKC').trim().replace(/\s+/gu, ' ') ===
  right.normalize('NFKC').trim().replace(/\s+/gu, ' ')

export class QuestionHandling {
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
    const history = new Map<string, Set<number>>()
    for (const t of Object.values(turns))
      for (const s of t.saves) {
        const e = this.repo.getEntry(s.entryId)
        s.removed = !e || e.status === 'withdrawn'
        if (s.removed || !e) continue
        if (!history.has(s.entryId))
          history.set(
            s.entryId,
            new Set(
              this.repo
                .entryVersions(s.entryId)
                .filter((row) => row.reviewed)
                .map((row) => row.version.revision),
            ),
          )
        s.reviewStatus = history.get(s.entryId)?.has(s.revision)
          ? 'published'
          : e.draft.revision === s.revision
            ? 'pending'
            : 'superseded'
      }
    return { turns, products: this.products(store) }
  }
  change(
    store: string,
    id: string,
    messages: TurnMessage[],
    input: unknown,
    catalog: Map<string, string> = new Map(),
    conversationId?: string,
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
        const answer = op.answer ?? (turn.edit || reply.content).trim()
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
          // 质检选择的是发布范围。商品和规格缺口必须从原待学记录明确补答。
          const miss = scope.kind === 'store' && this.repo.findMissForQuestion(scope, question)
          const source =
            miss &&
            sameQuestion(miss.question, question) &&
            conversationId &&
            miss.conversationIds.includes(conversationId)
              ? miss
              : undefined
          const saved = this.saveCorrection(scope, op, answer, source)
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
  private scopeIdentity(scope: KnowledgeScope) {
    if (scope.kind === 'store') return { storeId: scope.storeId, productId: '', skuId: '' }
    if (scope.kind !== 'binding') return
    const binding = this.repo.getBinding(scope.bindingId)
    if (binding?.active)
      return { storeId: binding.storeId, productId: binding.productId, skuId: binding.skuId || '' }
  }

  private matchesMiss(scope: KnowledgeScope, miss: KnowledgeMiss) {
    const identity = this.scopeIdentity(scope)
    return (
      identity?.storeId === miss.storeId &&
      identity.productId === (miss.productId || '') &&
      identity.skuId === (miss.skuId || '')
    )
  }

  private canResolve(miss: KnowledgeMiss) {
    return miss.status === 'open' && (!miss.reason || miss.reason === 'no-eligible-knowledge')
  }

  private answerLinks(entryId: string): AnswerLink[] {
    return JSON.parse(this.repo.getMetadata(answerKey(entryId)) || '[]')
  }

  private linkAnswer(answer: KnowledgeVersion, miss?: KnowledgeMiss) {
    if (!miss || !this.canResolve(miss) || !this.matchesMiss(answer.scope, miss)) return
    const links = this.answerLinks(answer.id).filter((link) => link.missId !== miss.id)
    links.push({ missId: miss.id, count: miss.count })
    this.repo.setMetadata(answerKey(answer.id), JSON.stringify(links.slice(-101)))
  }

  private saveAnswer(draft: KnowledgeDraftInput, miss?: KnowledgeMiss) {
    const saved = this.repo.saveDraft(draft)
    if (!draft.id) this.repo.setMetadata(answerKey(saved.id), '[]')
    this.linkAnswer(saved, miss)
    return saved
  }

  missAnswerBinding(miss: KnowledgeMiss) {
    const matches = miss.productId
      ? this.repo
          .listBindings()
          .filter(
            (binding) =>
              binding.active &&
              binding.storeId === miss.storeId &&
              binding.productId === miss.productId &&
              (binding.skuId || '') === (miss.skuId || ''),
          )
      : []
    return matches.length === 1 ? matches[0] : null
  }

  saveMissAnswer(miss: KnowledgeMiss, draft: KnowledgeDraftInput) {
    if (
      draft.id ||
      draft.origin !== 'manual' ||
      this.scopeIdentity(draft.scope)?.storeId !== miss.storeId
    )
      throw Error('请为当前店铺的待学问题创建新草稿')
    return this.repo.transaction(() => {
      const content = this.answerContent(draft)
      const existing = this.repo
        .rows<KnowledgeEntry>('entries')
        .filter(
          ({ status, draft: other }) =>
            status === 'draft' &&
            this.repo.getMetadata(answerKey(other.id)) !== null &&
            this.answerContent(other) === content,
        )
      if (existing.length === 1) {
        this.linkAnswer(existing[0].draft, miss)
        return existing[0].draft
      }
      return this.saveAnswer(draft, miss)
    })
  }

  private answerContent(draft: KnowledgeDraftInput) {
    // IDs and optimistic revisions are excluded. A reused draft must retain all authored content.
    const value = knowledgeDraftSchema.strip().parse(draft)
    return JSON.stringify([
      value.scope,
      value.question,
      value.answer,
      value.keywords,
      value.field,
      value.origin,
      value.sourceRefs,
      value.modelEvidence ?? null,
      value.conflictKey || questionConflictKey(value.question),
      value.category || '',
      value.expiresAt ?? null,
      value.matchEnabled !== false,
      value.answerImageIds ?? [],
    ])
  }

  updateMiss(missId: string, status: KnowledgeMiss['status']) {
    return this.repo.updateMiss(missId, status)
  }

  publish(command: Extract<KnowledgeCommand, { type: 'publish' }>) {
    return this.repo.transaction(() => {
      const result = this.repo.execute(command)
      const entryId = command.review.entryId
      const links = this.answerLinks(entryId)
      if (!links.length) return result
      const answer = this.repo.getEntry(entryId)?.approved
      if (answer && answer.matchEnabled !== false && answer.field === 'fact')
        for (const link of links) {
          const miss = this.repo.getMiss(link.missId)
          if (
            miss &&
            miss.count === link.count &&
            this.canResolve(miss) &&
            this.matchesMiss(answer.scope, miss) &&
            [answer.question, ...answer.keywords].some((text) => sameQuestion(text, miss.question))
          )
            this.repo.updateMiss(miss.id, 'resolved')
        }
      this.repo.setMetadata(answerKey(entryId), '[]')
      return result
    })
  }

  private saveCorrection(
    scope: KnowledgeScope,
    input: SaveTurnKnowledge,
    answer: string,
    source?: KnowledgeMiss,
  ) {
    const { question, category, keywords, matchEnabled } = input
    const answerImageIds = input.answerImageIds && [...new Set(input.answerImageIds)]
    const entries = this.repo
      .rows<KnowledgeEntry>('entries')
      .filter(
        (e) => e.status !== 'withdrawn' && JSON.stringify(e.draft.scope) === JSON.stringify(scope),
      )
    const exact = entries.filter((e) => [e.draft.question, ...e.draft.keywords].includes(question))
    if (exact.length > 1) throw Error('有多条同名知识，请在知识库中确认')
    const editable = (e: KnowledgeEntry) =>
      (e.status === 'approved' ||
        (e.status === 'draft' &&
          this.repo.getMetadata(answerKey(e.id)) !== null &&
          e.draft.answer === answer)) &&
      e.draft.field === 'fact' &&
      e.draft.origin === 'manual' &&
      !e.draft.sourceRefs.length &&
      !e.draft.modelEvidence
    const metadataMatches = (draft: KnowledgeVersion) =>
      (category === undefined || (draft.category ?? '') === category) &&
      (matchEnabled === undefined || (draft.matchEnabled !== false) === matchEnabled) &&
      (answerImageIds === undefined ||
        JSON.stringify(draft.answerImageIds ?? []) === JSON.stringify(answerImageIds))
    const same = entries.filter(
      (e) => editable(e) && e.draft.answer === answer && metadataMatches(e.draft),
    )
    const old =
      exact[0] ||
      (same.length === 1 && same[0].draft.keywords.length < 100 && question.length <= 200
        ? same[0]
        : undefined)
    if (old && !editable(old)) throw Error('已有知识需要在知识库中审核')
    const alias = Boolean(old && !exact.length)
    const mainQuestion = old?.draft.question ?? question
    const retainedKeywords = old?.draft.keywords ?? []
    const additions = [...(alias ? [question] : []), ...(keywords ?? [])]
    const newKeywords = additions.filter(
      (text, index) =>
        !sameQuestion(text, mainQuestion) &&
        additions.findIndex((candidate) => sameQuestion(candidate, text)) === index &&
        !retainedKeywords.some((retained) => sameQuestion(retained, text)),
    )
    if (
      newKeywords.some((text) =>
        entries.some(
          (e) =>
            e.id !== old?.id &&
            [e.draft.question, ...e.draft.keywords].some((other) => sameQuestion(other, text)),
        ),
      )
    )
      throw Error('相似问题已用于本范围内的其他知识，请在知识库中确认')
    if (retainedKeywords.length + newKeywords.length > 100) throw Error('相似问题最多 100 条')
    if (
      exact.length &&
      old?.draft.answer === answer &&
      metadataMatches(old.draft) &&
      !newKeywords.length
    ) {
      if (old.status === 'draft') this.linkAnswer(old.draft, source)
      return { entryId: old.id, revision: old.revision, outcome: '已存在' as const }
    }
    const draft = this.saveAnswer(
      {
        ...(old ? { id: old.id, expectedRevision: old.revision } : {}),
        scope,
        question: mainQuestion,
        answer,
        keywords: [...retainedKeywords, ...newKeywords],
        category,
        matchEnabled,
        answerImageIds,
        origin: 'manual',
        field: 'fact',
        sourceRefs: [],
      },
      source,
    )
    const outcome: SavedTurnKnowledge['outcome'] = alias ? '新增问法' : old ? '更新' : '新增'
    return { entryId: draft.id, revision: draft.revision, outcome }
  }
}
