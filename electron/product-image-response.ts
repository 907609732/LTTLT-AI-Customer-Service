/** Shared bounded decoding for authenticated platform product images. */
export async function decodeProductImage(
  response: Response,
  readChunk: (
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ) => Promise<ReadableStreamReadResult<Uint8Array>>,
) {
  const mimeType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  const limit = 10 * 1024 * 1024
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get('content-length') ?? 0) > limit ||
    !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)
  )
    throw Error('图片响应失败、类型不受支持或超过10MB')
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await readChunk(reader)
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit) throw Error('图片超过10MB')
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  const match =
    mimeType === 'image/png'
      ? [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)
      : mimeType === 'image/jpeg'
        ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        : mimeType === 'image/gif'
          ? ['GIF87a', 'GIF89a'].includes(new TextDecoder().decode(bytes.subarray(0, 6)))
          : new TextDecoder().decode(bytes.subarray(0, 4)) === 'RIFF' &&
            new TextDecoder().decode(bytes.subarray(8, 12)) === 'WEBP'
  if (!match) throw Error('图片字节与类型不符')
  return { bytes, mimeType }
}
