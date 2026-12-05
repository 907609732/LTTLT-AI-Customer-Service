import { setupQuestions } from '../../src/shared/knowledge/setup-questions'
import type { KnowledgeEntry } from '../../src/shared/contracts/knowledge'
import { questionConflictKey } from './conflict-keys'
import type { SetupDraft } from '../../src/modules/shops/setup-rules'
import type { KnowledgeRepository } from './repository'

function policyAnswers(p: SetupDraft | null) {
  const rows = new Map<string, { question: string; keywords: string[]; answer: string }>()
  if (!p) return rows
  const add = (key: string, questions: string[], answer: string) => {
    if (answer.trim())
      rows.set(key, {
        question: questions[0]!,
        keywords: questions.slice(1),
        answer: answer.trim(),
      })
  }
  const yesNo = (enabled: boolean | null, yes: string, no: string) =>
    enabled === null ? '' : enabled ? yes : no
  add(
    'origin',
    setupQuestions.origin,
    p.origins.length ? '从' + p.origins.join('、') + '发货。' : '',
  )
  add(
    'carrier',
    setupQuestions.carrier,
    p.carriers.length ? '常用快递有' + p.carriers.join('、') + '。' : '',
  )
  add(
    'courier',
    setupQuestions.courier,
    yesNo(p.designatedCourier, '支持指定快递。', '暂不支持指定快递。'),
  )
  add(
    'dispatch',
    setupQuestions.dispatch,
    [p.dispatchTime, p.shippingNotes].filter(Boolean).join('。'),
  )
  const payer = { merchant: '商家承担', buyer: '买家承担', negotiate: '双方协商', '': '' }[
    p.insuranceExcessPayer
  ]
  add(
    'insurance',
    setupQuestions.insurance,
    yesNo(
      p.freightInsurance,
      ['提供运费险。', payer && '超额部分由' + payer + '。', p.insuranceNotes]
        .filter(Boolean)
        .join(''),
      '暂不提供运费险。',
    ),
  )
  add(
    'exchange',
    setupQuestions.exchange,
    yesNo(p.exchangeSupported, '支持换货。' + p.exchangePolicy, '暂不支持换货。'),
  )
  add(
    'return',
    setupQuestions.return,
    yesNo(p.returnSupported, '支持退货。' + p.returnPolicy, '暂不支持退货。'),
  )
  add(
    'cashback',
    setupQuestions.cashback,
    yesNo(
      p.cashbackSupported,
      '返现金额：' + p.cashbackAmount + ' 元。' + p.cashbackProcess,
      '暂不提供返现。',
    ),
  )
  add(
    'compensation',
    setupQuestions.compensation,
    yesNo(
      p.compensationSupported,
      '支持小额补偿，上限 ' + p.compensationLimit + ' 元。' + p.compensationPolicy,
      '暂不提供小额补偿。',
    ),
  )
  add('warranty', setupQuestions.warranty, p.warrantyPolicy)
  return rows
}

