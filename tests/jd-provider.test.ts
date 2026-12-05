import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { createJdCollectionProvider } from '../electron/jd/provider'
import { JdItemReadError } from '../electron/jd/page'
import type { PddProductCollectInput } from '../electron/pdd-learning-provider'

const picture = 'https://img10.360buyimg.com/n1/jfs/picture.jpg'
function fixture() {
  const detail = {
    itemId: '001',
    title: '商品',
    merchantCode: '001-A',
    description: '详情原文',
    attributes: [{ name: '品牌', value: '甲' }],
    services: [{ name: '指定快递配送', value: '不指定' }],
    freightTemplate: '模板 A',
    carousel: [picture],
    detailImages: ['https://img11.360buyimg.com/n1/jfs/detail.jpg'],
    videoUrls: [],
    skus: [{ id: '009', price: '59.90', specs: [{ name: '颜色', value: '红色' }], images: [picture] }],
  }
  const product = {
    itemId: detail.itemId,
    title: detail.title,
    merchantCode: detail.merchantCode,
    images: ['http://127.0.0.1/a', picture],
  }
  const reader = {
    identity: vi.fn(async () => '123'),
    shopName: vi.fn(async () => '测试旗舰店'),
    list: vi.fn(async () => ({ declared: 1, products: [product] })),
    detail: vi.fn(async () => detail),
  }
  const jpeg = new Uint8Array([255, 216, 255, 217])
  const fetch = vi.fn(async () => new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } }))
  const page = { isDestroyed: () => false, session: { fetch } } as unknown as WebContents
  const getPage = vi.fn((_id: string) => page)
  const onStoreName = vi.fn()
  const provider = createJdCollectionProvider({ getPage, createReadWindow: vi.fn(), onStoreName }, reader)
  const controller = new AbortController()
  const setup = async (): Promise<PddProductCollectInput> => ({
    identity: await provider.identity('local'),
    range: { productStatus: 'on-sale', maxPages: 1000, maxRecords: 10000 },
    cursor: null,
    catalogOnly: true,
    signal: controller.signal,
  })
  return { provider, reader, detail, product, controller, setup, fetch, getPage, page, jpeg, onStoreName }
}

