import { crc32, deflateSync } from 'node:zlib'

// Only the upload copy is palette-encoded. A 1400² image with a four-bit
// palette has a bounded payload even for pure noise, without dropping a pixel position.
function chunk(type: string, data: Buffer) {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(data.length)
  header.write(type, 4, 'ascii')
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(data, crc32(header.subarray(4))))
  return Buffer.concat([header, data, checksum])
}

export function compactLearningPng(
  width: number,
  height: number,
  pixels: Uint8ClampedArray,
  maxBytes: number,
) {
  // Choose each palette entry from the source pixels in that bin. This keeps
  // flat backgrounds and dark text closer to their actual colors than snapping
  // every pixel to the bin midpoint. Composite transparency on white for upload.
  for (const [redBits, greenBits, blueBits] of [
    [3, 3, 2],
    [2, 2, 2],
    [1, 2, 1],
  ] as const) {
    const bits = redBits + greenBits + blueBits
    const colors = 1 << bits
    const depth = bits > 4 ? 8 : 4
    const counts = new Uint32Array(colors)
    const sums = new Uint32Array(colors * 3)
    const rowBytes = 1 + Math.ceil((width * depth) / 8)
    const rows = Buffer.alloc(rowBytes * height)
    for (let y = 0; y < height; y++) {
      const row = y * rowBytes + 1
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        const a = pixels[i + 3]! / 255
        const r = Math.round(255 + (pixels[i]! - 255) * a)
        const g = Math.round(255 + (pixels[i + 1]! - 255) * a)
        const b = Math.round(255 + (pixels[i + 2]! - 255) * a)
        const index =
          ((r >> (8 - redBits)) << (greenBits + blueBits)) |
          ((g >> (8 - greenBits)) << blueBits) |
          (b >> (8 - blueBits))
        counts[index]!++
        sums[3 * index]! += r
        sums[3 * index + 1]! += g
        sums[3 * index + 2]! += b
        if (depth === 8) rows[row + x] = index
        else rows[row + (x >> 1)]! |= index << (x % 2 === 0 ? 4 : 0)
      }
    }
    const palette = Buffer.from(
      Uint8Array.from(sums, (sum, i) => Math.round(sum / (counts[Math.floor(i / 3)] || 1))),
    )
    const header = Buffer.alloc(13)
    header.writeUInt32BE(width)
    header.writeUInt32BE(height, 4)
    header[8] = depth
    header[9] = 3 // PNG indexed-color
    const encoded = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', header),
      chunk('PLTE', palette),
      chunk('IDAT', deflateSync(rows)),
      chunk('IEND', Buffer.alloc(0)),
    ])
    if (encoded.length <= maxBytes) return encoded
  }
  throw Error('图片颜色压缩后仍超出单次上传体积')
}
