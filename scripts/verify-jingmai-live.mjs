import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// 京麦实机验收入口：打包成独立 CJS 后用当前 Node 运行，输出只含登录/桥接事实。
const root = fileURLToPath(new URL('../', import.meta.url))
const output = path.join(root, '.local/artifacts', `jingmai-live-${Date.now()}.cjs`)
await fs.mkdir(path.dirname(output), { recursive: true })
await build({
  absWorkingDir: root,
  entryPoints: ['message-addons/jingmai-message-addon/live-check.ts'],
  outfile: output,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
})
console.log(`实机验收脚本：${output}`)
const child = spawn(process.execPath, [output, ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
})
child.once('error', (error) => {
  console.error(error.message)
  process.exitCode = 1
})
child.once('exit', (code) => {
  process.exitCode = code ?? 1
})
