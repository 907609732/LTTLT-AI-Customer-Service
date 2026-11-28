// @vitest-environment node
import { mkdtempSync, rmSync, unlinkSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'

const cleanup: (() => void)[] = []
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose()),
)
function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-asset-recovery-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'synthetic-asset-recovery' })
  cleanup.push(() => repo.dispose())
  return { directory, repo }
}

/** 仅隔离资产模拟磁盘缺失；补回必须来自同SHA真实bytes，不创造资产记录或覆盖已有文件。 */
it('已有资产metadata的物理文件缺失时按同SHA原子补回，名字和元数据不改且临时文件清理', () => {
  const { directory, repo } = setup()
  const bytes = Buffer.from('exact synthetic original bytes')
  const asset = repo.addAsset(bytes, { name: 'original.png', mimeType: 'image/png' })
  unlinkSync(join(directory, 'assets', asset.sha256))
  const recovered = repo.addAsset(bytes, {
    name: 'different-name.png',
    mimeType: 'application/octet-stream',
  })
  expect(recovered).toEqual(asset)
  expect(Buffer.from(repo.readAsset(asset.id))).toEqual(bytes)
  expect(readdirSync(join(directory, 'assets'))).toEqual([asset.sha256])
})

it('已有文件内容损坏明确拒绝，保留坏文件与原索引供恢复，不用正确bytes覆盖', () => {
  const { directory, repo } = setup()
  const bytes = Buffer.from('exact synthetic original bytes')
  const asset = repo.addAsset(bytes, { name: 'original.png', mimeType: 'image/png' })
  const corrupted = Buffer.from('different corrupt bytes')
  writeFileSync(join(directory, 'assets', asset.sha256), corrupted)
  expect(() => repo.addAsset(bytes, { name: 'again.png', mimeType: 'image/png' })).toThrow(
    '附件校验失败',
  )
  expect(readFileSync(join(directory, 'assets', asset.sha256))).toEqual(corrupted)
  expect(repo.row('assets', asset.id)).toEqual(asset)
  expect(readdirSync(join(directory, 'assets'))).toEqual([asset.sha256])
})

it('完好已有资产重复添加保持原文件与metadata，不产生临时残留', () => {
  const { directory, repo } = setup()
  const bytes = Buffer.from('exact synthetic original bytes')
  const asset = repo.addAsset(bytes, { name: 'original.png', mimeType: 'image/png' })
  expect(repo.addAsset(bytes, { name: 'again.png', mimeType: 'image/png' })).toEqual(asset)
  expect(readFileSync(join(directory, 'assets', asset.sha256))).toEqual(bytes)
  expect(readdirSync(join(directory, 'assets'))).toEqual([asset.sha256])
})
