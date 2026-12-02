#!/usr/bin/env node
/**
 * 私有依赖预检（构建期）。
 *
 * 契约：千牛与京麦的消息加载项只来自私有仓库 LTTLT-AI-Customer-Service-Private-Deps，
 * 客户端仓库不分发、不缓存这些二进制与源码。清单见 config/private-deps.json。
 *
 * 用法：
 *   node scripts/prepare-private-deps.mjs                 # 只检查（缺失即失败）
 *   node scripts/prepare-private-deps.mjs --warn           # 只检查，缺失仅告警（日常 vite 构建）
 *   node scripts/prepare-private-deps.mjs --stage          # 检查 + 恢复加载项源码 + 暂存二进制
 *   node scripts/prepare-private-deps.mjs --save-source    # 把本地 message-addons 写回私有仓库
 *
 * 查找顺序：LINGTU_PRIVATE_DEPS_DIR → <client>/../<候选目录名> → <client>/../../<候选目录名>
 *
 * 三条纪律：
 *   1. 干净工作树也必须能恢复加载项：仓库里有 source/message-addons 就先恢复，再判断要不要校验。
 *   2. 本地改过的加载项不被覆盖：同路径内容不同视为本地新改动，保留并提示先 --save-source。
 *   3. 私有源码不进安装包：清单条目 stage:false 的只恢复、不暂存。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const clientRoot = fileURLToPath(new URL('..', import.meta.url))
const manifestPath = path.join(clientRoot, 'config/private-deps.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
const addonsDir = path.join(clientRoot, 'message-addons')

const args = new Set(process.argv.slice(2))
// 逃生门：仅本地临时构建用。默认严格，缺件一律拒绝出包。
const allowPartial = process.env.LINGTU_PRIVATE_DEPS_ALLOW_PARTIAL === '1'
const warnOnly = args.has('--warn') || allowPartial
const stage = args.has('--stage')
const saveSource = args.has('--save-source')

function exists(target) {
  return Boolean(target) && fs.existsSync(target)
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
    return exists(resolved) ? resolved : { missing: resolved }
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

/**
 * 把私有仓库的加载项源码同步到本地。
 *
 * 默认保护本地改动：目标文件已存在且内容不同时保留本地版本并提示，
 * 只有显式 --force-restore 才覆盖。返回 { copied, kept }。
 */
function restoreSource(sourceDir, { force = false } = {}) {
  const summary = { copied: 0, kept: [] }
  const walk = (current) => {
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const from = path.join(current, item.name)
      const rel = path.relative(sourceDir, from)
      const to = path.join(addonsDir, rel)
      if (item.isDirectory()) {
        fs.mkdirSync(to, { recursive: true })
        walk(from)
        continue
      }
      if (!item.isFile()) continue
      if (exists(to) && !force) {
        const same = fs.readFileSync(from).equals(fs.readFileSync(to))
        if (!same) {
          summary.kept.push(rel)
          continue
        }
        continue
      }
      fs.mkdirSync(path.dirname(to), { recursive: true })
      fs.copyFileSync(from, to)
      summary.copied += 1
    }
  }
  walk(sourceDir)
  return summary
}

function main() {
  const root = resolveRoot()

  // ---- 反向同步优先：本地改动写回私有仓库 ----
  if (saveSource) {
    if (typeof root !== 'string') {
      console.error('✗ 找不到私有依赖仓库，无法写回。')
      process.exit(1)
    }
    if (!exists(addonsDir)) {
      console.error('✗ 本地没有 message-addons/，无法反向同步。')
      process.exit(1)
    }
    fs.cpSync(addonsDir, path.join(root, 'source', 'message-addons'), {
      recursive: true,
      force: true,
    })
    console.log(`✓ 已把 message-addons/ 写回 ${path.join(root, 'source')}`)
    return
  }

  // ---- 干净工作树必须先能恢复加载项 ----
  const sourceDir =
    typeof root === 'string' ? path.join(root, 'source', 'message-addons') : undefined
  if (exists(sourceDir) && (stage || !exists(addonsDir))) {
    const restored = restoreSource(sourceDir, { force: args.has('--force-restore') })
    if (restored.copied) console.log(`✓ 已从私有仓库恢复加载项源码（${restored.copied} 个文件）`)
    if (restored.kept.length)
      console.warn(
        `⚠ 本地有 ${restored.kept.length} 个加载项文件与仓库不同，未覆盖：` +
          `${restored.kept.slice(0, 3).join(', ')}${restored.kept.length > 3 ? ' …' : ''}。` +
          '确认改动后用 npm run private:save 写回仓库。',
      )
  }

  // ---- 两边都没有加载项：干净的公开工作树（含 CI），直接跳过 ----
  if (!exists(addonsDir)) {
    console.log(
      '· 本工作树未启用平台消息加载项（无 message-addons/，私有仓库也没有源码），跳过校验。',
    )
    // 仍然产出一个空的暂存目录：打包配置把它当 extraResources 来源，缺失会让 builder 报错。
    if (stage) {
      const stageDir = path.join(clientRoot, manifest.stageDir)
      fs.rmSync(stageDir, { recursive: true, force: true })
      fs.mkdirSync(stageDir, { recursive: true })
      fs.writeFileSync(
        path.join(stageDir, 'manifest.json'),
        JSON.stringify(
          { generatedAt: new Date().toISOString(), source: null, items: [] },
          null,
          2,
        ) + '\n',
        'utf8',
      )
    }
    return
  }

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

  if (problems.length) {
    report(problems, !warnOnly)
    if (!warnOnly) process.exit(1)
  } else {
    console.log(`✓ 私有依赖完整：${root}（${results.length} 项）`)
  }

  if (!stage) return

  // ---- 暂存：只放二进制，stage:false 的（源码）不进安装包 ----
  const stageDir = path.join(clientRoot, manifest.stageDir)
  fs.rmSync(stageDir, { recursive: true, force: true })
  fs.mkdirSync(stageDir, { recursive: true })
  const manifestOut = { generatedAt: new Date().toISOString(), source: root, items: [] }
  for (const { entry, result } of results) {
    if (result.state !== 'ok') continue
    if (entry.stage === false) continue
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
    console.log(`✓ 已暂存到 ${path.relative(clientRoot, stageDir)}（${staged} 项二进制）`)
  }
  if (problems.length && !warnOnly) process.exit(1)
}

main()
