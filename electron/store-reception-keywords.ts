import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  shopReceptionKeywordsSchema,
  type ShopReceptionKeywords,
  type BackendSnapshot,
} from '../src/shared/contracts/backend'
import { normalizeReceptionKeywords } from './reception-keyword-settings'

const fileSchema = z
  .object({ version: z.literal(1), stores: z.record(z.string(), shopReceptionKeywordsSchema) })
  .strict()
const saveSchema = z
  .object({ expected: shopReceptionKeywordsSchema, next: shopReceptionKeywordsSchema })
  .strict()
const defaults: ShopReceptionKeywords = {
  handoffEnabled: true,
  keywords: ['投诉', '差评', '315', '工商', '起诉', '报警'],
  manualEnabled: true,
  manualKeywords: [],
}

export class StoreReceptionKeywords {
  private file: string
  private stores: Map<string, ShopReceptionKeywords> | undefined
  constructor(directory: string) {
    this.file = path.join(directory, 'store-reception-keywords.json')
    if (fs.existsSync(this.file)) {
      const data = fileSchema.parse(JSON.parse(fs.readFileSync(this.file, 'utf8')))
      this.stores = new Map(Object.entries(data.stores))
    }
  }
  private write(next: Map<string, ShopReceptionKeywords>) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.' + randomUUID() + '.tmp'
    try {
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, stores: Object.fromEntries(next) }), {
        flag: 'wx',
        mode: 0o600,
      })
      fs.renameSync(tmp, this.file)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
    this.stores = next
  }
  // Freeze the effective legacy values once. Shops added later start from factory defaults.
  migrate(snapshot: Pick<BackendSnapshot, 'stores' | 'config' | 'handoffByStore'>) {
    if (this.stores) return
    const safety = snapshot.config.safety
    this.write(
      new Map(
        snapshot.stores.map(({ id }) => {
          const custom = snapshot.handoffByStore[id]
          return [
            id,
            {
              handoffEnabled: custom ? true : safety.handoffKeywordsEnabled,
              keywords: [...(custom?.keywords ?? safety.handoffKeywords)],
              manualEnabled: safety.manualReplyKeywordsEnabled,
              manualKeywords: [...safety.manualReplyKeywords],
            },
          ]
        }),
      ),
    )
  }
  read(id: string): ShopReceptionKeywords {
    return structuredClone(this.stores?.get(id) ?? defaults)
  }
  effective(id: string) {
    const value = this.read(id)
    return {
      handoffKeywords: value.handoffEnabled ? value.keywords : [],
      manualReplyKeywords: value.manualEnabled ? value.manualKeywords : [],
    }
  }
  save(id: string, input: unknown) {
    const { expected, next } = saveSchema.parse(input)
    if (!isDeepStrictEqual(this.read(id), expected))
      throw Error('本店关键词已更新，请重新载入后再保存')
    next.keywords = normalizeReceptionKeywords(next.keywords, 'handoff', '本店转人工关键词')
    next.manualKeywords = normalizeReceptionKeywords(next.manualKeywords, 'manual')
    this.write(new Map(this.stores).set(id, next))
    return this.read(id)
  }
  remove(id: string) {
    if (!this.stores?.has(id)) return
    const next = new Map(this.stores)
    next.delete(id)
    this.write(next)
  }
}
