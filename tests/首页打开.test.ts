import { spawn } from 'node:child_process'
import { test, expect } from 'vitest'

test('桌面应用能正常打开工作台首页', async () => {
  const npmExecPath = process.env.npm_execpath
  const command = npmExecPath ? process.execPath : process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const args = npmExecPath ? [npmExecPath, 'run', 'test:desktop'] : ['run', 'test:desktop']
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      const child = spawn(command, args, {
        cwd: process.cwd(),
        env: { ...process.env, LINGTU_DESKTOP_CHECKS: 'dashboard' },
        stdio: 'inherit',
        windowsHide: true,
        shell: !npmExecPath && process.platform === 'win32',
      })
      child.once('error', reject)
      child.once('exit', (code, signal) => resolve({ code, signal }))
    },
  )
  expect(result).toEqual({ code: 0, signal: null })
}, 300_000)
