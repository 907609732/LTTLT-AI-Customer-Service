import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function approvers(pr, reviews) {
  const decisions = new Map()
  for (const review of [...reviews].sort((a, b) => a.id - b.id)) {
    if (review.user?.type !== 'User' || review.user.id === pr.user.id) continue
    if (!['DISMISSED', 'CHANGES_REQUESTED', 'APPROVED'].includes(review.state)) continue
    if (review.submitted_at > pr.merged_at) continue
    decisions.set(review.user.id, review)
  }
  return [...decisions.values()]
    .filter((review) => review.state === 'APPROVED' && review.commit_id === pr.head.sha)
    .map((review) => review.user.login)
}

const github = (args, input) =>
  JSON.parse(
    execFileSync('gh', args, {
      encoding: 'utf8',
      input,
      maxBuffer: 16 * 1024 * 1024,
    }),
  )

export function verify(
  mode,
  { gh = github, env = process.env, directory = '.local/release' } = {},
) {
  assert.ok(['check', 'publish'].includes(mode))
  const { GH_REPO: repo, TAG: tag, SOURCE_SHA: sha, SOURCE_RUN_ID: run, APPROVAL_PR: number } = env
  assert.match(number || '', /^[1-9]\d*$/, 'Publishing requires a release approval PR number')
  assert.match(tag, /^v\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/)
  const api = (path) => gh(['api', `repos/${repo}/${path}`])
  const pages = (path) =>
    gh(['api', '--paginate', '--slurp', `repos/${repo}/${path}?per_page=100`]).flat()
  const pr = api(`pulls/${number}`)
  assert.ok(
    pr.merged_at &&
      pr.base.ref === 'main' &&
      pr.head.ref === 'trunk' &&
      pr.head.repo?.full_name === repo &&
      pr.base.repo.full_name === repo,
    'Expected a merged trunk → main PR',
  )
  const path = `.github/release-approvals/${tag}.json`
  assert.ok(
    pages(`pulls/${number}/files`).some(
      (f) => f.filename === path && ['added', 'modified'].includes(f.status),
    ),
    'This PR must explicitly approve the release record',
  )
  const readRecord = (ref) => {
    const file = api(`contents/${path}?ref=${ref}`)
    assert.equal(file.encoding, 'base64')
    return Buffer.from(file.content, 'base64').toString('utf8')
  }
  const approved = readRecord(pr.head.sha)
  assert.equal(readRecord(pr.merge_commit_sha), approved, 'Release record changed during merge')
  assert.equal(readRecord('main'), approved, 'Release record has been superseded')
  const record = JSON.parse(approved)
  const digest = (name) =>
    createHash('sha256')
      .update(readFileSync(`${directory}/${name}`))
      .digest('hex')
  assert.equal(record.tag, tag)
  assert.equal(record.source_sha, sha)
  assert.equal(record.run_id, run)
  assert.equal(record.checksums_sha256, digest('SHA256SUMS.txt'))
  assert.ok(typeof record.title === 'string' && record.title.trim())
  assert.equal(typeof record.notes, 'string')
  assert.equal(typeof record.prerelease, 'boolean')
  const voters = approvers(pr, pages(`pulls/${number}/reviews`))
  const eligible = voters.filter((login) =>
    ['admin', 'write', 'maintain'].includes(
      api(`collaborators/${encodeURIComponent(login)}/permission`).permission,
    ),
  )
  assert.ok(
    eligible.length >= 2,
    'Two distinct eligible human approvals on the final PR revision are required',
  )
  if (mode === 'check') return
  const { databaseId } = gh(['release', 'view', tag, '--repo', repo, '--json', 'databaseId'])
  const draft = api(`releases/${databaseId}`)
  assert.ok(draft.draft && draft.tag_name === tag, 'Expected an unpublished draft')
  const assets = pages(`releases/${databaseId}/assets`)
  assert.deepEqual(assets.map((a) => a.name).sort(), readdirSync(directory).sort())
  for (const a of assets) assert.equal(a.digest, `sha256:${digest(a.name)}`)
  let target = api(`git/ref/tags/${tag}`).object
  if (target.type === 'tag') target = api(`git/tags/${target.sha}`).object
  assert.ok(target.type === 'commit' && target.sha === sha, 'Release tag target changed')
  const result = gh(
    ['api', '--method', 'PATCH', `repos/${repo}/releases/${databaseId}`, '--input', '-'],
    JSON.stringify({
      draft: false,
      name: record.title,
      body: record.notes,
      prerelease: record.prerelease,
    }),
  )
  assert.ok(!result.draft && result.tag_name === tag)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  verify(process.argv[2])
