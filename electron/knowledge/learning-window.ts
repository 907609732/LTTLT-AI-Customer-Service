import type { ModelMessages } from '../context-compression'
import type { LearningCall } from './learning'

export type LearningItem = {
  state: 'ready' | 'submitted' | 'received'
  response?: string
  rateLimitRetryAt?: number
  manualRateLimit?: boolean
}

export function learningConcurrency(value?: number): number {
  return Number.isInteger(value) && value! >= 1 && value! <= 4 ? value! : 1
}

/** The cursor and all saved responses advance in plan order. Independent originals may be read concurrently. */
export function nextLearningItem(index: number, ahead?: Record<number, LearningItem>) {
  const remaining = { ...ahead }
  const item = remaining[index] ?? { state: 'ready' as const }
  delete remaining[index]
  return {
    ...item,
    ...(Object.keys(remaining).length ? { ahead: remaining } : { ahead: undefined }),
  }
}

function originalKey(call: LearningCall) {
  const image =
    call.imageDescription?.imageAssetId ??
    call.imageLocator?.imageAssetId ??
    call.imageLocator?.image
  return JSON.stringify([call.sourceId, call.assetIds.length ? (image ?? 'image') : 'text'])
}

export function createLearningWindow(options: {
  calls: LearningCall[]
  limit: number
  current(): boolean
  cursor(): number
  item(index: number): LearningItem
  prepare(index: number): ModelMessages
  request(index: number, messages: ModelMessages): Promise<void>
}) {
  let limit = learningConcurrency(options.limit)
  const inflight = new Map<number, Promise<void>>()
  const errors = new Map<number, unknown>()
  const prepared = new Map<number, ModelMessages>()
  let closing = false
  let scheduled: ReturnType<typeof setImmediate> | undefined

  function prepare(index: number) {
    if (!prepared.has(index)) prepared.set(index, options.prepare(index))
    return prepared.get(index)!
  }
  function launch(index: number) {
    // Install the operation before its callbacks can inspect in-flight state.
    const operation = Promise.resolve()
      .then(async () => {
        if (!options.current() || closing) return
        const request = prepare(index)
        prepared.delete(index)
        await options.request(index, request)
      })
      .catch((err: unknown) => {
        errors.set(index, err)
      })
      .finally(() => {
        inflight.delete(index)
        prepared.delete(index)
        if (index !== options.cursor() && !errors.has(index)) afterSubmit()
      })
    inflight.set(index, operation)
  }
  function pump() {
    if (!options.current() || closing) return
    const head = options.cursor()
    const firstError = Math.min(...errors.keys())
    // Bound out-of-order responses and preparation even when a front item is very slow.
    const end = Math.min(options.calls.length, head + 2 * limit, firstError)
    const blocked = new Set<string>()
    for (let index = head; index < end; index++) {
      const item = options.item(index)
      if (item.state === 'received') continue
      if ((item.state === 'submitted' && !inflight.has(index)) || item.manualRateLimit) break
      const key = originalKey(options.calls[index]!)
      if (blocked.has(key)) continue
      blocked.add(key)
      if (
        inflight.has(index) ||
        item.state === 'submitted' ||
        item.manualRateLimit ||
        (item.rateLimitRetryAt ?? 0) > Date.now() ||
        inflight.size >= limit
      )
        continue
      launch(index)
    }
  }
  function afterSubmit() {
    if (scheduled || closing) return
    scheduled = setImmediate(() => {
      scheduled = undefined
      if (closing || !options.current()) return
      pump()
      // With a single admitted slot this still overlaps the next request's image reads/encoding with the round trip.
      const head = options.cursor()
      const end = Math.min(options.calls.length, head + limit + 1)
      for (let i = head + 1; i < end; i++) {
        if (options.item(i).state !== 'ready' || inflight.has(i) || errors.has(i)) continue
        try {
          prepare(i)
        } catch (err) {
          errors.set(i, err)
        }
        break
      }
    })
  }
  return {
    limit: () => limit,
    accepting: () => !closing,
    narrow(value: number | undefined) {
      limit = Math.min(limit, learningConcurrency(value))
    },
    otherSubmitted(index: number) {
      return [...inflight.keys()].filter(
        (other) => other !== index && options.item(other).state === 'submitted',
      ).length
    },
    afterSubmit,
    async advance(index: number) {
      if (errors.has(index)) throw errors.get(index)
      if (options.item(index).state === 'received') return
      while (!inflight.has(index) && inflight.size >= limit) {
        await Promise.race(inflight.values())
        if (closing || !options.current()) return
      }
      if (errors.has(index)) throw errors.get(index)
      if (options.item(index).state === 'received') return
      if (!inflight.has(index)) {
        if (options.item(index).state === 'submitted')
          throw Error('模型调用结果不确定，必须明确选择重试或跳过')
        launch(index)
      }
      await inflight.get(index)
      if (errors.has(index)) throw errors.get(index)
    },
    async close() {
      closing = true
      if (scheduled) clearImmediate(scheduled)
      await Promise.allSettled(inflight.values())
      prepared.clear()
    },
  }
}
