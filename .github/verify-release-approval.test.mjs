import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { verify } from './verify-release-approval.mjs'

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'release-approval-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'SHA256SUMS.txt'), 'fixture')
  const digest = createHash('sha256').update('fixture').digest('hex')
  const env = {
    GH_REPO: 'owner/app',
    TAG: 'v1.0.0',
    SOURCE_SHA: 'a'.repeat(40),
    SOURCE_RUN_ID: '3',
    APPROVAL_PR: '5',
  }
  const record = {
    tag: env.TAG,
    source_sha: env.SOURCE_SHA,
    run_id: '3',
    checksums_sha256: digest,
    title: 'Release',
    notes: 'Approved notes',
    prerelease: false,
  }
  const file = '.github/release-approvals/v1.0.0.json'
  const repo = { full_name: env.GH_REPO }
  const pr = {
    merged_at: '2026-01-03',
    user: { id: 1 },
    head: { ref: 'trunk', repo, sha: 'final' },
    base: { ref: 'main', repo },
    merge_commit_sha: 'merged',
  }
  const review = (id, voter) => ({
    id,
    user: { id: voter, login: 'user' + voter, type: 'User' },
    submitted_at: '2026-01-02',
    state: 'APPROVED',
    commit_id: 'final',
  })
  const reviews = [review(1, 2), review(2, 3)]
  const state = {
    permission: 'write',
    current: record,
    remoteDigest: 'sha256:' + digest,
    published: 0,
  }
  function gh(args, input) {
    if (args[0] === 'release') return { databaseId: 7 }
    const route = args.find((s) => s.startsWith('repos/'))?.replace('repos/owner/app/', '')
    if (args.includes('PATCH')) {
      assert.equal(route, 'releases/7')
      assert.equal(JSON.parse(input).body, record.notes)
      state.published++
      return { draft: false, tag_name: env.TAG }
    }
    if (route === 'pulls/5') return pr
    if (route.startsWith('pulls/5/files?')) return [[{ filename: file, status: 'added' }]]
    if (route.startsWith('pulls/5/reviews?')) return [reviews]
    if (route.startsWith('contents/' + file + '?ref='))
      return {
        encoding: 'base64',
        content: Buffer.from(
          JSON.stringify(route.endsWith('=main') ? state.current : record),
        ).toString('base64'),
      }
    if (route.startsWith('collaborators/')) return { permission: state.permission }
    if (route === 'releases/7') return { draft: true, tag_name: env.TAG }
    if (route.startsWith('releases/7/assets?'))
      return [[{ name: 'SHA256SUMS.txt', digest: state.remoteDigest }]]
    if (route === 'git/ref/tags/' + env.TAG)
      return { object: { type: 'commit', sha: env.SOURCE_SHA } }
    throw Error('Unexpected GitHub request ' + route)
  }
  return { run: (mode) => verify(mode, { gh, env, directory }), reviews, review, state, record }
}

test('two eligible approvals on the final release record allow exactly the verified draft', (t) => {
  const f = fixture(t)
  f.run('check')
  assert.equal(f.state.published, 0)
  f.run('publish')
  assert.equal(f.state.published, 1)
})
for (const [name, alter] of Object.entries({
  'one voter': (f) => f.reviews.pop(),
  'same voter twice': (f) => (f.reviews[1] = f.review(2, 2)),
  'PR author': (f) => (f.reviews[1] = f.review(2, 1)),
  bot: (f) => (f.reviews[1].user.type = 'Bot'),
  'old revision': (f) => (f.reviews[1].commit_id = 'obsolete'),
  'dismissed approval': (f) => (f.reviews[1].state = 'DISMISSED'),
  'later requested changes': (f) =>
    f.reviews.push({ ...f.review(3, 3), state: 'CHANGES_REQUESTED' }),
  'read-only voters': (f) => (f.state.permission = 'read'),
  'superseded approval record': (f) => (f.state.current = { ...f.record, notes: 'superseded' }),
  'changed assets': (f) => (f.state.remoteDigest = 'sha256:other'),
}))
  test('blocks publication with ' + name, (t) => {
    const f = fixture(t)
    alter(f)
    assert.throws(() => f.run('publish'))
    assert.equal(f.state.published, 0)
  })
