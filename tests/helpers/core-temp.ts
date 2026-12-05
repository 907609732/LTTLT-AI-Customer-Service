import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

/** Keep disposable test data separate from real app profiles and inside project output. */
export function coreTempRoot(): string {
  const root = resolve('.local/artifacts/test-data/core')
  mkdirSync(root, { recursive: true })
  return root
}
