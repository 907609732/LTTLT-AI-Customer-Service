// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { estimateKnowledgeTokens } from '../electron/knowledge/budget'

const state = vi.hoisted(() => ({
  workers: [] as { emit(event: string, value?: unknown): boolean; terminate(): Promise<number> }[],
}))
// 用可控worker验证等待及取消，不让真实分词耗时决定定时器回归的结果。
vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events')
  class ControlledWorker extends EventEmitter {
    terminate = vi.fn(async () => 0)
    constructor() {
      super()
      state.workers.push(this)
    }
  }
  return { Worker: ControlledWorker, default: { Worker: ControlledWorker } }
})
afterEach(() => {
  vi.useRealTimers()
  state.workers.length = 0
})

it('资料计量超过原60秒仍等待worker的完整结果', async () => {
  vi.useFakeTimers()
  const pending = estimateKnowledgeTokens([{ role: 'user', content: '合成资料' }])
  let settled = false
  void pending.then(
    () => (settled = true),
    () => (settled = true),
  )
  await vi.advanceTimersByTimeAsync(60001)
  expect(settled).toBe(false)
  state.workers[0]!.emit('message', 123)
  await expect(pending).resolves.toBe(123)
  expect(state.workers[0]!.terminate).toHaveBeenCalledOnce()
})

it('无截止资料计量仍可主动取消并终止worker', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const pending = estimateKnowledgeTokens(
    [{ role: 'user', content: '合成资料' }],
    controller.signal,
  )
  const cancelled = expect(pending).rejects.toThrow('知识任务已取消')
  await vi.advanceTimersByTimeAsync(60001)
  controller.abort()
  await cancelled
  expect(state.workers[0]!.terminate).toHaveBeenCalledOnce()
})
