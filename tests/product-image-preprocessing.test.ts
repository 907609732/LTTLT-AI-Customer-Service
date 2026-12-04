// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { expect, it } from 'vitest'
import { imageParts, parseKnowledgeFile } from '../electron/knowledge/sources'
import {
  IMAGE_REGION_BATCH_PROMPT,
  parseImageRegions,
  imageResponseRegions,
  readImageResponseArchive,
  LEGACY_IMAGE_PREPROCESSING_VERSION,
  IMAGE_PREPROCESSING_VERSION,
  IMAGE_UNDERSTANDING_PROMPT,
  IMAGE_UNDERSTANDING_PROMPT_VERSION,
  imageUnderstandingCacheKey,
  imageUnderstandingMessages,
  imageUnderstandingContextFingerprint,
} from '../electron/knowledge/image-understanding'
import { estimateContextTokens } from '../electron/context-compression'

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')

/** 使用真实PNG编码与解码验证几何和字节；文字是无品牌合成夹具，不作为模型识字效果证明。 */
function png(width: number, height: number) {
  const canvas = createCanvas(width, height)
  const context = canvas.getContext('2d')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.fillStyle = '#222222'
  context.font = '14px sans-serif'
  context.fillText('A1b2-C3', 12, Math.min(height - 2, 24))
  return canvas.toBuffer('image/png')
}

it('小图仅在显式启用时等比放大，默认导入保持旧尺寸、区域与PNG字节', async () => {
  const bytes = png(320, 160)
  const original = Buffer.from(bytes)
  const locator = { image: 7, line: 2 }
  const ordinary = await imageParts(bytes, locator)
  const disabled = await imageParts(bytes, locator, { upscaleSmallImages: false })
  const enlarged = await imageParts(bytes, locator, { upscaleSmallImages: true })
  expect(ordinary).toHaveLength(1)
  expect(disabled).toEqual(ordinary)
  expect(enlarged).toHaveLength(ordinary.length)
  const before = await loadImage(Buffer.from(ordinary[0]!.image!.bytes))
  const after = await loadImage(Buffer.from(enlarged[0]!.image!.bytes))
  expect([before.width, before.height]).toEqual([320, 160])
  expect([after.width, after.height]).toEqual([640, 320])
  expect(enlarged[0]!.locator).toEqual({ ...locator, tile: 1 })
  expect(enlarged[0]!.text).toBe('图片区域 x=0, y=0, 宽=320, 高=160')
  expect(
    Buffer.from(enlarged[0]!.image!.bytes).equals(Buffer.from(ordinary[0]!.image!.bytes)),
  ).toBe(false)
  expect(bytes).toEqual(original)
  const imported = await parseKnowledgeFile('small.png', bytes)
  expect(imported.parts).toEqual(
    ordinary.map((part) => ({ ...part, locator: { image: 1, tile: 1 } })),
  )
})

it.each([
  { width: 700, height: 800, expected: [1225, 1400] },
  { width: 1000, height: 500, expected: [1400, 700] },
  { width: 700, height: 700, expected: [1400, 1400] },
  { width: 1400, height: 1000, expected: [1400, 1000] },
])('完整tile $width×$height 放大不超过2倍或1400边界', async ({ width, height, expected }) => {
  const parts = await imageParts(png(width, height), { image: 1 }, { upscaleSmallImages: true })
  expect(parts).toHaveLength(1)
  const image = await loadImage(Buffer.from(parts[0]!.image!.bytes))
  expect([image.width, image.height]).toEqual(expected)
  expect(image.width).toBeLessThanOrEqual(Math.min(1400, width * 2))
  expect(image.height).toBeLessThanOrEqual(Math.min(1400, height * 2))
  expect(Math.abs(image.width / width - image.height / height)).toBeLessThanOrEqual(
    1 / Math.min(width, height),
  )
})

it('长宽图全部原区域恰好覆盖，边角tile放大而不裁切、不增加区域数或改定位', async () => {
  const canvas = createCanvas(1501, 1503)
  const context = canvas.getContext('2d')
  const regions = [
    { x: 0, y: 0, width: 1400, height: 1400, color: '#ff0000', pixel: [255, 0, 0, 255] },
    { x: 1400, y: 0, width: 101, height: 1400, color: '#00ff00', pixel: [0, 255, 0, 255] },
    { x: 0, y: 1400, width: 1400, height: 103, color: '#0000ff', pixel: [0, 0, 255, 255] },
    { x: 1400, y: 1400, width: 101, height: 103, color: '#ffff00', pixel: [255, 255, 0, 255] },
  ]
  for (const region of regions) {
    context.fillStyle = region.color
    context.fillRect(region.x, region.y, region.width, region.height)
  }
  const bytes = canvas.toBuffer('image/png')
  const ordinary = await imageParts(bytes, { image: 4 })
  const enlarged = await imageParts(bytes, { image: 4 }, { upscaleSmallImages: true })
  expect(enlarged).toHaveLength(4)
  expect(enlarged).toHaveLength(ordinary.length)
  expect(regions.reduce((sum, region) => sum + region.width * region.height, 0)).toBe(1501 * 1503)
  for (const [index, region] of regions.entries()) {
    const part = enlarged[index]!
    expect(part.text).toBe(
      `图片区域 x=${region.x}, y=${region.y}, 宽=${region.width}, 高=${region.height}`,
    )
    expect(part.locator).toEqual({ image: 4, tile: index + 1 })
    expect(part.text).toBe(ordinary[index]!.text)
    const image = await loadImage(Buffer.from(part.image!.bytes))
    expect([image.width, image.height]).toEqual(
      index === 3 ? [202, 206] : [region.width, region.height],
    )
    const decoded = createCanvas(image.width, image.height)
    const target = decoded.getContext('2d')
    target.drawImage(image, 0, 0)
    expect([
      ...target.getImageData(Math.floor(image.width / 2), Math.floor(image.height / 2), 1, 1).data,
    ]).toEqual(region.pixel)
  }
})

