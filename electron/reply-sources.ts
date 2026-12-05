import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Conversation } from '../src/shared/contracts/backend'

type Source = 'ai' | 'human' | 'unknown'
const hash = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')

/** Store only fingerprints of confirmed outbound messages. Never infer a source from wording alone. */
export class ReplySources {
  private readonly file: string
  private readonly entries = new Map<string, { shop: string; source: Source; at: number }>()
  constructor(dir: string) {
    this.file = path.join(dir, 'reply-sources-v1.json')
    try {
      if (!fs.existsSync(this.file)) return
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<
        string,
        { shop: string; source: Source; at: number }
      >
      for (const [key, row] of Object.entries(saved)) {
        if (row && ['ai', 'human', 'unknown'].includes(row.source) && Number.isFinite(row.at))
          this.entries.set(key, row)
      }
    } catch {
      console.warn('回复来源历史读取失败，缺少证据的回复显示为未知')
    }
  }
  private save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(Object.fromEntries(this.entries)), {
      mode: 0o600,
    })
    fs.renameSync(this.file + '.tmp', this.file)
  }
  recordConfirmedManualReply(storeId: string, uid: string, msgId: string, ts: number) {
    return this.record([hash(storeId, uid, 'id', msgId)], hash(storeId), 'human', ts)
  }
  removeStore(id: string) {
    const shop = hash(id)
    let changed = false
    for (const [k, row] of this.entries)
      if (row.shop === shop) {
        this.entries.delete(k)
        changed = true
      }
    if (changed) this.save()
  }
  observe(event: unknown) {
    if (!event || typeof event !== 'object') return
    const e = event as Record<string, unknown>
    const source =
      e.type === 'reply:sent'
        ? 'ai'
        : e.type === 'message:in' && e.from === 'seller' && e.manual === true
          ? 'human'
          : null
    if (
      !source ||
      typeof e.storeId !== 'string' ||
      !e.uid ||
      typeof e.ts !== 'number' ||
      !Number.isFinite(e.ts)
    )
      return
    const uid = String(e.uid),
      shop = hash(e.storeId),
      body = e.content ?? e.text
    const keys: string[] = []
    if (e.msgId) keys.push(hash(e.storeId, uid, 'id', String(e.msgId)))
    else if (typeof body === 'string')
      keys.push(hash(e.storeId, uid, 'event', e.ts, body.slice(0, 10000)))
    this.record(keys, shop, source, e.ts)
  }
  private record(keys: string[], shop: string, source: Source, at: number) {
    let changed = false
    for (const key of keys) {
      const old = this.entries.get(key)
      const nextSource = old && old.source !== source ? 'unknown' : source
      if (old && old.source === nextSource && old.at === at) continue
      this.entries.set(key, { shop, source: nextSource, at })
      changed = true
    }
    // The dashboard exposes a maximum of 30 days; retain a margin for local calendar boundaries.
    const cutoff = Date.now() - 32 * 86400000
    for (const [key, row] of this.entries)
      if (row.at < cutoff) {
        this.entries.delete(key)
        changed = true
      }
    if (changed) this.save()
    return changed
  }
  attach(rows: Conversation[]): Conversation[] {
    return rows.map((c) => ({
      ...c,
      messages: c.messages.map((m) => {
        if (m.from !== 'seller') return m
        const byId = m.msgId ? this.entries.get(hash(c.storeId, c.uid, 'id', m.msgId)) : undefined
        const byEvent = this.entries.get(hash(c.storeId, c.uid, 'event', m.ts, m.content))
        const replySource =
          byId && byEvent && byId.source !== byEvent.source
            ? 'unknown'
            : (byId?.source ?? byEvent?.source ?? 'unknown')
        return { ...m, replySource }
      }),
    }))
  }
}
