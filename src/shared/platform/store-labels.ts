import type { BackendSnapshot } from '../contracts/backend'

export const storeLabelKey: import('vue').InjectionKey<
  (storeId: string, fallback: string) => string
> = Symbol('store-label')

/** Local labels are for the merchant's UI. Platform identity checks use the original name. */
export function withStoreLabels(snapshot: BackendSnapshot): BackendSnapshot {
  const notes = new Map(
    snapshot.stores.filter((s) => s.note?.trim()).map((s) => [s.id, s.note!.trim()]),
  )
  if (!notes.size) return snapshot
  const label = <T extends { storeId: string; storeName: string }>(row: T): T =>
    notes.has(row.storeId) ? { ...row, storeName: notes.get(row.storeId)! } : row
  const context = snapshot.modelIssue?.context
  return {
    ...snapshot,
    stores: snapshot.stores.map((s) =>
      notes.has(s.id) ? { ...s, platformStoreName: s.storeName, storeName: notes.get(s.id)! } : s,
    ),
    quality: snapshot.quality.map(label),
    workOrders: snapshot.workOrders.map(label),
    review: {
      logs: snapshot.review.logs.map(label),
      replies: snapshot.review.replies.map(label),
      traces: snapshot.review.traces.map(label),
    },
    modelIssue:
      snapshot.modelIssue && context?.storeId && notes.has(context.storeId)
        ? { ...snapshot.modelIssue, context: { ...context, storeName: notes.get(context.storeId) } }
        : snapshot.modelIssue,
  }
}
