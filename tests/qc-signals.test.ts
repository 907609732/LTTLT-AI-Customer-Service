import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { QcSignals } from '../electron/qc-signals'
import { priorityReasons } from '../src/modules/quality/priority'

it('成功垫话和重连时发现的漏接关联本店原对话', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lingtu-signals-')),
    store = new QcSignals(dir)
  const base = { storeId: 'shop', uid: 'buyer', ts: 100000 }
  store.observe({ ...base, type: 'reply:sent' })
  store.observe({ ...base, type: 'reply:fallback' })
  store.observe({ ...base, type: 'reply:missed', ts: 9000000, ageMs: 8900000 })
  store.observe({ ...base, type: 'reply:transfer', storeId: 'other' })
  const saved = new QcSignals(dir)
  expect(
    priorityReasons(
      [{ from: 'buyer', content: '你好', ts: 100000 }],
      saved.snapshot().get(JSON.stringify(['shop', 'buyer'])),
    ),
  ).toEqual(['系统垫话', '漏接'])
  saved.removeStore('shop')
  expect(saved.snapshot().size).toBe(1)
})
