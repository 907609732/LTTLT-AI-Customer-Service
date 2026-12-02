import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
const signal = z.object({
  storeId: z.string(),
  uid: z.string(),
  kind: z.enum(['transfer', 'missed', 'holding']),
  ts: z.number(),
})
export class QcSignals {
  private file: string
  private rows: z.infer<typeof signal>[]
  constructor(dir: string) {
    this.file = path.join(dir, 'quality-signals.json')
    this.rows = fs.existsSync(this.file)
      ? signal.array().parse(JSON.parse(fs.readFileSync(this.file, 'utf8')))
      : []
  }
  private save(rows: typeof this.rows) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    this.rows = rows
  }
  snapshot() {
    const map = new Map<string, typeof this.rows>()
    for (const row of this.rows) {
      const key = JSON.stringify([row.storeId, row.uid])
      const group = map.get(key)
      if (group) group.push(row)
      else map.set(key, [row])
    }
    return map
  }
  removeStore(id: string) {
    this.save(this.rows.filter((r) => r.storeId !== id))
  }
  observe(input: unknown) {
    if (!input || typeof input !== 'object') return
    const e = input as Record<string, unknown>
    const kind =
      e.type === 'reply:transfer' || e.type === 'reply:needs-manual'
        ? 'transfer'
        : e.type === 'reply:missed'
          ? 'missed'
          : e.type === 'reply:fallback' || (e.type === 'reply:sent' && e.origin === 'system')
            ? 'holding'
            : undefined
    if (!kind || typeof e.storeId !== 'string' || !e.uid) return
    const ts = typeof e.ts === 'number' && Number.isFinite(e.ts) ? e.ts : Date.now()
    // Reconnection may discover a missed buyer message long after the conversation closed.
    const at =
      kind === 'missed' && typeof e.ageMs === 'number' && Number.isFinite(e.ageMs) && e.ageMs > 0
        ? ts - e.ageMs
        : ts
    this.save([
      ...this.rows.slice(-19999),
      { storeId: e.storeId, uid: String(e.uid), kind, ts: at },
    ])
  }
}
