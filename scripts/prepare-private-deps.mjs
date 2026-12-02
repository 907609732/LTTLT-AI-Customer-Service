#!/usr/bin/env node
/**
 * 私有依赖预检（构建期）。
 *
 * 客户端加载项按 config/private-deps.json 声明的平台独立校验：
 *   - 某平台组件齐全且校验通过 -> 整组入包，manifest 记录 platforms[<id>] = true
 *   - 某平台缺件/不完整 -> 该平台整组不入包，其余平台照常入包，出包不中断
 *   - 两者都缺也可以出包；只有显式要求（--require-platforms / 环境变量）时才失败
 *
 * 用法：
 *   node scripts/prepare-private-deps.mjs                    # 校验并汇总平台状态
 *   node scripts/prepare-private-deps.mjs --warn              # 同上，永远 exit 0
 *   node scripts/prepare-private-deps.mjs --stage             # 校验 + 恢复源码 + 暂存整组的平台组件
 *   node scripts/prepare-private-deps.mjs --stage --require-platforms=qianniu
 *   node scripts/prepare-private-deps.mjs --save-source       # 本地加载项写回私有仓库
 *
 * 查找顺序：LINGTU_PRIVATE_DEPS_DIR → <client>/../<候选> → <client>/../../<候选>
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const clientRoot = fileURLToPath(new URL('..', import.meta.url))
const manifestPath = path.join(clientRoot, 'config/private-deps.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
const addonsDir = process.env.LINGTU_ADDONS_DIR
  ? path.resolve(process.env.LINGTU_ADDONS_DIR)
  : path.join(clientRoot, 'message-addons')

const args = new Set(process.argv.slice(2))
const allowPartial = process.env.LINGTU_PRIVATE_DEPS_ALLOW_PARTIAL === '1'
const warnOnly = args.has('--warn') || allowPartial
const stage = args.has('--stage')
const saveSource = args.has('--save-source')
const requireArg = [...args].find((item) => item.startsWith('--require-platforms='))
const requiredPlatforms = (
  requireArg
    ? requireArg.slice('--require-platforms='.length)
    : (process.env.LINGTU_REQUIRE_ADDON_PLATFORMS ?? '')
)
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean)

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
  const bases = [path.resolve(clientRoot, '..'), path.resolve(clientRoot, '..', '..'), clientRoot]
  for (const name of manifest.rootCandidates) {
    for (const base of bases) {
      const candidate = path.join(base, name)
      if (exists(candidate)) return candidate
    }
  }
  return undefined
}

function expectedRoot() {
  return path.join(path.resolve(clientRoot, '..', '..'), manifest.rootCandidates[0])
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

function describe(item) {
  const result = item.result
  if (result.state === 'missing') return '文件不存在'
  if (result.state === 'incomplete') return `不完整（${result.actual}，要求 ${result.need}）`
  if (result.state === 'mismatch') return `哈希不符（实际 ${result.actual}）`
  return '类型不符'
}

function reportProblems(problems) {
  if (!problems.length) return
  const lines = ['', '私有依赖检查：以下条目未通过（只影响所属平台，不阻断出包）', '']
  for (const item of problems) {
    lines.push(`  · ${item.entry.label}`)
    lines.push(`      期望：${item.result.target}`)
    lines.push(`      现状：${describe(item)}`)
  }
  lines.push('')
  console.warn(lines.join('\n'))
}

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
        if (!fs.readFileSync(from).equals(fs.readFileSync(to))) summary.kept.push(rel)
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

/**
 * 显式要求某些平台必须入包时的统一判定。
 *
 * 任何提前返回的分支（工作树没有加载项、私有依赖仓库缺失）都必须经过这里：
 * 标称"必须含千牛"的交付任务不能带着空清单成功退出。
 */
function failOnUnmetRequired(available = {}) {
  if (warnOnly || !requiredPlatforms.length) return
  const unmet = requiredPlatforms.filter((id) => available[id] !== true)
  if (!unmet.length) return
  console.error(`✗ 要求入包的平台缺件：${unmet.join(', ')}`)
  process.exit(1)
}

