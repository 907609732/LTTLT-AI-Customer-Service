import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedJingmaiClientPath } from '../message-addons/jingmai-message-addon/client'

let fixture: string
beforeEach(async () => {
  fixture = await mkdtemp(path.join(os.tmpdir(), 'lingtu-jingmai-'))
})
afterEach(async () => {
  await rm(fixture, { recursive: true, force: true })
})

async function addExecutable(version: string) {
  const directory = path.join(fixture, version)
  await mkdir(directory, { recursive: true })
  const executable = path.join(directory, 'JMWorkStation.exe')
  await writeFile(executable, 'fixture, not an executable')
  return executable
}

it('查找京麦根目录启动程序或最新数值版本，忽略无关组件目录', async () => {
  await addExecutable('tools')
  await addExecutable('13.9.0.0')
  const latest = await addExecutable('13.10.0.0')
  const verify = vi.fn(async () => true)
  await expect(verifiedJingmaiClientPath(fixture, verify)).resolves.toBe(latest)
  expect(verify).toHaveBeenCalledTimes(1)
  expect(verify).toHaveBeenCalledWith(latest)

  const root = await addExecutable('')
  await expect(verifiedJingmaiClientPath(fixture, verify)).resolves.toBe(root)
})

it('找不到官方程序或签名校验失败时给出不同的错误', async () => {
  const verify = vi.fn(async () => false)
  await addExecutable('delivery')
  await expect(verifiedJingmaiClientPath(fixture, verify)).rejects.toThrow('未找到京麦客户端')
  expect(verify).not.toHaveBeenCalled()

  const downloaded = await addExecutable('13.4.6.0')
  await expect(verifiedJingmaiClientPath(fixture, verify)).rejects.toThrow('签名校验失败')
  expect(verify).toHaveBeenCalledTimes(1)
  expect(verify).toHaveBeenCalledWith(downloaded)
})
