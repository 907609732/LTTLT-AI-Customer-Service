import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { loadImage } from '@napi-rs/canvas'
import { build as bundleElectron } from 'esbuild'
import electron from 'electron'
import { build as bundleRenderer } from 'vite'
import { desktopBuildOptions, developerPreloadOptions } from './electron-build-options.mjs'
import { mediaImageType } from '../electron/knowledge/media-export.ts'

const checks = [
  'dom-receive:buyer-text-and-image',
  'dom-send:no-echo-no-retry',
  'product:training-and-approved-reply',
]

async function run(executable: string, args: string[], timeout: number, env = process.env) {
  const child = spawn(executable, args, { stdio: 'inherit', windowsHide: true, env })
  await new Promise<void>((resolve, reject) => {
    const watchdog = setTimeout(() => {
      child.kill()
      reject(Error(`命令运行超时 ${path.basename(executable)} ${args[0]}`))
    }, timeout)
    child.once('error', (error) => {
      clearTimeout(watchdog)
      reject(error)
    })
    child.once('exit', (code, signal) => {
      clearTimeout(watchdog)
      if (code === 0) resolve()
      else reject(Error(`命令失败 ${path.basename(executable)} ${args[0]} (${code ?? signal})`))
    })
  })
}

async function verifyExportedImages(directory: string, expectedCount: number) {
  const entries = await readdir(directory, { withFileTypes: true })
  const images = entries.filter((entry) => entry.isFile() && /\.(png|jpe?g)$/i.test(entry.name))
  const failures: string[] = []
  for (const { name } of images) {
    try {
      const bytes = await readFile(path.join(directory, name))
      const mime = /\.png$/i.test(name) ? 'image/png' : 'image/jpeg'
      assert.equal(mediaImageType(bytes), mime, '后缀与文件格式不符')
      const image = await loadImage(bytes)
      assert.ok(image.width && image.height, '图片尺寸无效')
    } catch (error) {
      failures.push(`${name} ${String(error)}`)
    }
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !path.extname(entry.name))
      failures.push(`${entry.name} 缺少文件后缀`)
  }
  if (images.length !== expectedCount)
    failures.push(`预期 ${expectedCount} 张 PNG/JPEG，找到 ${images.length} 张`)
  if (failures.length) throw Error(failures.join('\n'))
}

const [oldSetup, newSetup, exportedImages, count, extra] = process.argv.slice(2)
if (
  process.platform !== 'win32' ||
  !oldSetup ||
  !newSetup ||
  extra ||
  (exportedImages && !/^[1-9]\d*$/.test(count ?? ''))
) {
  throw Error(
    '用法：node scripts/test-unattended-acceptance.ts 旧版安装包 新版安装包 [素材副本目录 图片张数]',
  )
}
const base = path.resolve('.local/artifacts/unattended-acceptance')
await mkdir(base, { recursive: true })
const resultDir = await mkdtemp(path.join(base, 'run-'))
const report: Array<{ test: string; passed: boolean; error?: string }> = []

async function check(test: string, action: () => Promise<void>) {
  try {
    await action()
    report.push({ test, passed: true })
  } catch (error) {
    report.push({ test, passed: false, error: String(error) })
  }
  await writeFile(path.join(resultDir, 'report.json'), JSON.stringify(report, null, 2))
}

await check('本机业务与素材库回归', async () => {
  const files = (await readdir('tests')).filter(
    (file) => file.endsWith('.test.ts') && file !== '首页打开.test.ts',
  )
  await run(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'run', ...files.map((file) => `tests/${file}`)],
    90000,
  )
})

await check('隔离 Electron 收发', async () => {
  const bundleRoot = path.join(resultDir, 'desktop')
  const appDir = path.join(bundleRoot, 'dist-electron')
  await mkdir(bundleRoot)
  await symlink(path.resolve('vendor'), path.join(bundleRoot, 'vendor'), 'junction')
  await symlink(path.resolve('src'), path.join(bundleRoot, 'src'), 'junction')
  await bundleRenderer({ build: { outDir: path.join(bundleRoot, 'dist') } })
  await bundleElectron(desktopBuildOptions({ outdir: appDir }))
  await bundleElectron(developerPreloadOptions(appDir))
  const env = {
    ...process.env,
    LINGTU_DESKTOP_CHECKS: checks.join(','),
    YUNDUO_SMOKE_DATA_DIR: path.join(resultDir, 'profile'),
  }
  delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE
  delete (env as NodeJS.ProcessEnv).VITE_DEV_SERVER_URL
  await run(electron, [path.join(appDir, 'smoke.cjs')], 110000, env)
})

await check('Windows Sandbox 覆盖升级', () =>
  run(process.execPath, ['scripts/test-windows-upgrade.mjs', oldSetup, newSetup], 380000),
)
if (exportedImages) {
  await check('原素材副本逐张解码', () =>
    verifyExportedImages(path.resolve(exportedImages), Number(count)),
  )
}

console.table(report)
console.log(`汇总报告 ${path.join(resultDir, 'report.json')}`)
if (report.some(({ passed }) => !passed)) process.exitCode = 1
