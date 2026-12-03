// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createXianyuKnowledgePort } from '../electron/runtime/xianyu-knowledge-port'
import type { XianyuAdapter } from '../electron/xianyu/adapter'

it('downloads only the selected detail image for its original shop and job', async () => {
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
  await expect(
    port.readImage({ identity, url, signal: new AbortController().signal }),
  ).rejects.toThrow()
  await expect(
    port.readImage({ identity: { ...identity, storeId: 'other' }, url, signal }),
  ).rejects.toThrow()
  await expect(port.readImage({ identity, url: url + 'other', signal })).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
  expect(await port.readImage({ identity, url, signal })).toMatchObject({ mimeType: 'image/png' })
  expect(fetch).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ redirect: 'error', credentials: 'omit' }),
  )
})
