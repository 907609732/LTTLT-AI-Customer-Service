import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const legacyPaths = [
  'dist',
  'dist-electron',
  'dist-electron.previous',
  'artifacts',
  'coverage',
  'release',
  'server/.upstream',
  'server/bin',
  'server/artifacts',
]

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false })
}

function assertDirectory(directory) {
  const entry = stat(directory)
  if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) {
    throw new Error('Expected a real directory: ' + directory)
  }
}

export function warnLegacyOutputs(root = repoRoot) {
  const existing = legacyPaths.filter((relative) => stat(path.join(root, relative)))
  if (existing.length) {
    console.warn('旧生成目录仍在：' + existing.join(', '))
    console.warn('新生成物写入 .local/。运行 npm run migrate:local 可归档旧目录。')
  }
}

export function migrateLegacyOutputs(root = repoRoot) {
  const existing = legacyPaths.filter((relative) => stat(path.join(root, relative)))
  if (!existing.length) return undefined

  assertDirectory(path.join(root, 'server'))
  assertDirectory(path.join(root, '.local'))
  const archive = path.join(root, '.local', 'archive')
  assertDirectory(archive)
  for (const relative of existing) {
    assertDirectory(path.join(root, relative))
    const tracked = execFileSync('git', ['ls-files', '--', relative], {
      cwd: root,
      encoding: 'utf8',
    })
    if (tracked) throw new Error('Refusing to archive tracked files: ' + relative)
  }

  fs.mkdirSync(archive, { recursive: true })
  const date = new Date().toISOString().replace(/[:.]/g, '-')
  const destination = fs.mkdtempSync(path.join(archive, 'legacy-' + date + '-'))
  for (const relative of existing) {
    const source = path.join(root, relative)
    const target = path.join(destination, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    try {
      fs.renameSync(source, target)
    } catch (error) {
      throw new Error('无法搬迁 ' + source + '。已移动的文件保存在 ' + destination, {
        cause: error,
      })
    }
    console.log(relative + ' → ' + target)
  }
  return destination
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--warn')) warnLegacyOutputs()
  else if (!migrateLegacyOutputs()) console.log('没有需要归档的旧生成目录。')
}
