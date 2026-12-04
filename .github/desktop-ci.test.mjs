import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groupArgs, verifyGate } from './desktop-ci.mjs'

function results(tier = 'full', desktop = 'true', audio = 'true') {
  return {
    scope: { result: 'success', outputs: { tier, desktop, audio } },
    source: { result: 'success' },
    vitest: { result: tier === 'full' ? 'success' : 'skipped' },
    desktop: { result: 'success' },
    'stable-source': { result: 'skipped' },
  }
}

test('全量并行任务必须全部成功才准许打包', () => {
  verifyGate(results(), true, false)
  for (const id of ['source', 'scope', 'vitest', 'desktop']) {
    for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
      const jobs = results()
      jobs[id].result = result
      assert.throws(() => verifyGate(jobs, false, false))
    }
  }
})

test('仅允许跳过范围之外的任务，晋级仍须来源验证', () => {
  const jobs = results('targeted', 'false', 'false')
  jobs.desktop.result = 'skipped'
  verifyGate(jobs, false, false)
  assert.throws(() => verifyGate(jobs, true, false))
  assert.throws(() => verifyGate(jobs, false, true))
  for (const flag of ['audio', 'desktop']) {
    const required = structuredClone(jobs)
    required.scope.outputs[flag] = 'true'
    assert.throws(() => verifyGate(required, false, false))
  }
  const full = results()
  assert.throws(() => verifyGate(full, false, true))
  full['stable-source'].result = 'success'
  verifyGate(full, false, true)
})

test('商品学习独立执行，其他测试由互补的 Vitest 分片自动发现', () => {
  const [file] = groupArgs('product-learning')
  for (const shard of [1, 2, 3, 4]) {
    assert.deepEqual(groupArgs('remaining-' + shard), ['--exclude', file, '--shard', shard + '/4'])
  }
  assert.throws(() => groupArgs('remaining-5'))
  assert.throws(() => groupArgs('unexpected'))
})

test('五组实际收集的文件互斥，合并后覆盖当前项目的全部用例文件', async (t) => {
  const { createVitest, parseCLI, BaseSequencer } = await import('vitest/node')
  async function collect(args) {
    const { filter, options } = parseCLI(['vitest', 'run', ...args])
    const ctx = await createVitest('test', { ...options, watch: false })
    try {
      let specs = await ctx.globTestSpecs(filter)
      if (ctx.config.shard) specs = await new BaseSequencer(ctx).shard(specs)
      return specs.map((spec) => spec.moduleId)
    } finally {
      await ctx.close()
    }
  }
  const expected = await collect([])
  const covered = []
  for (const group of [
    'product-learning',
    'remaining-1',
    'remaining-2',
    'remaining-3',
    'remaining-4',
  ]) {
    const files = await collect(groupArgs(group))
    assert.ok(files.length > 0)
    if (group === 'product-learning') assert.equal(files.length, 1)
    t.diagnostic(group + ': ' + files.length)
    covered.push(...files)
  }
  assert.deepEqual(covered.sort(), expected.sort())
})
