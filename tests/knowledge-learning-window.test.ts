// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createLearningWindow, type LearningItem } from '../electron/knowledge/learning-window'
import type { LearningCall } from '../electron/knowledge/learning'

it('prepares the next group of the same original during transfer and sends different originals concurrently', async () => {
  const calls = ['first', 'first', 'second'].map(
    (imageAssetId) =>
      ({
        sourceId: 'same-source',
        assetIds: ['tile'],
        imageLocator: { imageAssetId },
      }) as LearningCall,
  )
  const items: LearningItem[] = calls.map(() => ({ state: 'ready' }))
  let cursor = 0
  const gates = new Map<number, () => void>()
  const prepared: number[] = []
  const sent: number[] = []
  const window = createLearningWindow({
    calls,
    limit: 2,
    current: () => true,
    cursor: () => cursor,
    item: (index) => items[index]!,
    prepare(index) {
      prepared.push(index)
      return []
    },
    async request(index) {
      sent.push(index)
      items[index] = { state: 'submitted' }
      window.afterSubmit()
      await new Promise<void>((resolve) => gates.set(index, resolve))
      items[index] = { state: 'received', response: 'ok' }
    },
  })
  const first = window.advance(0)
  await vi.waitFor(() => {
    expect(sent).toEqual([0, 2])
    expect(prepared).toContain(1)
  })
  gates.get(2)!()
  expect(sent).not.toContain(1)
  gates.get(0)!()
  await first
  cursor = 1
  const second = window.advance(1)
  await vi.waitFor(() => expect(sent).toEqual([0, 2, 1]))
  gates.get(1)!()
  await second
  await window.close()
  expect(prepared.sort()).toEqual([0, 1, 2])
})
