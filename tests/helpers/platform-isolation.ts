import { afterEach, beforeEach, onTestFinished, vi } from 'vitest'

import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

/** A failed case must not leave fake clocks, stubbed globals or browser state for the next case. */
export function isolatePlatformCases() {
  beforeEach(() => {
    if (typeof document !== 'undefined') {
      const body = document.body.innerHTML
      const local = typeof localStorage === 'undefined' ? undefined : localStorage
      const session = typeof sessionStorage === 'undefined' ? undefined : sessionStorage
      local?.clear()
      session?.clear()
      onTestFinished(() => {
        document.body.innerHTML = body
        local?.clear()
        session?.clear()
      })
    }
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })
}

/** Register before fixture setup to close page timers on setup and assertion failures. */
export function trackPlatformWindow<T extends { window: { close(): void } }>(page: T): T {
  onTestFinished(() => page.window.close())
  return page
}

/** Test-owned services must release listeners even when the scenario exits at an assertion. */
export function trackPlatformResource<T extends { dispose(): unknown }>(resource: T): T {
  onTestFinished(async () => {
    await resource.dispose()
  })
  return resource
}

/** Generated test business data stays in the isolated checkout, never in a user profile. */
export function platformFixtureRoot(): string {
  const root = resolve('.local/artifacts/platform-case-data')
  mkdirSync(root, { recursive: true })
  return root
}
