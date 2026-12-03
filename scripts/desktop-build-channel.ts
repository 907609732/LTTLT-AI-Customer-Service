import { execFileSync } from 'node:child_process'

export function desktopBuildChannel(ref: string, testFlag?: string): 'stable' | 'test' {
  return ref === 'refs/heads/main' && testFlag !== '1' ? 'stable' : 'test'
}

export function currentDesktopBuildChannel() {
  let ref = ''
  if (process.env.GITHUB_ACTIONS === 'true') {
    ref = process.env.GITHUB_REF ?? ''
  } else {
    try {
      ref = execFileSync('git', ['symbolic-ref', '--quiet', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      // Detached HEAD and exported source archives have no stable branch identity.
    }
  }
  return desktopBuildChannel(ref, process.env.VITE_TEST_BUILD)
}
