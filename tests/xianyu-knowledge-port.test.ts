// @vitest-environment node
import { isolatePlatformCases } from './helpers/platform-isolation'
import { expect, it, vi } from 'vitest'
import { createXianyuKnowledgePort } from '../electron/runtime/xianyu-knowledge-port'
import type { XianyuAdapter } from '../electron/xianyu/adapter'

async function selectedDetail() {
  const url = 'https://img.alicdn.com/example.png'
  const fetch = vi.fn(
    async () =>
      new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), {
        headers: { 'content-type': 'image/png' },
      }),
  )
  const adapter = {
    authenticated: () => true,
    readOnSaleDetail: async () => ({
      sellerId: '99',
      productId: '101',
      title: '商品',
      description: '详情',
      attributes: [],
      images: [url],
      sourceUrl: 'https://www.goofish.com/item?id=101',
      capturedAt: 1,
      price: null,
    }),
    _wc: () => ({ isDestroyed: () => false, session: { fetch } }),
  } as unknown as XianyuAdapter
  const port = createXianyuKnowledgePort(
    () => adapter,
    () => '99',
  )
  const { signal } = new AbortController()
  const identity = { storeId: 'fish', platform: 'xianyu', accountId: '99', platformStoreId: '99' }
  await port.detail('fish', '99', '101', signal)
  return { port, fetch, identity, signal, url }
}

it.each(['job', 'store', 'image'] as const)(
  'rejects a mismatched %s without downloading image bytes',
  async (change) => {
    const f = await selectedDetail()
    await expect(
      f.port.readImage({
        identity: change === 'store' ? { ...f.identity, storeId: 'other' } : f.identity,
        url: change === 'image' ? f.url + 'other' : f.url,
        signal: change === 'job' ? new AbortController().signal : f.signal,
      }),
    ).rejects.toThrow()
    expect(f.fetch).not.toHaveBeenCalled()
  },
)

it('downloads only the authorized image without credentials or redirects', async () => {
  const { port, fetch, identity, signal, url } = await selectedDetail()
  expect(await port.readImage({ identity, url, signal })).toMatchObject({ mimeType: 'image/png' })
  expect(fetch).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ redirect: 'error', credentials: 'omit' }),
  )
})

isolatePlatformCases()
