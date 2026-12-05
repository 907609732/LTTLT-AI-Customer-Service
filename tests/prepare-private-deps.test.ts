import { coreTempRoot } from './helpers/core-temp'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * 回归：显式要求某个平台时，任何提前返回的分支都不能带着空清单成功退出。
 * 场景固定为"干净工作树"：没有 message-addons/，私有依赖目录也不存在。
 */
const script = path.join(process.cwd(), 'scripts/prepare-private-deps.mjs')

let empty: string
let missing: string

function run(args: string[], env: Record<string, string>): number {
  try {
    execFileSync(process.execPath, [script, ...args], {
      cwd: process.cwd(),
      env: { ...process.env, LINGTU_ADDONS_DIR: empty, LINGTU_PRIVATE_DEPS_DIR: missing, ...env },
      stdio: 'pipe',
    })
    return 0
  } catch (error) {
    const status = (error as { status?: number }).status
    return typeof status === 'number' ? status : 1
  }
}

beforeEach(() => {
  empty = mkdtempSync(path.join(coreTempRoot(), 'lingtu-no-addons-'))
  missing = path.join(coreTempRoot(), 'lingtu-no-deps-', String(Date.now()))
})

afterEach(() => {
  rmSync(empty, { recursive: true, force: true })
})

describe('prepare-private-deps required platforms', () => {
  it('fails when a required platform is missing on a clean tree', () => {
    expect(run(['--require-platforms=qianniu'], {})).toBe(1)
  })

  it('fails when both required platforms are missing', () => {
    expect(run(['--require-platforms=qianniu,jingmai'], {})).toBe(1)
  })

  it('succeeds when nothing is required', () => {
    expect(run([], {})).toBe(0)
  })

  it('succeeds in warn mode even with a required platform', () => {
    expect(run(['--warn', '--require-platforms=qianniu'], {})).toBe(0)
  })

  it('honours the partial-build escape hatch', () => {
    expect(
      run(['--require-platforms=qianniu'], {
        LINGTU_PRIVATE_DEPS_ALLOW_PARTIAL: '1',
      }),
    ).toBe(0)
  })
})

it.each(['qianniu', 'jingmai', 'qianniu,jingmai'])(
  'explicit missing requirement %s cannot become an empty successful package',
  (platform) => {
    expect(run(['--require-platforms=' + platform], {})).toBe(1)
  },
)
