import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyGate } from './desktop-ci.mjs'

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
