import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { FirstResponseSample } from '../src/shared/contracts/backend'

type Sample = FirstResponseSample & { thread: string; boundary: number }
type Turn = {
  last: number
  boundary: number
  first: number
  anchored: boolean
  seen: Map<string, number>
}
const hash = (...parts: string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const retention = 32 * 86400000
/** Open turns never survive a restart or a break in collection. Keep completed observations only. */
export class FirstResponses {
  private readonly file: string
  private readonly started: number
  private readonly since = new Map<string, number>()
  private readonly turns = new Map<string, Map<string, Turn>>()
  private samples: Sample[] = []
  constructor(
    dir: string,
    private readonly clock = Date.now,
  ) {
    this.started = clock()
    this.file = path.join(dir, 'first-responses-v1.json')
    try {
      if (fs.existsSync(this.file))
        this.samples = JSON.parse(fs.readFileSync(this.file, 'utf8')).filter(
          (s: Sample) =>
            s &&
            typeof s.storeId === 'string' &&
            typeof s.thread === 'string' &&
            Number.isSafeInteger(s.boundary) &&
            Number.isSafeInteger(s.first) &&
            Number.isSafeInteger(s.reply) &&
            s.boundary < s.first &&
            s.first < s.reply &&
            s.first >= clock() - retention,
        )
    } catch {
      this.samples = []
    }
  }
  private save() {
    this.samples = this.samples.filter((s) => s.first >= this.clock() - retention)
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.samples), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
  }
  removeStore(storeId: string) {
    this.turns.delete(storeId)
    this.since.delete(storeId)
    this.samples = this.samples.filter((s) => s.storeId !== storeId)
    this.save()
  }
  snapshot(): FirstResponseSample[] {
    return this.samples.map(({ storeId, first, reply }) => ({ storeId, first, reply }))
  }
  observe(raw: unknown) {
    if (!raw || typeof raw !== 'object') return
    const e = raw as Record<string, unknown>,
      store = e.storeId,
      now = this.clock()
    if (typeof store !== 'string') return
    if (
      [
        'collection:lost',
        'shop:closed',
        'shop:crash',
        'shop:navigating',
        'shop:open_failed',
        'shop:account_changed',
      ].includes(String(e.type)) ||
      (e.type === 'shop:login_state' && (e.authenticated === false || e.online === false))
    ) {
      this.turns.delete(store)
      this.since.set(store, Infinity)
      return
    }
    if (
      e.type === 'collection:resumed' ||
      e.type === 'shop:opened' ||
      (e.type === 'shop:login_state' &&
        e.authenticated === true &&
        e.online === true &&
        this.since.get(store) === Infinity)
    ) {
      this.turns.delete(store)
      this.since.set(store, now)
      return
    }
    // Local send confirmations use the desktop clock. Wait for the collected platform echo.
    if (e.type !== 'message:in' || e.manual === true) return
    if (typeof e.uid !== 'string' || !e.uid) return
    const role = e.from
    if (role !== 'buyer' && role !== 'seller') return
    const key = hash(store, e.uid),
      ts = e.ts
    let threads = this.turns.get(store)
    if (!threads) {
      threads = new Map()
      this.turns.set(store, threads)
    }
    let turn = threads.get(key)
    if (!turn) {
      turn = { last: 0, boundary: 0, first: 0, anchored: false, seen: new Map() }
      threads.set(key, turn)
    }
    if (typeof ts !== 'number' || !Number.isSafeInteger(ts) || ts <= 0 || ts > now) {
      turn.anchored = false
      turn.first = 0
      return
    }
    if (ts < (this.since.get(store) ?? this.started)) return
    const id = String(e.msgId ?? '')
    if (id && turn.seen.has(id)) return
    if (id) turn.seen.set(id, ts)
    if (turn.seen.size > 512) {
      const oldest = turn.seen.keys().next().value
      if (oldest !== undefined) turn.seen.delete(oldest)
    }
    if (!id || ts <= turn.last) {
      const count = this.samples.length
      this.samples = this.samples.filter((s) => s.thread !== key || ts < s.boundary || ts > s.reply)
      if (this.samples.length !== count) this.save()
      turn.last = Math.max(turn.last, ts)
      turn.anchored = false
      turn.first = 0
      return
    }
    turn.last = ts
    if (role === 'buyer') {
      if (turn.anchored && !turn.first) turn.first = ts
    } else {
      if (turn.anchored && turn.first) {
        this.samples.push({
          storeId: store,
          thread: key,
          boundary: turn.boundary,
          first: turn.first,
          reply: ts,
        })
        this.save()
      }
      turn.boundary = ts
      turn.anchored = true
      turn.first = 0
    }
  }
}
