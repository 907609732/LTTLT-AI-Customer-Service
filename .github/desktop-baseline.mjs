import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const workflow = 'lingtu-ai-desktop.yml'
const packagedSteps = [
  'Package NSIS installer and ZIP in the cloud',
  'Inspect archive and launch the real packaged application',
  'Record exact source and checksums',
  'Keep build artifacts',
]

function ghApi(path) {
  return JSON.parse(
    execFileSync('gh', ['api', path], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  )
}

const full = (reason) => ({ sha: null, reason })

function testBranch(env, repo) {
  const ref = env.GITHUB_REF ?? ''
  if (
    ['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) &&
    ref.startsWith('refs/heads/')
  ) {
    return ref.slice('refs/heads/'.length)
  }
  if (env.GITHUB_EVENT_NAME !== 'pull_request') return null
  const merge = /^refs\/pull\/([1-9]\d*)\/merge$/.exec(ref)
  if (
    !merge ||
    !env.GITHUB_EVENT_PATH ||
    !env.GITHUB_HEAD_REF ||
    !env.GITHUB_BASE_REF ||
    env.GITHUB_BASE_REF === 'main' ||
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '')
  )
    return null
  try {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
    const pr = event.pull_request
    if (
      String(event.number) !== merge[1] ||
      event.repository.full_name !== repo ||
      pr.base.repo.full_name !== repo ||
      pr.head.repo.full_name !== repo ||
      pr.base.ref !== env.GITHUB_BASE_REF ||
      pr.head.ref !== env.GITHUB_HEAD_REF ||
      pr.merge_commit_sha !== env.GITHUB_SHA
    )
      return null
    return pr.head.ref
  } catch {
    return null
  }
}

// Workflow run numbers order runs of this particular workflow, including reruns.
// Compare a same-repo PR merge tree to its source branch's previous tested commit.
export async function findBaseline({ env = process.env, api = ghApi } = {}) {
  const repo = env.GITHUB_REPOSITORY
  const branch = testBranch(env, repo)
  if (!branch || branch === 'main')
    return full('正式版、晋级 PR 或无法核实来源分支的运行采用全量验证')
  const currentNumber = Number(env.GITHUB_RUN_NUMBER)
  if (
    !Number.isSafeInteger(currentNumber) ||
    currentNumber < 1 ||
    !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') ||
    !/^\d+$/.test(env.GITHUB_RUN_ID ?? '')
  ) {
    return full('缺少可信的工作流运行标识')
  }

  try {
    const base = 'repos/' + repo + '/actions'
    const runsPath =
      base +
      '/workflows/' +
      workflow +
      '/runs?branch=' +
      encodeURIComponent(branch) +
      '&status=success&per_page=100'
    let candidate
    // The API caps filtered searches at 1000 results. An exhausted search falls back to full.
    for (let page = 1; page <= 10; page++) {
      const { workflow_runs: runs } = await api(runsPath + '&page=' + page)
      candidate = runs.find(
        (run) =>
          run.head_branch === branch &&
          run.head_repository?.full_name === repo &&
          run.path === '.github/workflows/' + workflow &&
          ['push', 'workflow_dispatch'].includes(run.event) &&
          run.status === 'completed' &&
          run.conclusion === 'success' &&
          run.run_number < currentNumber &&
          String(run.id) !== env.GITHUB_RUN_ID,
      )
      if (candidate || runs.length < 100) break
    }
    if (!candidate) return full('未找到本分支此前成功的测试版构建')
    if (
      !Number.isSafeInteger(candidate.id) ||
      !Number.isSafeInteger(candidate.run_attempt) ||
      !/^[a-f0-9]{40}$/.test(candidate.head_sha)
    )
      return full('历史运行标识不完整')

    const runPath = base + '/runs/' + candidate.id
    const { jobs } = await api(
      runPath + '/attempts/' + candidate.run_attempt + '/jobs?per_page=100',
    )
    const windows = jobs.find((job) => job.name === 'windows' && job.conclusion === 'success')
    if (
      !windows ||
      !packagedSteps.every((name) =>
        windows.steps.some((step) => step.name === name && step.conclusion === 'success'),
      )
    ) {
      return full('上一成功运行缺少打包、成品验收或上传证据')
    }
    const name = 'lingtu-ai-windows-' + candidate.head_sha
    const { artifacts } = await api(runPath + '/artifacts?name=' + name + '&per_page=100')
    if (!artifacts.some((a) => a.name === name && a.expired === false && a.size_in_bytes > 0)) {
      return full('上一成功运行缺少与提交匹配的测试包')
    }
    return { sha: candidate.head_sha, reason: '同分支已打包且通过成品验收的运行 #' + candidate.id }
  } catch {
    return full('无法核实历史构建和产物，采用全量验证')
  }
}
