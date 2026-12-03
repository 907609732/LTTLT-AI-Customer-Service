import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { findBaseline } from './desktop-baseline.mjs'

const sha = 'a'.repeat(40)
const env = {
  GITHUB_REF: 'refs/heads/trunk',
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REPOSITORY: 'example/client',
  GITHUB_RUN_NUMBER: '20',
  GITHUB_RUN_ID: '200',
}
const run = {
  head_sha: sha,
  head_branch: 'trunk',
  head_repository: { full_name: 'example/client' },
  path: '.github/workflows/lingtu-ai-desktop.yml',
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  run_number: 19,
  id: 190,
  run_attempt: 2,
}
const steps = [
  'Package NSIS installer and ZIP in the cloud',
  'Inspect archive and launch the real packaged application',
  'Record exact source and checksums',
  'Keep build artifacts',
].map((name) => ({ name, conclusion: 'success' }))
const artifact = { name: 'lingtu-ai-windows-' + sha, expired: false, size_in_bytes: 100 }
const repoApi =
  ({ runs = [run], jobSteps = steps, artifacts = [artifact] } = {}) =>
  (path) => {
    if (path.includes('workflows/')) return { workflow_runs: runs }
    if (path.includes('/190/attempts/2/jobs'))
      return { jobs: [{ name: 'windows', conclusion: 'success', steps: jobSteps }] }
    if (path.includes('/190/artifacts?')) return { artifacts }
    throw Error('unexpected request')
  }

test('uses previous same-branch source build, skipping PR, fork, current and later runs', async () => {
  const api = repoApi({
    runs: [
      { ...run, id: 210, run_number: 21 },
      { ...run, id: 200, run_number: 20 },
      { ...run, event: 'pull_request' },
      { ...run, head_branch: 'other' },
      { ...run, head_repository: { full_name: 'fork/client' } },
      run,
    ],
  })
  assert.equal((await findBaseline({ env, api })).sha, sha)
})
test('unverifiable package, missing receipt, expired package or failed API selects full', async () => {
  for (const api of [
    repoApi({ runs: [] }),
    repoApi({ jobSteps: steps.slice(1) }),
    repoApi({ jobSteps: steps.map((s, i) => (i === 1 ? { ...s, conclusion: 'skipped' } : s)) }),
    repoApi({ artifacts: [{ ...artifact, expired: true }] }),
    repoApi({ artifacts: [{ ...artifact, name: 'other' }] }),
    () => {
      throw Error('unavailable')
    },
  ]) {
    assert.equal((await findBaseline({ env, api })).sha, null)
  }
})
test('PR merge, tag and main refs do not use branch artifact comparisons', async () => {
  for (const ref of ['refs/pull/5/merge', 'refs/tags/v1', 'refs/heads/main']) {
    assert.equal(
      (await findBaseline({ env: { ...env, GITHUB_REF: ref }, api: repoApi() })).sha,
      null,
    )
  }
})

test('a same-repo PR into a test branch may use its source branch; mismatch or fork falls back', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'desktop-pr-event-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const eventFile = path.join(directory, 'event.json')
  const mergeSHA = '7'.repeat(40)
  const headRef = 'feature/test-pack'
  const prEnv = {
    ...env,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REF: 'refs/pull/5/merge',
    GITHUB_EVENT_PATH: eventFile,
    GITHUB_SHA: mergeSHA,
    GITHUB_HEAD_REF: headRef,
    GITHUB_BASE_REF: 'trunk',
  }
  const repository = { full_name: env.GITHUB_REPOSITORY }
  const pr = {
    base: { repo: repository, ref: 'trunk' },
    head: { repo: repository, ref: headRef },
    merge_commit_sha: mergeSHA,
  }
  const api = repoApi({ runs: [{ ...run, head_branch: headRef }] })
  const event = { number: 5, repository, pull_request: pr }
  writeFileSync(eventFile, JSON.stringify(event))
  assert.equal((await findBaseline({ env: prEnv, api })).sha, sha)
  for (const altered of [
    { env: { ...prEnv, GITHUB_SHA: sha }, pr },
    {
      env: { ...prEnv, GITHUB_BASE_REF: 'main' },
      pr: { ...pr, base: { repo: repository, ref: 'main' } },
    },
    { env: prEnv, pr: { ...pr, head: { ref: headRef, repo: { full_name: 'fork/client' } } } },
    { env: { ...prEnv, GITHUB_HEAD_REF: 'different' }, pr },
    { env: { ...prEnv, GITHUB_REF: 'refs/pull/6/merge' }, pr },
  ]) {
    writeFileSync(eventFile, JSON.stringify({ ...event, pull_request: altered.pr }))
    assert.equal((await findBaseline({ env: altered.env, api })).sha, null)
  }
})
