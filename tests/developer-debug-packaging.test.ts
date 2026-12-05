// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import path from 'node:path'

it('keeps developer debug files and dependencies out of packaged builds', async () => {
  const builder = JSON.parse(readFileSync('config/electron-builder.json', 'utf8')) as {
    files: (string | { from: string; to: string; filter: string[] })[]
  }
  const desktop = builder.files.find((f) => typeof f !== 'string' && f.to === 'dist-electron')
  expect(desktop).toMatchObject({ filter: ['main.cjs', 'preload.cjs'] })
  expect(JSON.stringify(builder.files)).not.toContain('node-pty')
  expect(JSON.stringify(builder.files)).not.toContain('developer-preload.cjs')

  const options = (await import(path.resolve('scripts/electron-build-options.mjs'))) as {
    desktopBuildOptions(): { define: Record<string, string>; entryPoints: Record<string, string> }
    developerPreloadOptions(): { define: Record<string, string>; outfile: string }
  }
  expect(options.desktopBuildOptions().define.__SOURCE_DEVELOPER_PRELOAD__).toBe('false')
  expect(Object.values(options.desktopBuildOptions().entryPoints)).not.toContain(
    'electron/developer-preload.ts',
  )
  expect(options.developerPreloadOptions().define.__SOURCE_DEVELOPER_PRELOAD__).toBe('true')
  expect(options.developerPreloadOptions().outfile).toBe(
    path.join('.local/build/dist-electron', 'developer-preload.cjs'),
  )

  const runtime = readFileSync('electron/local-runtime.ts', 'utf8')
  const debug = runtime.indexOf('createDeveloperDebugController({')
  const onboarding = runtime.indexOf('createDeveloperOnboarding({')
  expect(debug).toBeGreaterThan(-1)
  expect(onboarding).toBeGreaterThan(-1)
  expect(runtime.slice(Math.max(0, debug - 80), debug)).toContain('if (!app.isPackaged)')
  expect(runtime.slice(Math.max(0, onboarding - 80), onboarding)).toContain('if (!app.isPackaged)')
})
