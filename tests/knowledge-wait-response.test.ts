// @vitest-environment node
import { createServer, type ServerResponse } from 'node:http'
import { gzipSync } from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeModelFetch } from '../electron/knowledge/wait-response-fetch'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
async function server(handler: (response: ServerResponse) => void) {
  let received = 0
  const endpoint = createServer((_request, response) => {
    received++
    handler(response)
  })
  await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
  cleanups.push(
    () =>
      new Promise((resolve) => {
        endpoint.closeAllConnections()
        endpoint.close(() => resolve())
      }),
  )
  const address = endpoint.address()
  if (!address || typeof address === 'string') throw Error('test_listener_missing')
  return { url: `http://127.0.0.1:${address.port}/v1/chat/completions`, received: () => received }
}
function waitingInit(signal?: AbortSignal): RequestInit & { waitForResponse: boolean } {
  return { method: 'POST', body: '{"stream":false}', waitForResponse: true, signal }
}
it('waits across virtual time beyond 60s for headers and then the entire body, without resubmitting', async () => {
  let response!: ServerResponse
  let seen!: () => void
  const received = new Promise<void>((resolve) => {
    seen = resolve
  })
  const endpoint = await server((value) => {
    response = value
    seen()
  })
  const fallback = vi.fn<typeof fetch>()
  let completed = false
  const result = createKnowledgeModelFetch(fallback)(endpoint.url, waitingInit())
  void result.then(() => {
    completed = true
  })
  await received
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  await vi.advanceTimersByTimeAsync(120000)
  expect(completed).toBe(false)
  response.writeHead(200, { 'content-type': 'application/json' })
  response.write('{"ok":')
  await vi.advanceTimersByTimeAsync(120000)
  expect(completed).toBe(false)
  response.end('true}')
  expect(await (await result).json()).toEqual({ ok: true })
  expect(endpoint.received()).toBe(1)
  expect(fallback).not.toHaveBeenCalled()
})
it('keeps ordinary requests on the existing fetch path', async () => {
  const fallback = vi.fn<typeof fetch>().mockResolvedValue(new Response('normal'))
  const init = { method: 'POST', body: '{}' }
  expect(
    await (await createKnowledgeModelFetch(fallback)('https://example.test/v1', init)).text(),
  ).toBe('normal')
  expect(fallback).toHaveBeenCalledWith('https://example.test/v1', init)
})
it('honors explicit cancellation while waiting and never retries a disconnected response', async () => {
  let seen!: () => void
  const ready = new Promise<void>((resolve) => {
    seen = resolve
  })
  const endpoint = await server(() => seen())
  const controller = new AbortController()
  const pending = createKnowledgeModelFetch()(endpoint.url, waitingInit(controller.signal))
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await ready
  controller.abort()
  await rejected
  expect(endpoint.received()).toBe(1)
})
it('rejects a partial body rather than treating it as a complete response or replaying it', async () => {
  const endpoint = await server((response) => {
    response.writeHead(200, { 'content-length': '1000' })
    response.write('{"incomplete":')
    setImmediate(() => response.destroy())
  })
  await expect(createKnowledgeModelFetch()(endpoint.url, waitingInit())).rejects.toThrow()
  expect(endpoint.received()).toBe(1)
})
it('decodes a complete compressed model envelope and does not follow redirects', async () => {
  const compressed = await server((response) => {
    response.writeHead(200, { 'content-encoding': 'gzip' })
    response.end(gzipSync('{"text":"完整正文"}'))
  })
  const model = createKnowledgeModelFetch()
  expect(await (await model(compressed.url, waitingInit())).json()).toEqual({ text: '完整正文' })
  const redirect = await server((response) => {
    response.writeHead(302, { location: compressed.url })
    response.end('changed endpoint')
  })
  expect((await model(redirect.url, waitingInit())).status).toBe(302)
  expect(compressed.received()).toBe(1)
})