it('原始PNG磁盘与入参字节不变，送模只使用放大后的规范PNG和原区域编号', async () => {
  const path = 'tests/fixtures/knowledge-ingestion/image.png'
  const bytes = readFileSync(path)
  const originalHash = hash(bytes)
  const parts = await imageParts(bytes, { image: 1 }, { upscaleSmallImages: true })
  const messages = imageUnderstandingMessages(parts[0]!.image!.bytes, {
    index: 1,
    count: parts.length,
  })
  expect(messages[0]).toEqual({ role: 'system', content: IMAGE_UNDERSTANDING_PROMPT })
  const content = messages[1]!.content
  if (typeof content === 'string') throw Error('图片请求必须携带真实PNG')
  expect(content.find((part) => part.type === 'text')).toEqual({
    type: 'text',
    text: JSON.stringify({ region: 1, regions: parts.length }),
  })
  const image = content.find((part) => part.type === 'image_url')!
  const wire = Buffer.from(image.image_url.url.replace('data:image/png;base64,', ''), 'base64')
  expect(wire).toEqual(Buffer.from(parts[0]!.image!.bytes))
  expect(wire.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  expect(hash(bytes)).toBe(originalHash)
  expect(hash(readFileSync(path))).toBe(originalHash)
})

it('批量区域按原图绝对编号核验，复看只更新指定区域，原多图响应可回溯', () => {
  const output = (region: number) => ({ region, facts: [], unknowns: [`区域${region}`] })
  expect(() => parseImageRegions({ regions: [output(1), output(1)] }, 1, 2)).toThrow()
  expect(() => parseImageRegions({ regions: [output(1), output(3)] }, 1, 2)).toThrow()
  expect(() => parseImageRegions({ facts: [], unknowns: [] }, 1, 2)).toThrow()
  expect(() => parseImageRegions({ regions: [output(1), output(2)] }, 1, 3)).toThrow()
  const batch = JSON.stringify({ regions: [output(1), output(2)] })
  const archive = readImageResponseArchive(
    JSON.stringify({
      responses: [batch],
      revisits: [{ region: 2, response: JSON.stringify({ facts: [], unknowns: ['复看后'] }) }],
    }),
  )
  expect(imageResponseRegions(archive, 2, JSON.parse).map((row) => row.unknowns)).toEqual([
    ['区域1'],
    ['复看后'],
  ])
  expect(archive.responses).toEqual([batch])
})

it('新提示和预处理版本使旧像素key失效，保留原图哈希维度且不暗示品牌答案', () => {
  expect(IMAGE_UNDERSTANDING_PROMPT_VERSION).toBe('product-image-v3')
  expect(IMAGE_PREPROCESSING_VERSION).toBe('png-1400-smart-strips-v4')
  const input = { contentHash: 'fixture-original-hash', modelFingerprint: 'mock-vision' }
  const key = imageUnderstandingCacheKey(input)
  expect(key).toBe(
    hash(
      JSON.stringify([
        IMAGE_UNDERSTANDING_PROMPT_VERSION,
        hash(JSON.stringify([IMAGE_UNDERSTANDING_PROMPT, IMAGE_REGION_BATCH_PROMPT])),
        IMAGE_PREPROCESSING_VERSION,
        input.contentHash,
        input.modelFingerprint,
        '',
      ]),
    ),
  )
  // 已付费旧计划仍须能识别升级前 v3 的精确缓存键。
  const legacyKey = imageUnderstandingCacheKey({
    ...input,
    preprocessingVersion: LEGACY_IMAGE_PREPROCESSING_VERSION,
  })
  expect(legacyKey).toBe('37fe887ab1efd66426e868ab13aaa86a2ded3364ceb052c1c3566abd28466f8c')
  expect(key).not.toBe(legacyKey)
  // 该固定旧值由升级前v1源码提示及相同原图/model tuple计算，不读取或改写历史缓存行。
  expect(key).not.toBe('7bb26d90c1e0f51877bf08e4e7326fa8d0adb30bf495e8387b99a62b8e0433b6')
  expect(imageUnderstandingCacheKey({ ...input, contentHash: 'changed-original-hash' })).not.toBe(
    key,
  )
  expect(imageUnderstandingCacheKey({ ...input, modelFingerprint: 'changed-model' })).not.toBe(key)
  expect(IMAGE_UNDERSTANDING_PROMPT).toContain('逐字辨认')
  expect(IMAGE_UNDERSTANDING_PROMPT).toContain('看不清的字母或品牌必须写入unknowns')
  expect(IMAGE_UNDERSTANDING_PROMPT).not.toMatch(/\b(?:xiaomi|mijia|miwear)\b/iu)
})

it('两个辅助视图精确旋转同一完整tile，宽高交换且角点保持，不改变原区域数', async () => {
  const canvas = createCanvas(80, 40)
  const source = canvas.getContext('2d')
  source.fillStyle = '#ffffff'
  source.fillRect(0, 0, 80, 40)
  source.fillStyle = '#ff0000'
  source.fillRect(0, 0, 20, 20)
  source.fillStyle = '#00ff00'
  source.fillRect(60, 20, 20, 20)
  const parts = await imageParts(
    canvas.toBuffer('image/png'),
    { image: 3 },
    {
      upscaleSmallImages: true,
      rotatedViews: true,
    },
  )
  expect(parts).toHaveLength(1)
  expect(parts[0]!.text).toBe('图片区域 x=0, y=0, 宽=80, 高=40')
  expect(parts[0]!.locator).toEqual({ image: 3, tile: 1 })
  expect(parts[0]!.imageViews?.map((view) => view.rotation)).toEqual([90, -90])
  for (const view of parts[0]!.imageViews!) {
    const image = await loadImage(Buffer.from(view.bytes))
    expect([image.width, image.height]).toEqual([80, 160])
    const pixels = createCanvas(image.width, image.height).getContext('2d')
    pixels.drawImage(image, 0, 0)
    const red = view.rotation === 90 ? [60, 20] : [20, 140]
    const green = view.rotation === 90 ? [20, 140] : [60, 20]
    expect([...pixels.getImageData(red[0]!, red[1]!, 1, 1).data]).toEqual([255, 0, 0, 255])
    expect([...pixels.getImageData(green[0]!, green[1]!, 1, 1).data]).toEqual([0, 255, 0, 255])
  }
})

it('三视图在同一请求内明确同一区域，预算按实际3图而非1图计算且模式缓存隔离', async () => {
  const [part] = await imageParts(
    png(320, 160),
    { image: 1 },
    {
      upscaleSmallImages: true,
      rotatedViews: true,
    },
  )
  const messages = imageUnderstandingMessages(
    part!.image!.bytes,
    { index: 1, count: 1 },
    part!.imageViews,
  )
  const content = messages[1]!.content
  if (typeof content === 'string') throw Error('三视图必须携带真实图片')
  expect(content.filter((item) => item.type === 'image_url')).toHaveLength(3)
  const metadata = content.find((item) => item.type === 'text')!
  expect(JSON.parse(metadata.text)).toEqual({
    region: 1,
    regions: 1,
    sameRegionViews: [
      { view: 1, rotation: 0 },
      { view: 2, rotation: 90 },
      { view: 3, rotation: -90 },
    ],
  })
  const onlyText = messages.map((message) => ({
    ...message,
    content:
      typeof message.content === 'string'
        ? message.content
        : message.content.filter((item) => item.type === 'text'),
  }))
  expect(estimateContextTokens(messages) - estimateContextTokens(onlyText)).toBe(3 * 1536)
  const input = { contentHash: 'same-pixels', modelFingerprint: 'mock-vision' }
  expect(imageUnderstandingContextFingerprint('single')).toBe('')
  expect(imageUnderstandingCacheKey(input)).not.toBe(
    imageUnderstandingCacheKey({
      ...input,
      contextFingerprint: imageUnderstandingContextFingerprint('angles-0-90-270'),
    }),
  )
  expect(IMAGE_UNDERSTANDING_PROMPT).toContain('不是三个商品、三个区域或独立证据')
})

it('缺一个角度、单图超限或三图总编码超限在构造请求时明确拒绝，不静默裁图', () => {
  const bytes = png(20, 10)
  expect(() =>
    imageUnderstandingMessages(bytes, { index: 1, count: 1 }, [{ bytes, rotation: 90 }]),
  ).toThrow('完整包含')
  expect(() =>
    imageUnderstandingMessages(Buffer.alloc(8 * 1024 * 1024 + 1), { index: 1, count: 1 }),
  ).toThrow('8MiB')
  const large = Buffer.alloc(4 * 1024 * 1024)
  expect(() =>
    imageUnderstandingMessages(large, { index: 1, count: 1 }, [
      { bytes: large, rotation: 90 },
      { bytes: large, rotation: -90 },
    ]),
  ).toThrow('合计超过15MiB')
})
