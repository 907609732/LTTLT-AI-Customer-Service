import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fullVitestArgs, resolvePlan, verifyGate } from './desktop-ci.mjs'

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

test('全量 Vitest 只接受三组分片，并支持本地直接运行全部用例', () => {
  const full = ['node_modules/vitest/vitest.mjs', 'run']
  assert.deepEqual(fullVitestArgs(), full)
  for (const index of [1, 2, 3]) {
    assert.deepEqual(fullVitestArgs(`${index}/3`), [...full, `--shard=${index}/3`])
  }
  for (const invalid of ['0/3', '4/3', '1/2', '--passWithNoTests']) {
    assert.throws(() => fullVitestArgs(invalid))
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

test('所属用例仍有效时保留定向范围，文件缺失时回退完整验证', async () => {
  const plan = {
    tier: 'targeted',
    tests: ['tests/首页打开.test.ts'],
    related: [],
    desktop: false,
    audio: false,
  }
  assert.deepEqual(await resolvePlan(plan), plan)
  const fallback = await resolvePlan({ ...plan, tests: ['tests/nonexistent-owning.test.ts'] })
  assert.equal(fallback.tier, 'full')
  assert.equal(fallback.desktop, true)
  assert.equal(fallback.audio, true)
})
