import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { Conversation, QualityRecord } from '../src/shared/contracts/backend'

type Anchor = Pick<Conversation['messages'][number], 'msgId' | 'ts'>
// 1.0.115/116 stored only a quality-record version. Retain the legacy interpretation
// until the conversation is next marked, since that data contains no first-message ID.
const marksSchema = z.record(z.string(), z.record(z.string(), z.union([z.string(), z.number()])))
type Marks = z.infer<typeof marksSchema>
const sessionKey = (row: QualityRecord, first?: Anchor) =>
  first?.msgId ? 'id:' + first.msgId : first ? 'ts:' + first.ts : 'row:' + row.id

export class QcReviewed {
  private readonly file: string
  private marks: Marks
  constructor(dir: string) {
    this.file = path.join(dir, 'quality-reviewed.json')
    this.marks = fs.existsSync(this.file)
      ? marksSchema.parse(JSON.parse(fs.readFileSync(this.file, 'utf8')))
      : {}
  }
  seen(row: QualityRecord, first?: Anchor) {
    const mark = this.marks[row.storeId]?.[row.id]
    return typeof mark === 'number' ? mark === row.version : mark === sessionKey(row, first)
  }
  private save(next: Marks) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(next), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    this.marks = next
  }
  markOne(row: QualityRecord, first?: Anchor) {
    const key = sessionKey(row, first)
    if (this.marks[row.storeId]?.[row.id] === key) return
    this.save({ ...this.marks, [row.storeId]: { ...this.marks[row.storeId], [row.id]: key } })
  }
  mark(
    storeId: string,
    rows: QualityRecord[],
    firstOf?: (row: QualityRecord) => Anchor | undefined,
  ) {
    const next = { ...this.marks }
    if (rows.length) {
      next[storeId] = Object.fromEntries(
        rows.filter((r) => r.storeId === storeId).map((r) => [r.id, sessionKey(r, firstOf?.(r))]),
      )
    } else {
      if (!Object.hasOwn(next, storeId)) return
      delete next[storeId]
    }
    this.save(next)
  }
}