function writeEmptyStage() {
  const stageDir = path.join(clientRoot, manifest.stageDir)
  fs.rmSync(stageDir, { recursive: true, force: true })
  fs.mkdirSync(stageDir, { recursive: true })
  fs.writeFileSync(
    path.join(stageDir, 'manifest.json'),
    JSON.stringify(
      { generatedAt: new Date().toISOString(), source: null, platforms: {}, items: [] },
      null,
      2,
    ) + '\n',
    'utf8',
  )
}

function main() {
  const root = resolveRoot()

  if (saveSource) {
    if (typeof root !== 'string') {
      console.error('✗ 找不到私有依赖仓库，无法写回。')
      process.exit(1)
    }
    if (!exists(addonsDir)) {
      console.error('✗ 本地没有 message-addons/，无法反向同步。')
      process.exit(1)
    }
    fs.cpSync(addonsDir, path.join(root, 'source/message-addons'), {
      recursive: true,
      force: true,
    })
    console.log(`✓ 已把 message-addons/ 写回 ${path.join(root, 'source')}`)
    return
  }

  const sourceDir = typeof root === 'string' ? path.join(root, 'source/message-addons') : undefined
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

  if (!exists(addonsDir)) {
    console.log(
      '· 本工作树未启用平台消息加载项（无 message-addons/，私有仓库也没有源码），跳过校验。',
    )
    if (stage) writeEmptyStage()
    failOnUnmetRequired({})
    return
  }

  if (typeof root === 'object' && root.missing) {
    console.warn(`⚠ LINGTU_PRIVATE_DEPS_DIR 指向的目录不存在：${root.missing}`)
    if (stage) writeEmptyStage()
    failOnUnmetRequired({})
    return
  }
  if (!root) {
    console.warn(`⚠ 找不到私有依赖仓库（期望：${expectedRoot()}）`)
    if (stage) writeEmptyStage()
    failOnUnmetRequired({})
    return
  }

  const results = manifest.entries.map((entry) => ({ entry, result: inspect(root, entry) }))
  const problems = results.filter((item) => item.result.state !== 'ok')
  reportProblems(problems)

  // 按平台聚合：整组齐全才算该平台可用。
  const platformIds = Object.keys(manifest.platforms ?? {})
  const platforms = Object.fromEntries(
    platformIds.map((id) => {
      const entries = results.filter((item) => item.entry.platform === id)
      const missing = entries.filter((item) => item.result.state !== 'ok')
      return [id, { label: manifest.platforms[id].label, total: entries.length, missing }]
    }),
  )

  for (const id of platformIds) {
    const info = platforms[id]
    if (info.missing.length)
      console.log(
        `· ${info.label}：缺少 ${info.missing.length}/${info.total} 项，本次不入包（${info.missing.map((item) => item.entry.id).join(', ')}）`,
      )
    else console.log(`✓ ${info.label}：组件齐全，本次入包`)
  }

  if (!stage) {
    failOnUnmetRequired(
      Object.fromEntries(platformIds.map((id) => [id, platforms[id].missing.length === 0])),
    )
    return
  }

  const stageDir = path.join(clientRoot, manifest.stageDir)
  fs.rmSync(stageDir, { recursive: true, force: true })
  fs.mkdirSync(stageDir, { recursive: true })
  const manifestOut = {
    generatedAt: new Date().toISOString(),
    source: root,
    platforms: Object.fromEntries(
      platformIds.map((id) => [id, platforms[id].missing.length === 0]),
    ),
    items: [],
  }
  for (const { entry, result } of results) {
    if (result.state !== 'ok') continue
    if (entry.stage === false) continue
    if (entry.platform && platforms[entry.platform]?.missing.length) continue
    const target = path.join(stageDir, entry.path)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(result.target, target, { recursive: true })
    manifestOut.items.push({
      id: entry.id,
      platform: entry.platform ?? null,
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
  const included = platformIds.filter((id) => manifestOut.platforms[id])
  console.log(
    included.length
      ? `✓ 已暂存到 ${path.relative(clientRoot, stageDir)}：${included.join(', ')}（${manifestOut.items.length} 项）`
      : `✓ 已暂存到 ${path.relative(clientRoot, stageDir)}：本次不含任何加载项（${manifestOut.items.length} 项）`,
  )

  failOnUnmetRequired(
    Object.fromEntries(platformIds.map((id) => [id, platforms[id].missing.length === 0])),
  )
}

main()
