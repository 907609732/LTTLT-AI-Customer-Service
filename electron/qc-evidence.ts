import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { qcEvidenceSchema, type QcEvidence } from '../src/shared/contracts/qc-evidence'
import type { KnowledgeCitation } from '../src/shared/contracts/knowledge'
import type { Conversation } from '../src/shared/contracts/backend'
import type { ReplyProduct } from '../src/shared/contracts/review'
import type { SendProposal } from './review-console'

const hash = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const retentionMs = 32 * 86400000
interface Saved {
  shop: string
  at: number
  evidence: QcEvidence
}
interface Pending {
  shop: string
  text: string
  at: number
  evidence: QcEvidence
}

export class QcEvidenceArchive {
  private readonly file: string
  private readonly pending = new Map<string, Pending>()
  private readonly entries = new Map<string, Saved>()
  constructor(dir: string) {
    this.file = path.join(dir, 'qc-reply-evidence-v1.json')
    try {
      if (fs.existsSync(this.file)) {
        const rows = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, Saved>
        for (const [key, row] of Object.entries(rows)) {
          if (
            row &&
            Number.isFinite(row.at) &&
            row.at >= Date.now() - retentionMs &&
            qcEvidenceSchema.safeParse(row.evidence).success
          )
            this.entries.set(key, row)
        }
      }
    } catch {
      console.warn('历史问答依据读取失败')
    }
  }
  private save() {
    const cutoff = Date.now() - retentionMs
    for (const [key, row] of this.entries) if (row.at < cutoff) this.entries.delete(key)
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(Object.fromEntries(this.entries)), {
      mode: 0o600,
    })
    fs.renameSync(this.file + '.tmp', this.file)
  }
  approve(
    proposal: Pick<SendProposal, 'storeId' | 'uid' | 'text' | 'traceId'>,
    citations: KnowledgeCitation[],
    product?: ReplyProduct,
  ) {
    const { storeId, uid, traceId } = proposal
    const shop = hash(storeId),
      key = hash(storeId, uid)
    this.pending.delete(key)
    for (const [id, row] of this.pending) if (row.at < Date.now() - 3600000) this.pending.delete(id)
    if (!traceId) return
    const evidence: QcEvidence = {
      traceId,
      product,
      citations: citations
        .filter((c) => c.context.storeId === storeId)
        .map((c) => ({
          entryId: c.entryId,
          version: c.entryRevision,
          question: c.question,
          answer: c.answer,
        })),
    }
    if (evidence.product || evidence.citations.length)
      this.pending.set(key, { shop, at: Date.now(), text: hash(proposal.text), evidence })
  }
  observe(event: unknown) {
    if (!event || typeof event !== 'object') return
    const e = event as Record<string, unknown>
    if (typeof e.storeId !== 'string' || !e.uid) return
    const uid = String(e.uid),
      key = hash(e.storeId, uid),
      row = this.pending.get(key)
    if (!row) return
    if ((e.type === 'reply:review-result' && e.ok === false) || e.type === 'reply:failed')
      this.pending.delete(key)
    if (e.type !== 'reply:sent') return
    this.pending.delete(key)
    if (
      typeof e.ts !== 'number' ||
      !Number.isFinite(e.ts) ||
      row.at < Date.now() - 3600000 ||
      hash(e.text) !== row.text
    )
      return
    const id = e.msgId
      ? hash(e.storeId, uid, 'id', String(e.msgId))
      : hash(e.storeId, uid, 'event', e.ts, row.text)
    this.entries.set(id, { shop: row.shop, at: e.ts, evidence: row.evidence })
    this.save()
  }
  attach(rows: Conversation[]): Conversation[] {
    return rows.map((c) => ({
      ...c,
      messages: c.messages.map((m) => {
        if (m.from !== 'seller') return m
        const key = m.msgId
          ? hash(c.storeId, c.uid, 'id', m.msgId)
          : hash(c.storeId, c.uid, 'event', m.ts, hash(m.content))
        const recorded = this.entries.get(key)
        return recorded ? { ...m, qcEvidence: recorded.evidence } : m
      }),
    }))
  }
  removeStore(storeId: string) {
    const shop = hash(storeId)
    for (const [key, row] of this.pending) if (row.shop === shop) this.pending.delete(key)
    let changed = false
    for (const [key, row] of this.entries)
      if (row.shop === shop) {
        this.entries.delete(key)
        changed = true
      }
    if (changed) this.save()
  }
}