describe('京麦知识库商品来源', () => {
  it('登录核验时把顶栏店名交给主进程；普通重核验不再重读顶栏', async () => {
    const { provider, reader, onStoreName } = fixture()
    const identity = await provider.identity('local', true)
    expect(onStoreName).toHaveBeenCalledWith('local', '测试旗舰店')
    await expect(provider.identity('local')).resolves.toEqual(identity)
    expect(reader.shopName).toHaveBeenCalledTimes(1)
    reader.shopName.mockRejectedValueOnce(Error('顶栏未加载'))
    await expect(provider.identity('local', true)).resolves.toEqual(identity)
    expect(onStoreName).toHaveBeenCalledTimes(1)
  })
  it('预览只读目录；声明数量不一致或存在无效编号时不允许宣称完整', async () => {
    const { provider, reader, product, setup } = fixture()
    const input = await setup()
    expect(await provider.collectProducts(input)).toMatchObject({
      rangeComplete: true,
      total: 1,
      items: [{ id: '001', merchantCode: '001-A', thumbnailUrl: picture }],
    })
    reader.list.mockResolvedValue({ declared: 2, products: [product, { ...product, itemId: '' }] })
    expect(await provider.collectProducts(input)).toMatchObject({
      rangeComplete: false,
      total: 2,
      items: [{ id: '001', merchantCode: '001-A', thumbnailUrl: picture }],
    })
    expect(reader.detail).not.toHaveBeenCalled()
  })
  it('目录缩略图使用独立信号下载，只允许原窗口、会话和已验证的图', async () => {
    const { provider, setup, fetch, getPage, page, jpeg } = fixture()
    const input = await setup()
    await provider.collectProducts(input)
    const request = { identity: input.identity, url: picture, signal: new AbortController().signal }
    await expect(provider.readProductImage(request)).resolves.toEqual({ bytes: jpeg, mimeType: 'image/jpeg' })
    expect(fetch).toHaveBeenCalledWith(picture, expect.objectContaining({ credentials: 'omit', redirect: 'error' }))
    await expect(provider.readProductImage({ ...request, url: 'http://127.0.0.1/a' })).rejects.toThrow('不属于')
    await expect(provider.readProductImage({ ...request, identity: { ...input.identity, storeId: 'other' } })).rejects.toThrow('不属于')
    await expect(provider.readProductImage({ ...request, identity: { ...input.identity, accountId: 'new' } })).rejects.toThrow('不属于')
    getPage.mockReturnValue(Object.create(page) as WebContents)
    await expect(provider.readProductImage(request)).rejects.toThrow('不属于')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('默认读取选定商品的京麦 SKU、价格、规格和图片，不伪造库存或条码', async () => {
    const { provider, reader, detail, setup } = fixture()
    const { catalogOnly: _preview, ...selection } = await setup()
    const input = { ...selection, productIds: ['001'] }
    const result = await provider.collectProducts(input)
    expect(reader.detail).toHaveBeenCalledWith('local', '123', '001', input.signal)
    expect(result.items[0]).toMatchObject({
      id: '001',
      specifications: '品牌: 甲',
      merchantCode: '001-A',
      thumbnailUrl: picture,
      sourceUrl: 'https://wares-jdm.jd.com/ware/wareList?activeTab=OnsaleWare&businessModel=0',
      platformDetail: {
        merchantCode: '001-A',
        skuInventoryKnown: false,
        skus: [{ skuId: '009', price: '59.90', stock: null, barcode: '', merchantCode: '', specs: [{ name: '颜色', value: '红色' }] }],
        images: [picture, ...detail.detailImages],
        imageGroups: { sku: [{ url: picture, skuId: '009', position: 1 }] },
        serviceCommitments: detail.services,
        shipping: { templateName: '模板 A', freeRegions: null },
      },
    })
    await expect(
      provider.readProductImage({
        identity: input.identity,
        signal: new AbortController().signal,
        url: picture,
      }),
    ).rejects.toThrow('不属于')
    await expect(
      provider.readProductImage({
        identity: input.identity,
        signal: input.signal,
        url: 'https://img10.360buyimg.com/other.jpg',
      }),
    ).rejects.toThrow('不属于')
    await expect(provider.readProductImage({ identity: input.identity, signal: input.signal, url: picture })).resolves.toMatchObject({ mimeType: 'image/jpeg' })
    expect(reader.list).not.toHaveBeenCalled()
  })
  it('详情返回时再次检查目录会话；新文档只能用于新的目录', async () => {
    const { provider, reader, detail, setup } = fixture()
    const input = { ...(await setup()), catalogOnly: false, productIds: ['001'] }
    reader.detail.mockImplementationOnce(async () => {
      reader.identity.mockResolvedValue('next-session')
      return detail
    })
    await expect(provider.collectProducts(input)).rejects.toThrow('页面已变化')
    await expect(provider.identity('local')).resolves.toMatchObject({ accountId: 'next-session', platformStoreId: 'jd-window' })
  })
  it('拒绝迟到的取消及不同商品的回包', async () => {
    const { provider, reader, controller, detail, setup } = fixture()
    const input = { ...(await setup()), catalogOnly: false, productIds: ['001'] }
    reader.detail.mockResolvedValueOnce({ ...detail, itemId: '2' })
    await expect(provider.collectProducts(input)).rejects.toThrow('商品编号')
    reader.detail.mockImplementationOnce(async () => {
      controller.abort()
      return detail
    })
    await expect(provider.collectProducts(input)).rejects.toThrow()
  })
  it('只跳过已核验的单件失败，登录或系统错误会暂停整批', async () => {
    const { provider, reader, setup } = fixture()
    const input = { ...(await setup()), catalogOnly: false, productIds: ['001'] }
    reader.detail.mockRejectedValueOnce(new JdItemReadError('商品下架'))
    await expect(provider.collectProducts(input)).resolves.toMatchObject({
      items: [],
      rangeComplete: false,
    })
    reader.detail.mockRejectedValueOnce(new Error('登录已失效'))
    await expect(provider.collectProducts(input)).rejects.toThrow('登录已失效')
  })
  it('单件详情字段失败不降级成可覆盖旧详情的空记录', async () => {
    const { provider, reader, detail, setup } = fixture()
    reader.detail.mockResolvedValueOnce({ ...detail, detailImages: [
      'https://img10.360buyimg.com.example.org/a',
      'http://127.0.0.1/a',
      `${picture}?token=test`,
    ] })
    const result = await provider.collectProducts({
      ...(await setup()),
      catalogOnly: false,
      productIds: ['001'],
    })
    expect(result).toMatchObject({ items: [], rangeComplete: false })
    expect(result.scope).toContain('已跳过')
  })
})
