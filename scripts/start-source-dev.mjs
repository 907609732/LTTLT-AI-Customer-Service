import { spawn } from 'node:child_process'
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import electron from 'electron'
import { build, context } from 'esbuild'
import { createServer } from 'vite'
import { desktopBuildOptions, developerPreloadOptions } from './electron-build-options.mjs'

const host = '127.0.0.1'
const port = 5173
const devUrl = `http://${host}:${port}`
const desktopOutput = path.resolve('.local/build/source-electron')
const profileArgument = '--user-data-dir='
const args = process.argv.slice(2)
if (
  args.length > 1 ||
  args.some(
    (arg) =>
      !arg.startsWith(profileArgument) || !path.isAbsolute(arg.slice(profileArgument.length)),
  )
)
  throw new Error('源码启动只接受可选的 --user-data-dir=<绝对路径>')

const logDir = path.resolve(
  '.local/artifacts/source-live',
  new Date().toISOString().replace(/:/g, '-'),
)
mkdirSync(logDir, { recursive: true })
const stdout = path.join(logDir, 'electron-stdout.log')
const stderr = path.join(logDir, 'electron-stderr.log')
const env = { ...process.env, VITE_DEV_SERVER_URL: devUrl }
delete env.ELECTRON_RUN_AS_NODE

const projectRoot = process.cwd()
const vite = await createServer({
  cacheDir: '.local/cache/vite',
  server: {
    host,
    port,
    strictPort: true,
    watch: {
      ignored: (file) => {
        const relative = path.relative(projectRoot, file)
        return relative === '.local' || relative.startsWith(`.local${path.sep}`)
      },
    },
  },
})
let watcher
let desktop
let compiled = 0
let stopping = false

function requestRestart() {
  const current = desktop
  if (!current?.ready || current.restarting || current.generation === compiled) return
  current.restarting = true
  console.log('[桌面] 编译成功，正在重启…')
  current.process.send('lingtu:source-restart', (error) => {
    if (!error || stopping) return
    current.restarting = false
    console.error('[桌面] 无法发送重启请求，请检查运行日志。', error.message)
  })
}

function launch() {
  const output = openSync(stdout, 'a')
  const errors = openSync(stderr, 'a')
  let child
  try {
    child = spawn(electron, [desktopOutput, ...args], {
      env,
      stdio: ['ignore', output, errors, 'ipc'],
    })
  } finally {
    closeSync(output)
    closeSync(errors)
  }
  const current = {
    process: child,
    generation: compiled,
    ready: false,
    agreement: false,
    restarting: false,
    relaunch: false,
  }
  desktop = current
  child.on('message', (message) => {
    if (stopping) return
    if (message === 'lingtu:source-relaunch') current.relaunch = true
    if (message === 'lingtu:source-agreement') current.agreement = true
    if (message !== 'lingtu:source-ready') return
    current.ready = true
    console.log(`[桌面] 已启动，进程 ${child.pid}`)
    requestRestart()
  })
  child.once('error', (error) => console.error('[桌面] 启动失败。', error.message))
  child.once('close', (code) => {
    if (desktop === current) desktop = undefined
    if (stopping) return
    if (
      current.relaunch ||
      ((!current.agreement || current.ready) && compiled > current.generation)
    )
      launch()
    else if (code === 0) {
      if (!current.ready && !current.agreement) {
        process.exitCode = 1
        console.error('[桌面] 启动尚未完成，可能已有灵兔窗口使用同一资料目录，请退出后重试。')
      }
      void stop()
    } else console.error('[桌面] 已异常退出。修正源码并保存后可重试，详情见运行日志。')
  })
}

async function stop() {
  if (stopping) return
  stopping = true
  // Closing the private parent channel lets Electron run its normal shutdown.
  if (desktop?.process.connected) desktop.process.disconnect()
  await Promise.all([watcher?.dispose(), vite.close()])
}
process.once('SIGINT', () => void stop())
process.once('SIGTERM', () => void stop())

async function start() {
  await vite.listen()
  if (stopping) {
    await vite.close()
    return
  }
  const options = desktopBuildOptions({ includeSmoke: false, outdir: desktopOutput })
  const createdWatcher = await context({
    ...options,
    write: false,
    plugins: [
      {
        name: 'source-desktop-reload',
        setup(buildWatcher) {
          buildWatcher.onEnd(async (result) => {
            if (stopping || result.errors.length) return
            const preload = await build({ ...developerPreloadOptions(desktopOutput), write: false })
            if (stopping) return
            for (const file of [...result.outputFiles, ...preload.outputFiles]) {
              // A still-open window may load a preload during compilation.
              const temporary = file.path + '.source-build-tmp'
              try {
                writeFileSync(temporary, file.contents)
                renameSync(temporary, file.path)
              } finally {
                rmSync(temporary, { force: true })
              }
            }
            compiled++
            if (!desktop) launch()
            else requestRestart()
          })
        },
      },
    ],
  })
  if (stopping) {
    await createdWatcher.dispose()
    return
  }
  watcher = createdWatcher
  mkdirSync(desktopOutput, { recursive: true })
  const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'))
  writeFileSync(
    path.join(desktopOutput, 'package.json'),
    JSON.stringify({ name, version, main: 'main.cjs' }),
  )
  await watcher.watch()
  if (stopping) return
  console.log(`[源码] 界面已启用热更新（${devUrl}），主进程编译成功后自动重启。`)
  console.log(`[源码] 运行日志：${logDir}`)
}

try {
  await start()
} catch (error) {
  if (!stopping) {
    await stop()
    throw error
  }
}