export function syncShopPolicyAnswers(
  repo: KnowledgeRepository,
  storeId: string,
  policy: SetupDraft | null,
) {
  if (repo.readOnly) return false
  const key = 'shop-policy-faq-v1:' + storeId
  const previous: Record<string, { id: string; signature: string }> = JSON.parse(
    repo.getMetadata(key) || '{}',
  )
  const rows = policyAnswers(policy)
  const topics = new Set([...Object.keys(previous), ...rows.keys()])
  const trackedIds = new Set(Object.values(previous).map(({ id }) => id))
  const owns = (version: KnowledgeEntry['draft']) =>
    version.scope.kind === 'store' && version.scope.storeId === storeId
  const entries = repo.rows<KnowledgeEntry>('entries')
  const movedDrafts = entries.filter(
    (entry) =>
      entry.status === 'draft' &&
      owns(entry.draft) &&
      entry.draft.origin !== 'setup' &&
      entry.approved?.origin === 'setup' &&
      entry.approved.scope.kind === 'store' &&
      !owns(entry.approved),
  )
  // A store-only restore can assign a new entry ID. An edited policy retains
  // the generated topic's conflict key even when its display question changes.
  const edited = new Map(
    entries
      .filter(
        (entry) =>
          owns(entry.draft) &&
          entry.approved &&
          owns(entry.approved) &&
          repo.isEditedSetupAnswer(entry),
      )
      .map((entry) => [entry.id, entry]),
  )
  let relinked = false
  for (const [topic, item] of rows) {
    const prior = previous[topic]
    if (prior && edited.has(prior.id)) continue
    const restored = [...edited.values()].find(
      (entry) => entry.approved?.conflictKey === questionConflictKey(item.question),
    )
    if (restored) {
      previous[topic] = { id: restored.id, signature: JSON.stringify(item) }
      if (prior) trackedIds.delete(prior.id)
      trackedIds.add(restored.id)
      relinked = true
    }
  }
  const orphaned = entries.filter(
    (entry) =>
      entry.status !== 'withdrawn' &&
      !trackedIds.has(entry.id) &&
      owns(entry.draft) &&
      (!entry.approved || owns(entry.approved)) &&
      (entry.draft.origin === 'setup' || entry.approved?.origin === 'setup'),
  )
  const changed = [...topics].flatMap<{
    topic: string
    own: KnowledgeEntry | null
    item: ReturnType<typeof rows.get>
  }>((topic) => {
    const item = rows.get(topic)
    const prior = previous[topic]
    const entry = prior && repo.getEntry(prior.id)
    const own =
      entry && owns(entry.draft) && (!entry.approved || owns(entry.approved)) ? entry : null
    if (item && own && edited.has(own.id))
      return own.approved?.answer === item.answer && prior?.signature === JSON.stringify(item)
        ? []
        : [{ topic, own, item }]
    if (!item)
      return prior?.signature || (own && own.status !== 'withdrawn') ? [{ topic, own, item }] : []
    const approved = own?.approved
    const current =
      own?.status === 'approved' &&
      approved &&
      approved.revision === own.draft.revision &&
      owns(approved) &&
      approved.origin === 'setup' &&
      approved.question === item.question &&
      approved.answer === item.answer &&
      JSON.stringify(approved.keywords) === JSON.stringify(item.keywords) &&
      approved.conflictKey === questionConflictKey(item.question) &&
      approved.field === 'fact' &&
      approved.expiresAt === null &&
      !approved.sourceRefs.length &&
      !approved.answerImageIds?.length &&
      !approved.category &&
      approved.matchEnabled !== false
    return current && prior?.signature === JSON.stringify(item) ? [] : [{ topic, own, item }]
  })
  if (!relinked && !changed.length && !orphaned.length && !movedDrafts.length) return false
  repo.transaction(() => {
    for (const entry of movedDrafts) repo.preserveLegacyPolicyDraft(entry.id, storeId)
    // Store-only backup restore can re-key generated entries. Retire superseded copies
    // while keeping their history and regenerate the active answer from current settings.
    for (const entry of orphaned) repo.withdraw(entry.id, entry.revision)
    for (const { topic, own, item } of changed) {
      if (!item) {
        if (own && own.status !== 'withdrawn') repo.withdraw(own.id, own.revision)
        if (previous[topic]) previous[topic].signature = ''
        continue
      }
      const previousEdit = own?.status === 'withdrawn' ? repo.previousPolicyEdit(own.id) : null
      const custom =
        own && edited.has(own.id)
          ? own.approved
          : previousEdit?.origin === 'setup' &&
              owns(previousEdit) &&
              previousEdit.conflictKey === questionConflictKey(item.question)
            ? previousEdit
            : null
      const draft = repo.saveDraft({
        ...(own ? { id: own.id, expectedRevision: own.revision } : {}),
        scope: { kind: 'store', storeId },
        ...item,
        origin: 'setup',
        conflictKey: questionConflictKey(item.question),
        question: custom?.question ?? item.question,
        keywords: custom?.keywords ?? item.keywords,
        matchEnabled: custom?.matchEnabled ?? true,
        category: custom?.category ?? '',
        answerImageIds: custom?.answerImageIds ?? [],
      })
      repo.publishReviewed(
        { entryId: draft.id, expectedDraftRevision: draft.revision, expectedSourceRevisions: {} },
        custom ? 'shop-policy-edit' : 'shop-policy',
      )
      previous[topic] = { id: draft.id, signature: JSON.stringify(item) }
    }
    repo.setMetadata(key, JSON.stringify(previous))
  })
  return true
}
