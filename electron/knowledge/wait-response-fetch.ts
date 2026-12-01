import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import type { Readable } from 'node:stream'

/** 主进程私有传输标记，不序列化到模型JSON或HTTP请求头。 */
interface LearningRequestInit extends RequestInit {
  waitForResponse?: boolean
}
const maxResponseBytes = 16 * 1024 * 1024

/** 学习等待服务端完整结束；无本地时限，连接丢失仍是未知结果，绝不在传输层重发。 */
function waitForResponse(input: string | URL, init: LearningRequestInit): Promise<Response> {
  const url = new URL(input)
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password
  )
    return Promise.reject(Error('learning_transport_endpoint_rejected'))
  if (typeof init.body !== 'string' || init.method !== 'POST')
    return Promise.reject(Error('learning_transport_requires_json_post'))
  const body = init.body
  return new Promise<Response>((resolve, reject) => {
    if (init.signal?.aborted) {
      reject(new DOMException('操作已取消', 'AbortError'))
      return
    }
    const headers = new Headers(init.headers)
    headers.set('accept-encoding', 'identity')
    headers.set('content-length', String(Buffer.byteLength(body)))
    const requestHeaders: Record<string, string> = {}
    headers.forEach((value, key) => {
      requestHeaders[key] = value
    })
    let response: IncomingMessage | undefined
    let reader: Readable | undefined
    let settled = false
    const finish = (error?: unknown, value?: Response) => {
      if (settled) return
      settled = true
      init.signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(value!)
    }
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'POST',
        headers: requestHeaders,
        agent: false,
      },
      (incoming) => {
        response = incoming
        incoming.setTimeout(0)
        const encoding = String(incoming.headers['content-encoding'] ?? '').toLowerCase()
        reader =
          encoding === 'gzip'
            ? incoming.pipe(createGunzip())
            : encoding === 'deflate'
              ? incoming.pipe(createInflate())
              : encoding === 'br'
                ? incoming.pipe(createBrotliDecompress())
                : incoming
        const chunks: Buffer[] = []
        let bytes = 0
        reader.on('data', (chunk: Buffer | string) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          bytes += buffer.byteLength
          // 内存仍有上限；超大响应明确失败，不能截成合法知识。
          if (bytes > maxResponseBytes) {
            finish(Error('learning_response_too_large'))
            request.destroy()
            incoming.destroy()
            reader?.destroy()
          } else chunks.push(buffer)
        })
        reader.once('error', (error) => finish(error))
        incoming.once('aborted', () => finish(Error('learning_response_interrupted')))
        incoming.once('error', (error) => finish(error))
        incoming.once('close', () => {
          if (!incoming.complete) finish(Error('learning_response_interrupted'))
        })
        reader.once('end', () => {
          if (!incoming.complete) {
            finish(Error('learning_response_interrupted'))
            return
          }
          const status = incoming.statusCode ?? 502
          const resultHeaders = new Headers()
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (value === undefined || ['content-length', 'content-encoding'].includes(name))
              continue
            for (const item of Array.isArray(value) ? value : [String(value)])
              resultHeaders.append(name, item)
          }
          try {
            // 不自动跟随重定向，避免将用户Key带到另一个目的地。
            const text = Buffer.concat(chunks).toString('utf8')
            finish(
              undefined,
              new Response([204, 205, 304].includes(status) ? null : text, {
                status,
                statusText: incoming.statusMessage ?? '',
                headers: resultHeaders,
              }),
            )
          } catch (error) {
            finish(error)
          }
        })
      },
    )
    const abort = () => {
      const error = new DOMException('操作已取消', 'AbortError')
      finish(error)
      request.destroy(error)
      response?.destroy()
      reader?.destroy()
    }
    // 不使用fetch的headers/body截止时间；显式取消仍可释放本次连接。
    request.setTimeout(0)
    request.once('socket', (socket) => socket.setTimeout(0))
    request.once('error', (error) => finish(error))
    init.signal?.addEventListener('abort', abort, { once: true })
    if (init.signal?.aborted) abort()
    else request.end(body)
  })
}

/** 只有显式无本地超时的学习请求采用等待传输，普通接待/连接测试保留既有fetch。 */
export function createKnowledgeModelFetch(fallback: typeof fetch = globalThis.fetch): typeof fetch {
  return (input, init) => {
    const learning = init as LearningRequestInit | undefined
    if (!learning?.waitForResponse) return fallback(input, init)
    if (typeof input !== 'string' && !(input instanceof URL))
      return Promise.reject(Error('learning_transport_requires_url'))
    return waitForResponse(input, learning)
  }
}
