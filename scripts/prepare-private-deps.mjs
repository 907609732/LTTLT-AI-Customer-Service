#!/usr/bin/env node
/**
 * 私有依赖预检（构建期）。
 *
 * 契约：千牛与京麦的接入组件只来自私有仓库 LTTLT-AI-Customer-Service-Private-Deps，
 * 客户端仓库不分发、不缓存、不提交这些二进制。清单见 config/private-deps.json。
 *
 * 用法：
 *   node scripts/prepare-private-deps.mjs                 # 只检查（缺失即失败）
 *   node scripts/prepare-private-deps.mjs --warn           # 只检查，缺失仅告警（日常 vite 构建）
 *   node scripts/prepare-private-deps.mjs --stage          # 检查 + 复制到 .local/private-deps
 *   node scripts/prepare-private-deps.mjs --stage --warn   # 尝试复制，缺失仍只告警
 *
 * 查找顺序：LINGTU_PRIVATE_DEPS_DIR → <client>/../<候选目录名> → <client>/private-deps
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const clientRoot = fileURLToPath(new URL('..', import.meta.url))
const manifestPath = path.join(clientRoot, 'config', 'private-deps.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

const args = new Set(process.argv.slice(2))
// 逃生门：仅本地临时构建用。默认严格，缺件一律拒绝出包。
const allowPartial = process.env.LINGTU_PRIVATE_DEPS_ALLOW_PARTIAL === '1'
const warnOnly = args.has('--warn') || allowPartial
const stage = args.has('--stage')
// 反向同步：把本地改过的 message-addons 写回私有仓库（改动加载项后必须执行）。
const saveSource = args.has('--save-source')

function exists(target) {
  return fs.existsSync(target)
}

function sha256Of(file) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(file))
  return hash.digest('hex').toUpperCase()
}

function resolveRoot() {
  const explicit = process.env.LINGTU_PRIVATE_DEPS_DIR
  if (explicit) {
    const resolved = path.resolve(explicit)
    if (exists(resolved)) return resolved
    return { missing: resolved }
  }
  // 依赖仓库既可能放在工程上一级（AI电商客服软件/xxx），也可能与其同级（Plastic SCM/xxx）。
  const bases = [path.resolve(clientRoot, '..'), path.resolve(clientRoot, '..', '..'), clientRoot]
  for (const name of manifest.rootCandidates) {
    for (const base of bases) {
      const candidate = path.join(base, name)
      if (exists(candidate)) return candidate
    }
  }
  return undefined
}

function expectedRoot(entry) {
  return path.join(path.resolve(clientRoot, '..', '..'), entry.name)
}

function countDir(dir) {
  let entries = 0
  let bytes = 0
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      if (item.isDirectory()) stack.push(path.join(current, item.name))
      else if (item.isFile()) {
        entries += 1
        bytes += fs.statSync(path.join(current, item.name)).size
      }
    }
  }
  return { entries, bytes }
}

function inspect(root, entry) {
  const target = path.join(root, entry.path)
  if (!exists(target)) return { state: 'missing', target }
  const stat = fs.statSync(target)
  if (entry.kind === 'dir') {
    if (!stat.isDirectory()) return { state: 'wrong-type', target, actual: 'file' }
    const { entries, bytes } = countDir(target)
    if (entry.minEntries && entries < entry.minEntries)
      return {
        state: 'incomplete',
        target,
        actual: `${entries} 个文件`,
        need: `≥${entry.minEntries} 个`,
      }
    if (entry.minBytes && bytes < entry.minBytes)
      return {
        state: 'incomplete',
        target,
        actual: `${(bytes / 1048576).toFixed(1)} MB`,
        need: `≥${(entry.minBytes / 1048576).toFixed(1)} MB`,
      }
    return { state: 'ok', target }
  }
  if (!stat.isFile()) return { state: 'wrong-type', target, actual: 'directory' }
  if (entry.sha256) {
    const actual = sha256Of(target)
    if (actual !== entry.sha256.toUpperCase())
      return { state: 'mismatch', target, actual, expected: entry.sha256 }
  }
  return { state: 'ok', target }
}

function report(problems, blocking) {
  const lines = []
  lines.push('')
  lines.push(
    blocking
      ? '✗ 私有依赖不完整，无法打包构建。'
      : '⚠ 私有依赖不完整：开发构建继续，打包会被拒绝。',
  )
  lines.push('')
  for (const item of problems) {
    lines.push(`  · ${item.entry.label}`)
    lines.push(`      期望：${item.result.target}`)
    if (item.result.state === 'missing') lines.push('      现状：文件不存在')
    else if (item.result.state === 'incomplete')
      lines.push(`      现状：不完整（${item.result.actual}，要求 ${item.result.need}）`)
    else if (item.result.state === 'mismatch')
      lines.push(`      现状：哈希不符（实际 ${item.result.actual}）`)
    else lines.push('      现状：类型不符')
    if (item.result.expected) lines.push(`      基线：${item.result.expected}`)
  }
  lines.push('')
  lines.push('获取方式（需要仓库读权限）：')
  lines.push(`  git clone ${manifest.repository} "${path.basename(manifest.rootCandidates[0])}"`)
  lines.push('  或设置环境变量 LINGTU_PRIVATE_DEPS_DIR 指向已有副本。')
  lines.push('')
  lines.push('说明：千牛与京麦的接入组件只从私有依赖仓库取得；缺件时不会生成安装包，')
  lines.push('      也不会退化成"能装但不能连店铺"的半成品。')
  lines.push('')
  console[blocking ? 'error' : 'warn'](lines.join('\n'))
}

function main() {
  const addonsDir = path.join(clientRoot, 'message-addons')
  if (!exists(addonsDir)) {
    console.log('· 当前工作树未启用平台消息加载项（message-addons/ 不存在），跳过私有依赖校验。')
    return
  }
  const root = resolveRoot()
  if (typeof root === 'object' && root.missing) {
    report(
      [
        {
          entry: { label: '私有依赖根目录（LINGTU_PRIVATE_DEPS_DIR）' },
          result: { state: 'missing', target: root.missing },
        },
      ],
      !warnOnly,
    )
    if (!warnOnly) process.exit(1)
    return
  }
  if (!root) {
    report(
      [
        {
          entry: { label: '私有依赖仓库目录' },
          result: { state: 'missing', target: expectedRoot({ name: manifest.rootCandidates[0] }) },
        },
      ],
      !warnOnly,
    )
    if (!warnOnly) process.exit(1)
    return
  }

  const results = manifest.entries.map((entry) => ({ entry, result: inspect(root, entry) }))
  const problems = results.filter((item) => item.result.state !== 'ok')

  if (saveSource) {
    const local = path.join(clientRoot, 'message-addons')
    if (!exists(local)) {
      console.error('✗ 本地没有 message-addons/，无法反向同步。')
      process.exit(1)
    }
    fs.cpSync(local, path.join(root, 'source', 'message-addons'), {
      recursive: true,
      force: true,
    })
    console.log(`✓ 已把 message-addons/ 写回 ${path.join(root, 'source')}`)
    return
  }

  if (problems.length) {
    report(problems, !warnOnly)
    if (!warnOnly) process.exit(1)
  } else {
    console.log(`✓ 私有依赖完整：${root}（${results.length} 项）`)
  }

  if (!stage) return

  // 消息加载项源码同样来自私有仓库：覆盖复制到 client/message-addons（该目录被 .gitignore 忽略）。
  const sourceDir = path.join(root, 'source', 'message-addons')
  if (exists(sourceDir)) {
    fs.cpSync(sourceDir, path.join(clientRoot, 'message-addons'), {
      recursive: true,
      force: true,
    })
    console.log('✓ 已同步消息加载项源码到 message-addons/')
  }

  const stageDir = path.join(clientRoot, manifest.stageDir)
  fs.rmSync(stageDir, { recursive: true, force: true })
  fs.mkdirSync(stageDir, { recursive: true })
  const manifestOut = { generatedAt: new Date().toISOString(), source: root, items: [] }
  for (const { entry, result } of results) {
    if (result.state !== 'ok') continue
    const target = path.join(stageDir, entry.path)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(result.target, target, { recursive: true })
    manifestOut.items.push({
      id: entry.id,
      path: entry.path,
      kind: entry.kind,
      sha256: entry.sha256 ?? null,
    })
  }
  fs.writeFileSync(
    path.join(stageDir, 'manifest.json'),
    JSON.stringify(manifestOut, null, 2) + '\n',
    'utf8',
  )
  const staged = manifestOut.items.length
  if (problems.length) {
    console.error(
      `⚠ 已暂存 ${staged} 项；缺失项未暂存，安装包将不含对应平台` +
        (allowPartial ? '（LINGTU_PRIVATE_DEPS_ALLOW_PARTIAL=1）。' : '。'),
    )
  } else {
    console.log(`✓ 已暂存到 ${path.relative(clientRoot, stageDir)}（${staged} 项）`)
  }
  if (problems.length && !warnOnly) process.exit(1)
}

main()
