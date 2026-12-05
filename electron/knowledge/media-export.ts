import { lstat, mkdir, open, readFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { KnowledgeAsset } from '../../src/shared/contracts/knowledge'

const extensions: Readonly<Record<string, readonly string[]>> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/gif': ['.gif'],
  'image/webp': ['.webp'],
  'image/bmp': ['.bmp'],
  'video/mp4': ['.mp4'],
  'video/webm': ['.webm'],
  'video/quicktime': ['.mov'],
}

export function mediaImageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216) return 'image/jpeg'
  if (/^GIF8[79]a/.test(bytes.subarray(0, 6).toString())) return 'image/gif'
  if (bytes.toString('utf8', 0, 4) === 'RIFF' && bytes.toString('utf8', 8, 12) === 'WEBP')
    return 'image/webp'
  return ''
}

export function mediaExportName(asset: KnowledgeAsset, bytes: Buffer) {
  const name = path.win32
    .basename(asset.name)
    // Windows rejects ASCII control characters in filenames.
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
  const oldExtension = path.extname(name)
  const matches = extensions[mediaImageType(bytes) || asset.mimeType] ?? []
  const extension = matches.includes(oldExtension.toLowerCase())
    ? oldExtension
    : (matches[0] ?? oldExtension)
  const stem = name.slice(0, name.length - oldExtension.length).slice(0, 100) || '素材'
  const safeStem = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[. ]|$)/i.test(stem)
    ? `_${stem}`
    : stem
  return safeStem + extension
}

export async function exportMediaFolder(
  directory: string,
  assets: KnowledgeAsset[],
  readAsset: (id: string) => Uint8Array,
) {
  const media = assets.filter(({ mimeType }) => /^(image|video)\//.test(mimeType))
  media.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id))
  const folder = path.join(directory, '素材副本')
  await mkdir(folder, { recursive: true })
  if (!(await lstat(folder)).isDirectory()) throw Error('无法打开素材副本文件夹')

  const used = new Set<string>()
  for (const asset of media) {
    const bytes = Buffer.from(readAsset(asset.id))
    const { name, ext } = path.parse(mediaExportName(asset, bytes))
    for (let index = 1; ; index++) {
      const filename = index === 1 ? `${name}${ext}` : `${name} (${index})${ext}`
      const key = filename.toLowerCase()
      if (used.has(key)) continue

      const file = path.join(folder, filename)
      const existing = await lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (existing) {
        if (!existing.isFile() || existing.size !== bytes.length) continue
        if (!bytes.equals(await readFile(file))) continue
      } else {
        // The copy can be edited independently. Never link it to the repository's asset.
        const handle = await open(file, 'wx').catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error
        })
        if (!handle) continue
        try {
          await handle.writeFile(bytes).finally(() => handle.close())
        } catch (error) {
          await unlink(file)
          throw error
        }
      }
      used.add(key)
      break
    }
  }
  return folder
}
