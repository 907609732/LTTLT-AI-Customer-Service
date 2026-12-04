import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateShards, verifyGate } from './desktop-ci.mjs'

test('打包前逐项复核，正式版只接受完整成功的验证', () => {
  const steps = Object.fromEntries(
    [
      'impact',
      'rules',
      'private_deps',
      'full',
      'desktop',
      'knowledge',
      'assist',
      'audio',
      'targeted',
      'build',
      'types',
    ].map((id) => [id, { outcome: 'success' }]),
  )
  verifyGate({ tier: 'full' }, steps, true)
  verifyGate({ tier: 'targeted', audio: true, desktop: true }, steps, false)
  assert.throws(() => verifyGate({ tier: 'targeted' }, steps, true))
  assert.throws(() => verifyGate({ tier: 'unknown' }, steps, false))
  for (const id of ['full', 'desktop', 'knowledge', 'assist', 'audio', 'private_deps']) {
    assert.throws(() =>
      verifyGate({ tier: 'full' }, { ...steps, [id]: { outcome: 'skipped' } }, true),
    )
  }
  assert.throws(() =>
    verifyGate(
      { tier: 'targeted', audio: true },
      { ...steps, audio: { outcome: 'failure' } },
      false,
    ),
  )
})

test('全量档位必须通过三分片矩阵，定向档位必须跳过矩阵', () => {
  for (const tier of ['full', 'targeted']) {
    const plan = { tier, current: 'abc' }
    const expected = tier === 'full' ? 'success' : 'skipped'
    validateShards(plan, 'abc', 'success', expected)
    assert.throws(() => validateShards(plan, 'abc', 'failure', expected))
    assert.throws(() => validateShards(plan, 'previous', 'success', expected))
    for (const result of ['success', 'skipped', 'cancelled', 'failure', undefined]) {
      if (result !== expected) assert.throws(() => validateShards(plan, 'abc', 'success', result))
    }
  }
})
