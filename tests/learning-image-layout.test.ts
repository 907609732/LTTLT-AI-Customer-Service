// @vitest-environment node
import { randomFillSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { expect, it } from 'vitest'
import { imageParts, parseKnowledgeFile } from '../electron/knowledge/sources'

async function slices(bytes: Buffer) {
  const parts = await imageParts(bytes, { image: 1 }, { learning: true })
  return Promise.all(
    parts.map(async (part) => {
      const img = await loadImage(part.image!.bytes)
      return [img.width, img.height]
    }),
  )
}
const blank = (w: number, h: number) => createCanvas(w, h).toBuffer('image/png')

it.each([
  [1400, 450, [[1400, 450]]],
  [1800, 1800, [[1400, 1400]]],
  [1500, 2800, [[750, 1400]]],
  [
    1499,
    2800,
    [
      [750, 1400],
      [749, 1400],
      [750, 1400],
      [749, 1400],
    ],
  ],
  [
    500,
    2801,
    [
      [500, 934],
      [500, 934],
      [500, 933],
    ],
  ],
])('uses the original or proportional dimensions for %i by %i', async (w, h, expected) => {
  expect(await slices(blank(w as number, h as number))).toEqual(expected)
})

it.each([
  [620, false],
  [948, false],
  [560, true],
] as const)('finds the actual content gap at %i, horizontal image %s', async (cut, horizontal) => {
  const c = createCanvas(horizontal ? 1500 : 750, horizontal ? 750 : 1500)
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.fillStyle = '#234'
  for (let x = 0; x < 750; x += 14) {
    if (horizontal) ctx.fillRect(0, x, 1500, 6)
    else ctx.fillRect(x, 0, 6, 1500)
  }
  ctx.fillStyle = '#fff'
  if (horizontal) ctx.fillRect(cut - 22, 0, 44, 750)
  else ctx.fillRect(0, cut - 22, 750, 44)
  const result = await slices(c.toBuffer('image/png'))
  expect(result.length).toBe(2)
  expect(Math.abs(result[0]![horizontal ? 0 : 1]! - cut)).toBeLessThanOrEqual(2)
  expect(result[1]![horizontal ? 0 : 1]! + result[0]![horizontal ? 0 : 1]!).toBe(1500)
})

it('prefers a white section break between large solid-color panels', async () => {
  const c = createCanvas(750, 1500)
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#457'
  ctx.fillRect(0, 0, 750, 520)
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 520, 750, 40)
  ctx.fillStyle = '#152'
  ctx.fillRect(0, 560, 750, 940)
  const size = await slices(c.toBuffer('image/png'))
  expect(Math.abs(size[0]![1]! - 540)).toBeLessThanOrEqual(2)
})
it('finds the space between blocks even with a vertical table border crossing the gap', async () => {
  const c = createCanvas(750, 1500)
  const ctx = c.getContext('2d')
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, 750, 1500)
  ctx.fillStyle = 'black'
  for (let x = 0; x < 750; x += 12) ctx.fillRect(x, 0, 5, 1500)
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 500, 750, 40)
  ctx.fillStyle = 'black'
  ctx.fillRect(71, 0, 2, 1500)
  const size = await slices(c.toBuffer('image/png'))
  expect(Math.abs(size[0]![1]! - 520)).toBeLessThanOrEqual(2)
})
it('uploads a detailed oversized PNG as one full-size image within the request ceiling', async () => {
  const c = createCanvas(1400, 1400)
  const ctx = c.getContext('2d')
  const pixels = ctx.createImageData(1400, 1400)
  randomFillSync(pixels.data)
  for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = 255
  ctx.putImageData(pixels, 0, 0)
  const original = c.toBuffer('image/png')
  expect(original.length).toBeGreaterThan(2 * 1024 * 1024)
  const parts = await imageParts(original, { image: 1 }, { learning: true })
  expect(parts).toHaveLength(1)
  const png = parts[0]!.image!.bytes
  expect(4 * Math.ceil(png.length / 3)).toBeLessThan(2 * 1024 * 1024 - 32768)
  const decoded = await loadImage(png)
  expect([decoded.width, decoded.height]).toEqual([1400, 1400])
})
it('keeps a large imported image intact until learning computes its request groups', async () => {
  const bytes = blank(750, 1500)
  const imported = await parseKnowledgeFile('detail.png', bytes)
  expect(imported.parts).toHaveLength(1)
  expect(imported.parts[0]!.image!.bytes).toEqual(bytes)
})

it.runIf(process.env.LINGTU_LEARNING_ACCEPTANCE_IMAGE)(
  'cuts the supplied 750 × 1500 detail image in its section gap',
  async () => {
    const bytes = readFileSync(process.env.LINGTU_LEARNING_ACCEPTANCE_IMAGE!)
    const parts = await imageParts(bytes, { image: 1 }, { learning: true })
    const decoded = await Promise.all(parts.map((part) => loadImage(part.image!.bytes)))
    const size = decoded.map((im) => [im.width, im.height])
    const assembled = createCanvas(750, 1500).getContext('2d')
    let offset = 0
    for (const im of decoded) {
      assembled.drawImage(im, 0, offset)
      offset += im.height
    }
    const original = createCanvas(750, 1500).getContext('2d')
    original.drawImage(await loadImage(bytes), 0, 0)
    const actual = assembled.getImageData(0, 0, 750, 1500).data
    const expected = original.getImageData(0, 0, 750, 1500).data
    expect(actual.every((value, i) => value === expected[i])).toBe(true)
    expect(size).toHaveLength(2)
    expect(size[0]![0]).toBe(750)
    expect(size[0]![1]).toBeGreaterThanOrEqual(595)
    expect(size[0]![1]).toBeLessThanOrEqual(650)
    expect(size[1]).toEqual([750, 1500 - size[0]![1]!])
    console.info('上传切片像素', size)
  },
)
