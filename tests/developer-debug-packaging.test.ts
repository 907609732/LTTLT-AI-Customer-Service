// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('keeps developer debug files and dependencies out of packaged builds', () => {
  const builder = JSON.parse(readFileSync('config/electron-builder.json', 'utf8')) as {
    files: (string | { from: string; to: string; filter: string[] })[]
  }
  const desktop = builder.files.find((f) => typeof f !== 'string' && f.to === 'dist-electron')
  expect(desktop).toMatchObject({ filter: ['main.cjs', 'preload.cjs'] })
  expect(builder.files.join('\n')).not.toContain('node-pty')

  const build = readFileSync('scripts/build-electron.mjs', 'utf8')
  // 普通 preload 的源码调试桥在构建期固定为 false，打包版没有渲染层开关。
  expect(build).toContain("__SOURCE_DEVELOPER_PRELOAD__: 'false'")
  expect(build).toContain("outfile: '.local/build/dist-electron/developer-preload.cjs'")
  expect(build).toContain("__SOURCE_DEVELOPER_PRELOAD__: 'true'")

  const runtime = readFileSync('electron/local-runtime.ts', 'utf8')
  const debug = runtime.indexOf('createDeveloperDebugController({')
  const onboarding = runtime.indexOf('createDeveloperOnboarding({')
  expect(debug).toBeGreaterThan(-1)
  expect(onboarding).toBeGreaterThan(-1)
  expect(runtime.slice(Math.max(0, debug - 80), debug)).toContain('if (!app.isPackaged)')
  expect(runtime.slice(Math.max(0, onboarding - 80), onboarding)).toContain('if (!app.isPackaged)')
})
