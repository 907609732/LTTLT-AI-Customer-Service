import type { Image } from '@napi-rs/canvas'
import type { KnowledgeSourceLocator } from '../../src/shared/contracts/knowledge'
import type { ParsedPart } from './sources'
import { compactLearningPng } from './compact-learning-png'
import { knowledgeRequire } from './node-loader'
import { LEARNING_BODY_BYTES, pngDataUrlBytes } from './learning-image-budget'

const MAX_SIDE = 1400
const MIN_SCALED_SHORT_SIDE = 750
const canvas = () => knowledgeRequire('@napi-rs/canvas') as typeof import('@napi-rs/canvas')
type Region = { x: number; y: number; width: number; height: number }

// Search a narrow cross-section of the original. Only a run of near-uniform lines
// counts as a gutter; a horizontal table rule or a single empty text row scores poorly.
function gutter(
  image: Image,
  region: Region,
  vertical: boolean,
  low: number,
  high: number,
  ideal: number,
) {
  if (low >= high) return ideal
  const length = high - low + 1
  const across = Math.min(512, vertical ? region.width : region.height)
  const w = vertical ? across : length,
    h = vertical ? length : across
  const ctx = canvas().createCanvas(w, h).getContext('2d')
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(
    image,
    region.x + (vertical ? 0 : low),
    region.y + (vertical ? low : 0),
    vertical ? region.width : length,
    vertical ? length : region.height,
    0,
    0,
    w,
    h,
  )
  const data = ctx.getImageData(0, 0, w, h).data
  let start = 0,
    best = ideal,
    score = -Infinity,
    previous = -1
  const consider = (end: number) => {
    const size = end - start
    if (size < 6) return
    const middle = low + Math.round((start + end - 1) / 2)
    const white =
      previous >= 0 && Math.min(data[previous]!, data[previous + 1]!, data[previous + 2]!) >= 242
    const candidate =
      Math.min(size, 160) + (white && size >= 12 ? 160 : 0) - Math.abs(middle - ideal) * 0.08
    if (candidate > score) {
      best = start === 0 && end === length ? ideal : middle
      score = candidate
    }
  }
  const differs = (a: number, b: number) =>
    Math.abs(data[a]! - data[b]!) > 12 ||
    Math.abs(data[a + 1]! - data[b + 1]!) > 12 ||
    Math.abs(data[a + 2]! - data[b + 2]!) > 12
  const stride = vertical ? 4 : 4 * w
  // First look for clear gaps. If a margin or table divider spans the gap,
  // allow a small number of non-background pixels only when the mark is stationary.
  for (const allowDividers of [false, true]) {
    const maxMarks = allowDividers ? Math.floor(across * 0.025) : 0
    start = 0
    previous = -1
    for (let line = 0; line < length; line++) {
      const first = 4 * (vertical ? line * w : line)
      const reference = first + Math.floor(across / 3) * stride
      const lastFirst = first - (vertical ? 4 * w : 4)
      let marks = 0
      let flat = true
      for (let j = 0; j < across && flat; j++) {
        const pixel = first + j * stride
        if (!differs(reference, pixel)) continue
        marks++
        flat = marks <= maxMarks && (line === 0 || !differs(pixel, lastFirst + j * stride))
      }
      if (!flat || (previous >= 0 && differs(reference, previous))) {
        consider(line)
        start = flat ? line : line + 1
      }
      previous = flat ? reference : -1
    }
    consider(length)
    if (score > -Infinity) break
  }
  return best
}

function cuts(image: Image, region: Region, vertical: boolean, pieces: number) {
  const length = vertical ? region.height : region.width
  const ends = [0]
  for (let remaining = pieces; remaining > 1; remaining--) {
    const start = ends[ends.length - 1]!
    const balanced = (length - start) / remaining
    const ideal = start + Math.round(balanced)
    const minimumPiece = Math.max(1, Math.ceil(balanced * 0.15))
    const low = Math.max(start + minimumPiece, length - MAX_SIDE * (remaining - 1))
    const high = Math.min(start + MAX_SIDE, length - minimumPiece * (remaining - 1))
    ends.push(gutter(image, region, vertical, low, high, ideal))
  }
  ends.push(length)
  return ends
}

export function learningImageParts(image: Image, locator: KnowledgeSourceLocator): ParsedPart[] {
  const full = { x: 0, y: 0, width: image.width, height: image.height }
  const longest = Math.max(image.width, image.height),
    shortest = Math.min(image.width, image.height)
  const split = longest > MAX_SIDE && shortest * MAX_SIDE < MIN_SCALED_SHORT_SIDE * longest
  const scale = !split && longest > MAX_SIDE ? MAX_SIDE / longest : 1
  const parts: ParsedPart[] = []
  const encode = (r: Region) => {
    const w = Math.max(1, Math.round(r.width * scale)),
      h = Math.max(1, Math.round(r.height * scale))
    const out = canvas().createCanvas(w, h),
      ctx = out.getContext('2d')
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, r.x, r.y, r.width, r.height, 0, 0, w, h)
    let bytes = out.toBuffer('image/png')
    // Reserve space for the singleton request's prompt, provenance and transport envelope.
    const imageBudget = LEARNING_BODY_BYTES - 32768
    if (!split && pngDataUrlBytes(bytes.length) > imageBudget) {
      const pixels = ctx.getImageData(0, 0, w, h).data
      const maxBinary = Math.floor((imageBudget - pngDataUrlBytes(0)) / 4) * 3
      bytes = compactLearningPng(w, h, pixels, maxBinary)
    }
    // In slice mode preserve colors and subdivide only the offending region.
    if (split && pngDataUrlBytes(bytes.length) > imageBudget) {
      const vertical = r.height >= r.width
      const side = vertical ? r.height : r.width
      const end = cuts(image, r, vertical, 2)[1]!
      if (vertical) {
        encode({ ...r, height: end })
        encode({ ...r, y: r.y + end, height: side - end })
      } else {
        encode({ ...r, width: end })
        encode({ ...r, x: r.x + end, width: side - end })
      }
      return
    }
    if (parts.length >= 500) throw Error('图片分块超过500，请拆分文件')
    parts.push({
      text: `图片区域 x=${r.x}, y=${r.y}, 宽=${r.width}, 高=${r.height}`,
      locator: { ...locator, tile: parts.length + 1 },
      image: { bytes, mimeType: 'image/png' },
    })
  }
  if (!split) {
    encode(full)
    return parts
  }
  const nx = Math.ceil(image.width / MAX_SIDE),
    ny = Math.ceil(image.height / MAX_SIDE)
  if (nx * ny > 500) throw Error('图片分块超过500，请拆分文件')
  const xs = cuts(image, full, false, nx),
    ys = cuts(image, full, true, ny)
  const rows = image.height >= image.width
  const major = rows ? ys : xs,
    minor = rows ? xs : ys
  for (let i = 1; i < major.length; i++)
    for (let j = 1; j < minor.length; j++) {
      const col = rows ? j : i,
        row = rows ? i : j
      const x = xs[col - 1]!,
        y = ys[row - 1]!
      encode({ x, y, width: xs[col]! - x, height: ys[row]! - y })
    }
  return parts
}
