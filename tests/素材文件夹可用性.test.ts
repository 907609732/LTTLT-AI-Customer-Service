// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { createKnowledgeRuntime } from '../electron/knowledge-runtime'

const openPath = vi.hoisted(() => vi.fn(async (folder: string) => (folder ? '' : '缺少路径')))
vi.mock('electron', () => ({ shell: { openPath } }))

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

it('打开素材文件夹时导出 102 张可解码图片，同名保留且重复打开不增加副本', async () => {
  mkdirSync('.local/test', { recursive: true })
  const directory = mkdtempSync(join('.local', 'test', 'media-folder-'))
  const workspaceId = randomUUID()
  const repo = createKnowledgeRepository({ directory, workspaceId })
  const runtime = createKnowledgeRuntime({
    repository: repo,
    workspaceId,
    assertActive() {},
    stores: () => [],
    changed() {},
  })
  try {
    const canvas = createCanvas(16, 12)
    const context = canvas.getContext('2d')
    const originals = new Map<string, string>()
    const expected = new Map<string, string>()
    for (let i = 0; i < 102; i++) {
      context.fillStyle = `rgb(${i * 2},${255 - i * 2},${i})`
      context.fillRect(0, 0, 16, 12)
      const png = i < 51
      const mimeType = png ? 'image/png' : 'image/jpeg'
      const bytes = png ? canvas.toBuffer('image/png') : canvas.toBuffer('image/jpeg', 100)
      const asset = repo.addAsset(bytes, { name: png ? '同名商品图' : '同名商品图.png', mimeType })
      originals.set(asset.id, digest(bytes))
      expected.set(digest(bytes), png ? '.png' : '.jpg')
    }
    expect(originals.size).toBe(102)

    await runtime.request({ workspaceId, operation: 'library-folder' })
    const folder = join(directory, '素材副本')
    expect(openPath).toHaveBeenLastCalledWith(folder)
    const filenames = readdirSync(folder)
    expect(filenames).toHaveLength(102)
    for (const filename of filenames) {
      const bytes = readFileSync(join(folder, filename))
      expect(extname(filename)).toBe(expected.get(digest(bytes)))
      expect(await loadImage(bytes)).toMatchObject({ width: 16, height: 12 })
    }
    await runtime.request({ workspaceId, operation: 'library-folder' })
    expect(readdirSync(folder)).toEqual(filenames)

    writeFileSync(join(folder, filenames[0]!), '用户独立修改的副本')
    for (const [id, original] of originals) expect(digest(repo.readAsset(id))).toBe(original)
  } finally {
    runtime.dispose()
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})
