import { coreTempRoot } from './helpers/core-temp'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  privateDepsJingmai,
  privateDepsQianniu,
  resolvePrivateDepsRoot,
  writableJingmaiComponentDir,
} from '../electron/private-deps'

let root = ''
let previous: string | undefined

function touch(...relative: string[]): void {
  for (const item of relative) {
    const target = path.join(root, item)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, 'x')
  }
}

beforeEach(() => {
  root = mkdtempSync(path.join(coreTempRoot(), 'lingtu-deps-'))
  previous = process.env.LINGTU_PRIVATE_DEPS_DIR
  process.env.LINGTU_PRIVATE_DEPS_DIR = root
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  if (previous === undefined) delete process.env.LINGTU_PRIVATE_DEPS_DIR
  else process.env.LINGTU_PRIVATE_DEPS_DIR = previous
})

describe('private deps resolution', () => {
  it('uses LINGTU_PRIVATE_DEPS_DIR as the authority', () => {
    expect(resolvePrivateDepsRoot()).toBe(root)
  })

  it('accepts an explicit but missing override as unresolved', () => {
    process.env.LINGTU_PRIVATE_DEPS_DIR = path.join(root, 'missing')
    expect(resolvePrivateDepsRoot()).toBeUndefined()
  })

  it('resolves qianniu only when injector and sdk are both present', () => {
    expect(privateDepsQianniu()).toBeUndefined()
    touch('qianniu/qn.exe')
    expect(privateDepsQianniu()).toBeUndefined()
    touch('qianniu/sdk/src/sidecar.js')
    expect(privateDepsQianniu()).toEqual({
      runtimeDir: path.join(root, 'qianniu'),
      sdkDir: path.join(root, 'qianniu', 'sdk'),
    })
  })

  it('resolves jingmai only when both injector and dll are present', () => {
    expect(privateDepsJingmai()).toBeUndefined()
    touch('jingmai/Inject.exe')
    expect(privateDepsJingmai()).toBeUndefined()
    touch('jingmai/JmMsg.dll')
    expect(privateDepsJingmai()).toBe(path.join(root, 'jingmai'))
  })

  it('keeps an already writable component dir untouched', () => {
    const componentDir = path.join(root, 'jingmai')
    const dataDir = path.join(root, 'data')
    expect(writableJingmaiComponentDir(componentDir, dataDir)).toBe(componentDir)
  })

  it('reports nothing when no repository sits next to the project', () => {
    delete process.env.LINGTU_PRIVATE_DEPS_DIR
    const projectDir = path.join(coreTempRoot(), 'lingtu-project-empty')
    mkdirSync(projectDir, { recursive: true })
    expect(resolvePrivateDepsRoot(projectDir)).toBeUndefined()
  })
})

it.each(['qianniu/qn.exe', 'qianniu/sdk/src/sidecar.js'])(
  'a lone qianniu component %s never reports ready',
  (file) => {
    touch(file)
    expect(privateDepsQianniu()).toBeUndefined()
  },
)
