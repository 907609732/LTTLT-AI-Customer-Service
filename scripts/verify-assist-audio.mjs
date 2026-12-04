import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import electron from 'electron'

const root = fileURLToPath(new URL('../', import.meta.url))
const assets = path.join(root, '.local/build/dist/assets')
const directory = path.join(root, '.local/artifacts/assist-audio')
fs.mkdirSync(directory, { recursive: true })
const run = fs.mkdtempSync(path.join(directory, 'run-'))

try {
  const renderer = await build({
    entryPoints: [path.join(root, 'src/modules/auxiliary/services/assist-sound.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'assistAudio',
    write: false,
    plugins: [
      {
        name: 'verify-built-audio',
        setup(builder) {
          builder.onResolve({ filter: /^@\/UI\/audio\/.+\.wav$/ }, ({ path: source }) => ({
            path: source.slice(2),
            namespace: 'built-audio',
          }))
          builder.onLoad({ filter: /.*/, namespace: 'built-audio' }, ({ path: source }) => {
            const input = fs.readFileSync(path.join(root, 'src', source))
            const candidates = fs
              .readdirSync(assets)
              .filter(
                (name) =>
                  name.endsWith('.wav') && fs.readFileSync(path.join(assets, name)).equals(input),
              )
            if (candidates.length !== 1) throw Error('Missing or ambiguous built sound: ' + source)
            return {
              contents: pathToFileURL(path.join(assets, candidates[0])).href,
              loader: 'text',
            }
          })
        },
      },
    ],
  })
  fs.writeFileSync(path.join(run, 'service.js'), renderer.outputFiles[0].text)
  fs.writeFileSync(
    path.join(run, 'index.html'),
    '<!doctype html><script src="service.js"></script>',
  )
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const result = spawnSync(
    electron,
    [fileURLToPath(new URL('./assist-audio-fixture.mjs', import.meta.url)), run],
    {
      cwd: root,
      env,
      stdio: 'inherit',
      windowsHide: true,
      timeout: 60000,
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw Error('Electron audio verification failed: ' + result.status)
} finally {
  fs.rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
