import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { findBaseline } from './desktop-baseline.mjs'
import { selectImpact } from './desktop-impact.mjs'

const output = '.local/artifacts/desktop-impact'
const planFile = path.join(output, 'plan.json')
const run = (args) => execFileSync(process.execPath, args, { stdio: 'inherit' })

// Use Vitest's related dependency graph, then run its union with the explicit owning suites once.
export async function resolveSuites(plan) {
  const suites = new Set(plan.tests)
  if (!suites.size || [...suites].some((file) => !fs.statSync(file).isFile()))
    throw Error('所属测试文件缺失')
  if (plan.related.length) {
    const { createVitest } = await import('vitest/node')
    const ctx = await createVitest('test', { watch: false, related: plan.related })
    try {
      // Lazy route registries import every page. For isolated visual assets, search
      // the owning suites only; unrelated navigation tests also load that registry.
      const visualOnly = plan.files.every((file) =>
        /^(src\/UI\/(icons|images)\/|src\/modules\/auxiliary\/assist-center\.css$|package(-lock)?\.json$)/.test(
          file,
        ),
      )
      const candidates = await ctx.globTestSpecs(visualOnly ? plan.tests : undefined)
      for (const spec of await ctx.filterTestsBySource(candidates))
        suites.add(path.relative(process.cwd(), spec.moduleId).split(path.sep).join('/'))
    } finally {
      await ctx.close()
    }
  }
  return [...suites].sort()
}

export function verifyGate(plan, steps, release) {
  if (!['full', 'targeted'].includes(plan.tier) || (release && plan.tier !== 'full'))
    throw Error('构建档位无效')
  const required =
    plan.tier === 'full'
      ? ['full', 'desktop', 'knowledge', 'assist', 'audio']
      : [
          'types',
          'targeted',
          'build',
          ...(plan.desktop ? ['assist'] : []),
          ...(plan.audio ? ['audio'] : []),
        ]
  for (const id of ['rules', 'impact', 'private_deps', ...required])
    if (steps[id]?.outcome !== 'success') throw Error('缺少成功验证：' + id)
}

export function validateShards(plan, sha, planResult, result) {
  if (planResult !== 'success') throw Error('验证范围选择未成功')
  if (plan.current !== sha || !['full', 'targeted'].includes(plan.tier))
    throw Error('验证计划与当前提交或档位不符')
  if (result !== (plan.tier === 'full' ? 'success' : 'skipped'))
    throw Error('Vitest 分片状态与验证档位不符：' + result)
}

