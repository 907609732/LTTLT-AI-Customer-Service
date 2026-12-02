import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { HandoffTimes } from '../electron/handoff-times'
it('deduplicates same-thread handoffs, keeps first take time through restart, excludes legacy and resumed waits', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lingtu-handoff-'))
  try {
    let now = 1000
    const h = new HandoffTimes(dir, () => now)
    h.enter('a', 'u')
    now = 2000
    h.enter('a', 'u')
    h.enter('b', 'u')
    h.take('a', 'u')
    now = 3000
    h.take('a', 'u')
    h.observe({ type: 'message:in', storeId: 'b', uid: 'u', from: 'seller' })
    h.resume('b', 'u')
    h.take('b', 'legacy')
    expect(h.snapshot()).toEqual([
      { storeId: 'a', entered: 1000, accepted: 2000 },
      { storeId: 'b', entered: 2000, accepted: null },
    ])
    const reload = new HandoffTimes(dir, () => now)
    expect(reload.accepted('a', 'u')).toBe(2000)
    reload.observe({
      type: 'message:in',
      from: 'seller',
      manual: true,
      ts: now,
      storeId: 'a',
      uid: 'u',
    })
    reload.enter('a', 'u')
    now = 9000
    reload.observe({
      type: 'message:in',
      from: 'seller',
      manual: true,
      ts: now,
      storeId: 'a',
      uid: 'u',
    })
    expect(reload.snapshot().at(-1)).toEqual({ storeId: 'a', entered: 3000, accepted: 9000 })
    reload.removeStore('a')
    expect(reload.snapshot()).toHaveLength(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
