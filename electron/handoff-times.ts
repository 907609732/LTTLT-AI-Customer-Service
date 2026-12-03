import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

const rowSchema = z.object({
  storeId: z.string(),
  thread: z.string(),
  entered: z.number().nullable(),
  accepted: z.number().nullable(),
  open: z.boolean(),
})
type Row = z.infer<typeof rowSchema>
const key = (store: string, uid: string) =>
  createHash('sha256')
    .update(JSON.stringify([store, uid]))
    .digest('hex')
export class HandoffTimes {
  private readonly file: string
  private rows: Row[] = []
  private readFailed = false
  constructor(
    dir: string,
    private readonly clock = Date.now,
  ) {
    this.file = path.join(dir, 'handoff-times-v1.json')
    if (!fs.existsSync(this.file)) return
    try {
      this.rows = z.array(rowSchema).parse(JSON.parse(fs.readFileSync(this.file, 'utf8')))
    } catch {
      console.warn('人工处理历史读取失败，保留原文件供恢复')
      this.readFailed = true
    }
  }
  private write(rows: Row[]) {
    if (this.readFailed) {
      fs.copyFileSync(this.file, this.file + '.backup-' + Date.now())
      this.readFailed = false
    }
    const cutoff = this.clock() - 32 * 86400000
    const kept = rows.filter((r) => r.open || (r.entered !== null && r.entered >= cutoff))
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(kept), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    this.rows = kept
  }
  private active(store: string, uid: string) {
    const thread = key(store, uid)
    return this.rows.find((r) => r.open && r.thread === thread)
  }
  entryLookup() {
    const times = new Map(
      this.rows.flatMap((r) => (r.entered === null ? [] : [[r.thread, r.entered] as const])),
    )
    return (store: string, uid: string) => (times.size ? times.get(key(store, uid)) : undefined)
  }
  accepted(store: string, uid: string) {
    return this.active(store, uid)?.accepted ?? null
  }
  enter(store: string, uid: string) {
    if (!this.active(store, uid))
      this.write([
        ...this.rows,
        {
          storeId: store,
          thread: key(store, uid),
          entered: this.clock(),
          accepted: null,
          open: true,
        },
      ])
  }
  take(store: string, uid: string, finish = false, at = this.clock()) {
    const row = this.active(store, uid)
    if (!row) {
      if (!finish)
        this.write([
          ...this.rows,
          {
            storeId: store,
            thread: key(store, uid),
            entered: null,
            accepted: this.clock(),
            open: true,
          },
        ])
      return
    }
    if (row.entered !== null && at < row.entered) return
    if (row.accepted !== null && !finish) return
    this.write(
      this.rows.map((r) => (r === row ? { ...r, accepted: r.accepted ?? at, open: !finish } : r)),
    )
  }
  resume(store: string, uid: string) {
    const row = this.active(store, uid)
    if (row) this.write(this.rows.map((r) => (r === row ? { ...r, open: false } : r)))
  }
  reconcile(conversations: { storeId: string; uid: string; status: string }[]) {
    const queued = new Set(
      conversations.filter((c) => c.status === 'handoff').map((c) => key(c.storeId, c.uid)),
    )
    if (this.rows.some((r) => r.open && !queued.has(r.thread)))
      this.write(
        this.rows.map((r) => (r.open && !queued.has(r.thread) ? { ...r, open: false } : r)),
      )
  }
  removeStore(store: string) {
    this.write(this.rows.filter((r) => r.storeId !== store))
  }
  snapshot() {
    return this.rows.flatMap((r) =>
      r.entered === null ? [] : [{ storeId: r.storeId, entered: r.entered, accepted: r.accepted }],
    )
  }
  observe(raw: unknown) {
    if (!raw || typeof raw !== 'object') return
    const e = raw as Record<string, unknown>
    if (typeof e.storeId !== 'string' || !e.storeId || e.uid == null || !String(e.uid)) return
    const uid = String(e.uid)
    if (e.type === 'reply:transfer' || e.type === 'reply:needs-manual') this.enter(e.storeId, uid)
    if (
      e.type === 'message:in' &&
      e.manual === true &&
      e.from === 'seller' &&
      typeof e.ts === 'number' &&
      Number.isFinite(e.ts) &&
      e.ts <= this.clock()
    )
      this.take(e.storeId, uid, true, e.ts)
  }
}
