import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FirstResponses } from '../electron/first-responses'
it('excludes the partial leading turn, duplicate echoes, unanswered turns and collection gaps', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lingtu-first-'))
  let now = 100000
  try {
    const tracker = new FirstResponses(dir, () => now)
    const send = (from: string, ts: number, id = String(ts)) => {
      now = Math.max(now, ts)
      tracker.observe({ type: 'message:in', from, storeId: 's', uid: 'u', ts, msgId: id })
    }
    send('buyer', 100001)
    send('seller', 100002)
    send('buyer', 100003)
    send('buyer', 100004)
    send('seller', 110003)
    send('seller', 110004, '110003')
    expect(tracker.snapshot()).toEqual([{ storeId: 's', first: 100003, reply: 110003 }])
    send('buyer', 120000)
    tracker.observe({ type: 'collection:lost', storeId: 's' })
    send('seller', 130000)
    tracker.observe({ type: 'collection:resumed', storeId: 's' })
    send('buyer', 130001)
    send('seller', 130002)
    expect(new FirstResponses(dir, () => now).snapshot()).toEqual(tracker.snapshot())
    expect(tracker.snapshot()).toHaveLength(1)
    tracker.removeStore('s')
    expect(tracker.snapshot()).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
it('withdraws a sample when a late message makes the turn ambiguous', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lingtu-first-'))
  let now = 10000
  try {
    const tracker = new FirstResponses(dir, () => now)
    for (const [from, ts] of [
      ['seller', 10001],
      ['buyer', 10005],
      ['seller', 10010],
      ['buyer', 10003],
    ] as const) {
      now = Math.max(now, ts)
      tracker.observe({
        type: 'message:in',
        storeId: 's',
        uid: 'u',
        from,
        ts,
        msgId: ts === 10003 ? '' : String(ts),
      })
    }
    expect(tracker.snapshot()).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
