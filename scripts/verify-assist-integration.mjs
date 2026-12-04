import { build } from 'esbuild'
import electron from 'electron'
import { spawnSync } from 'node:child_process'

// Keep the harness beside the built preload, outside the packager's exact files whitelist.
const outfile = '.local/build/dist-electron/assist-integration-check.cjs'
await build({
  entryPoints: ['electron/assist-integration-check.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  define: { __SOURCE_DEVELOPER_PRELOAD__: 'false' },
})
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const result = spawnSync(electron, [outfile], {
  env,
  stdio: 'inherit',
  windowsHide: true,
  timeout: 120000,
})
if (result.error) throw result.error
if (result.status !== 0) throw Error('辅助中心 Electron 验收失败')
