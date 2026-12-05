import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as yieldToWorker } from 'node:timers/promises'
import { knowledgeRequire } from '../../electron/knowledge/node-loader'

/** Keep synthetic SQLite databases and source bytes inside this checkout, never userData. */
export function createKnowledgeTestDirectory(prefix: string): string {
  // Like the suite's parser fixtures, paths are rooted at Vitest's project cwd.
  // A static new URL(..., import.meta.url) is rewritten by Vite in jsdom suites.
  const root = resolve('.local/artifacts/test-data')
  mkdirSync(root, { recursive: true })
  return mkdtempSync(join(root, prefix))
}

/** Audit persisted package evidence without exposing a version browser through the app. */
export function storedKnowledgePackageIds(directory: string, bindingId: string): string[] {
  const { DatabaseSync } = knowledgeRequire('node:sqlite') as typeof import('node:sqlite')
  const db = new DatabaseSync(join(directory, 'knowledge.sqlite'), { readOnly: true })
  try {
    const rows = db
      .prepare('SELECT id FROM product_knowledge_versions WHERE binding_id=?')
      .all(bindingId) as { id: string }[]
    return rows.map((row) => row.id)
  } finally {
    db.close()
  }
}

/** A broken disposer must not strand later repositories, workers or temporary directories. */
export function disposeKnowledgeResources(resources: (() => void)[]): void {
  const failures: unknown[] = []
  for (const dispose of resources.splice(0).reverse()) {
    try {
      dispose()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Knowledge test cleanup failed')
}

/** Wait on the persisted job, with its final observed state retained in timeout diagnostics. */
export async function waitForKnowledgeJob<T extends { status: string }>(
  read: (jobId: string) => T | null | undefined,
  jobId: string,
  options: { attempts: number; intervalMs: number },
): Promise<T> {
  let last: T | null | undefined
  for (let attempt = 0; attempt < options.attempts; attempt++) {
    last = read(jobId)
    if (!last) throw new Error(`Knowledge job ${jobId} disappeared`)
    if (!['queued', 'running'].includes(last.status)) return last
    await yieldToWorker(options.intervalMs)
  }
  const diagnostic =
    last &&
    Object.fromEntries(
      Object.entries(last).filter(([key]) =>
        ['status', 'revision', 'checkpoint', 'progress', 'error'].includes(key),
      ),
    )
  throw new Error(
    `Knowledge job ${jobId} did not settle: ${JSON.stringify(diagnostic).slice(0, 1500)}`,
  )
}

/** Explicit arrival/release controls model, catalog and window races without timing sleeps. */
export function deferredKnowledgeResult<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete
    reject = fail
  })
  return { promise, resolve, reject }
}
