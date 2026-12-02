import { readUiPreference, writeUiPreference } from '@/shared/platform/ui-preferences'
import { z } from 'zod'
const schema = z.object({
  buyer: z.string(),
  keyword: z.string(),
  product: z.string(),
  days: z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(-1)]),
  from: z.string(),
  to: z.string(),
  source: z.enum(['', 'ai', 'human']),
  state: z.enum(['', 'pending', 'done', 'edited', 'saved']),
  priority: z.boolean(),
})
export type QcFilters = z.infer<typeof schema>
export const defaults = (): QcFilters => ({
  buyer: '',
  keyword: '',
  product: '',
  days: 7,
  from: '',
  to: '',
  source: '',
  state: '',
  priority: false,
})
export function dateLabel(d: Date) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
export function shiftDay(day: string, delta: number) {
  const d = new Date(day + 'T00:00:00')
  d.setDate(d.getDate() + delta)
  return dateLabel(d)
}
export function windowBounds(f: QcFilters, today = dateLabel(new Date())) {
  const last = f.days === -1 ? f.to : today
  const first = f.days === -1 ? f.from : shiftDay(today, 1 - f.days)
  return [
    new Date(first + 'T00:00:00').getTime(),
    new Date(shiftDay(last, 1) + 'T00:00:00').getTime(),
  ]
}
function storageKey(shop: string) {
  return 'lingtu:qc:filters:' + shop
}
export function restoreFilters(shop: string) {
  try {
    const f = schema.parse(JSON.parse(readUiPreference(storageKey(shop)) || 'null'))
    if (
      f.days === -1 &&
      (!/^\d{4}-\d\d-\d\d$/.test(f.from) ||
        !/^\d{4}-\d\d-\d\d$/.test(f.to) ||
        f.from > f.to ||
        f.to > dateLabel(new Date()) ||
        f.to > shiftDay(f.from, 89))
    )
      return defaults()
    return f
  } catch {
    return defaults()
  }
}
export function persistFilters(shop: string, f: QcFilters) {
  writeUiPreference(storageKey(shop), JSON.stringify(f))
}