async function main() {
  if (process.argv[2] === 'select') {
    const current = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    if (current !== process.env.GITHUB_SHA) throw Error('检出的提交与本次构建 SHA 不一致')
    const release = process.env.GITHUB_REF === 'refs/heads/main'
    const baseline = await findBaseline()
    let plan = selectImpact({ baseline: baseline.sha, current, release })
    if (plan.tier === 'targeted') {
      try {
        plan.tests = await resolveSuites(plan)
      } catch (error) {
        console.warn('Vitest 相关测试解析失败', error.message)
        plan = { ...selectImpact({ current, release }), reason: '测试映射或依赖图不可用，执行全量' }
      }
    }
    const report = { ...plan, current, baseline: baseline.sha, baselineReason: baseline.reason }
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'plan=' + JSON.stringify(report) + '\n')
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'tier=' + plan.tier + '\n')
    console.log(report)
  } else if (process.argv[2] === 'restore') {
    const report = JSON.parse(process.env.VALIDATION_PLAN)
    validateShards(
      report,
      process.env.GITHUB_SHA,
      process.env.PLAN_RESULT,
      process.env.VITEST_RESULT,
    )
    fs.mkdirSync(output, { recursive: true })
    fs.writeFileSync(planFile, JSON.stringify(report, null, 2))
    console.log(report)
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      ['tier', 'audio', 'desktop'].map((name) => name + '=' + report[name]).join('\n') + '\n',
    )
  } else if (process.argv[2] === 'targeted') {
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'))
    if (plan.tier !== 'targeted' || !plan.tests.length) throw Error('缺少定向验证范围')
    const format = plan.files.filter((file) => /\.(ts|vue|css|json)$/.test(file))
    if (format.length)
      run([
        'node_modules/prettier/bin/prettier.cjs',
        '--check',
        '--config',
        'config/prettier.json',
        ...format,
      ])
    const lint = plan.files.filter((file) => /\.(ts|vue)$/.test(file))
    if (lint.length)
      run(['node_modules/eslint/bin/eslint.js', '--config', 'config/eslint.config.mjs', ...lint])
    run(['scripts/check-boundaries.mjs'])
    const resultFile = path.join(output, 'vitest.json')
    run([
      'node_modules/vitest/vitest.mjs',
      'run',
      ...plan.tests,
      '--reporter=default',
      '--reporter=json',
      '--outputFile.json=' + resultFile,
    ])
    const results = JSON.parse(fs.readFileSync(resultFile, 'utf8')).testResults
    const executed = new Set(
      results
        .filter((row) => row.assertionResults.some((test) => test.status === 'passed'))
        .map((row) => path.relative(process.cwd(), row.name).split(path.sep).join('/')),
    )
    if (plan.tests.some((file) => !executed.has(file)))
      throw Error('至少一个选定测试文件未实际通过测试')
  } else if (process.argv[2] === 'gate') {
    verifyGate(
      JSON.parse(fs.readFileSync(planFile, 'utf8')),
      JSON.parse(process.env.STEP_RESULTS),
      process.env.GITHUB_REF === 'refs/heads/main',
    )
  } else if (process.argv[2] === 'summary') {
    const steps = JSON.parse(process.env.STEP_RESULTS)
    const plan = fs.existsSync(planFile) ? JSON.parse(fs.readFileSync(planFile, 'utf8')) : {}
    const rows = [
      '## Windows 桌面验证',
      '',
      '当前提交 ' + process.env.GITHUB_SHA,
      '基线 ' + (plan.baseline || '无'),
      '档位 ' + (plan.tier || '选择未完成'),
      '原因 ' +
        [plan.baselineReason, plan.reason]
          .filter(Boolean)
          .join('；')
          .replace(/[\r\n<>]/g, ' '),
      '',
      '| 验证 | 结果 |',
      '| --- | --- |',
      ...Object.entries(steps).map(([name, value]) => '| ' + name + ' | ' + value.outcome + ' |'),
    ]
    const resultFile = path.join(output, 'vitest.json')
    if (fs.existsSync(resultFile)) {
      const suites = JSON.parse(fs.readFileSync(resultFile, 'utf8')).testResults
      rows.push(
        '',
        'Vitest 文件与实际结果',
        '',
        ...suites.map(
          (row) =>
            '- ' +
            path.relative(process.cwd(), row.name).split(path.sep).join('/') +
            ' (' +
            row.status +
            ')',
        ),
      )
    }
    if (steps.full?.outcome && steps.full.outcome !== 'skipped')
      rows.push('', '完整源码检查：三份 Vitest 分片均已通过，源码检查和上游测试结果见上表')
    if (steps.desktop?.outcome && steps.desktop.outcome !== 'skipped')
      rows.push('桌面回归：npm run test:desktop')
    if (steps.knowledge?.outcome && steps.knowledge.outcome !== 'skipped')
      rows.push('知识库专项：verify-knowledge-manager.mjs、verify-knowledge-ingestion.mjs')
    rows.push('成品验收 npm run test:packaged：' + (steps.smoke?.outcome || '未执行'))
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      rows.join('\n\n').replace(/\|\n\n\|/g, '|\n|') + '\n',
    )
  } else {
    throw Error('Unknown desktop CI command')
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
