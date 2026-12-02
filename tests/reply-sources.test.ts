import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ReplySources } from '../electron/reply-sources'

it('keeps confirmed sources across restart and isolates stores, conflicts and legacy messages', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'reply-sources-'))
  try {
    const tracker = new ReplySources(dir),
      ts = Date.now()
    const scope = { storeId: 'a', uid: 'u', ts }
    tracker.observe({ ...scope, type: 'reply:sent', msgId: '1', text: 'hello' })
    tracker.observe({
      ...scope,
      type: 'message:in',
      from: 'seller',
      manual: true,
      content: 'manual',
    })
    tracker.observe({ ...scope, type: 'reply:failed', msgId: '3' })
    const messages = [
      { from: 'seller', ts: ts - 1, msgId: '1', content: 'hello' },
      { from: 'seller', ts, content: 'manual' },
      { from: 'seller', ts: ts - 1, content: 'manual' },
    ]
    const row = { ...scope, status: 'replied', name: '', messages }
    const restored = new ReplySources(dir)
    expect(
      restored
        .attach([row, { ...row, storeId: 'b' }])
        .map((c) => c.messages.map((m) => m.replySource)),
    ).toEqual([
      ['ai', 'human', 'unknown'],
      ['unknown', 'unknown', 'unknown'],
    ])
    restored.observe({
      ...scope,
      type: 'message:in',
      from: 'seller',
      manual: true,
      msgId: '1',
      content: 'hello',
    })
    expect(restored.attach([row])[0].messages[0].replySource).toBe('unknown')
    restored.removeStore('a')
    expect(
      new ReplySources(dir).attach([row])[0].messages.every((m) => m.replySource === 'unknown'),
    ).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
