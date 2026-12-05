// @vitest-environment node
import { isolatePlatformCases } from './helpers/platform-isolation'
import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import {
  createPlatformProductObserver,
  createPlatformProductEntryObserver,
} from '../electron/platform-product-observer'
import type { NativeHistoryDebugger } from '../electron/platform-learning-chat'

const nativePath = '/glide/v2/mms/query/commit/on_shop/detail'
const nativeUrl = `https://mms.pinduoduo.com${nativePath}`
const record = () => ({
  success: true,
  result: {
    goods_id: 123,
    mall_id: '456',
    out_goods_sn: 'GOODS-CODE',
    goods_name: '门卡',
    goods_desc: '仅支持明确型号',
    secret: 'must-not-project',
    skus: [
      {
        sku_id: '9007199254740993',
        id: 'commit-id-not-sku-id',
        spec: [{ parent_name: '版本', spec_name: '国内版' }],
        out_sku_sn: 'CN-CODE',
        sku69_code: '6901234567892',
        multi_price_in_yuan: '32.00',
        multi_price: 3200,
        quantity: 0,
        quantity_delta: 99,
      },
    ],
  },
})
class DebuggerFixture extends EventEmitter {
  attached = false
  bodies = new Map<string, unknown>()
  exceptions = new Map<string, unknown>()
  enableException = ''
  calls: string[] = []
  attach() {
    this.attached = true
  }
  detach() {
    this.attached = false
  }
  isAttached() {
    return this.attached
  }
  async sendCommand(method: string, input?: { requestId?: string; objectId?: string }) {
    this.calls.push(method)
    if (method === 'Runtime.enable' && this.enableException)
      queueMicrotask(() =>
        this.emit('message', {}, 'Runtime.exceptionThrown', {
          exceptionDetails: { exception: { objectId: this.enableException } },
        }),
      )
    if (method === 'Runtime.callFunctionOn')
      return { result: { value: this.exceptions.get(input?.objectId ?? '') } }
    return method === 'Network.getResponseBody'
      ? { body: JSON.stringify(this.bodies.get(input?.requestId ?? '')), base64Encoded: false }
      : {}
  }
  request(id: string, url = nativeUrl, postData?: string) {
    this.emit('message', {}, 'Network.requestWillBeSent', {
      requestId: id,
      type: 'XHR',
      request: { url, ...(postData ? { postData, method: 'POST' } : {}) },
    })
  }
  finish(id: string, body: unknown, url = nativeUrl, size = 100) {
    this.bodies.set(id, body)
    this.emit('message', {}, 'Network.responseReceived', {
      requestId: id,
      response: { url, status: 200, mimeType: 'application/json' },
    })
    this.emit('message', {}, 'Network.loadingFinished', { requestId: id, encodedDataLength: size })
  }
  response(id: string, body: unknown, url = nativeUrl) {
    this.request(id, url)
    this.finish(id, body, url)
  }
}
function fixture() {
  const api = new DebuggerFixture()
  const observer = createPlatformProductObserver({
    debugger: api as unknown as NativeHistoryDebugger,
    getURL: () => 'https://mms.pinduoduo.com/goods/goods_add?goods_id=123',
    isDestroyed: () => false,
  })
  observer.begin({ productId: '123', mallId: '456' })
  return { api, observer }
}
const signal = () => new AbortController().signal
it('补充属性必须匹配本商品，配送模板须匹配主响应且地域映射已完成', async () => {
  const { api, observer } = fixture()
  const property = 'https://mms.pinduoduo.com/draco-ms/mms/query-goods-property'
  const shipping = 'https://mms.pinduoduo.com/express_inf/cost_template/get_one'
  const regions = 'https://mms.pinduoduo.com/express_inf/cost_template/queryAllRegion'
  try {
    await observer.ready()
    api.response('main', {
      ...record(),
      result: { ...record().result, cats: ['建材', '门锁', null], cost_template_id: 101 },
    })
    await observer.wait(signal())
    api.request('wrong-properties', property, JSON.stringify({ goods_id: 999 }))
    api.finish('wrong-properties', { success: true, result: { goods_properties: [] } }, property)
    await new Promise((r) => setTimeout(r, 10))
    expect(observer.metadata().propertiesReady).not.toBe(true)
    api.request('properties', property, JSON.stringify({ goods_id: 123 }))
    api.finish(
      'properties',
      {
        success: true,
        result: {
          goods_properties: [
            {
              name: '开锁方式',
              values: [
                { value: 'IC卡锁', unit: '' },
                { value: '指纹锁', unit: '' },
              ],
            },
          ],
        },
      },
      property,
    )
    api.response(
      'wrong-template',
      {
        success: true,
        result: { costTemplateId: 202, costTemplateName: '另一模板', dispatchCost: [] },
      },
      shipping,
    )
    api.response('regions', { success: true, result: [{}] }, regions)
    await new Promise((r) => setTimeout(r, 10))
    expect(observer.metadata().shippingReady).toBe(false)
    api.response(
      'template',
      {
        success: true,
        result: { costTemplateId: 101, costTemplateName: '当前模板', dispatchCost: [{}, {}] },
      },
      shipping,
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(observer.metadata()).toMatchObject({
      categoryPath: ['建材', '门锁'],
      propertiesReady: true,
      attributes: [{ name: '开锁方式', value: 'IC卡锁、指纹锁' }],
      shippingReady: true,
      templateName: '当前模板',
      paidGroups: 2,
    })
    observer.begin({ productId: '123', mallId: '456' })
    expect(observer.metadata()).toEqual({})
  } finally {
    observer.dispose()
  }
})
it('仅投影页面自身响应的真实商品SKU字段，编码与条码独立，零库存保留', async () => {
  const { api, observer } = fixture()
  try {
    await observer.ready()
    api.response('detail', record())
    expect(await observer.wait(signal())).toEqual({
      productId: '123',
      mallId: '456',
      merchantCode: 'GOODS-CODE',
      title: '门卡',
      description: '仅支持明确型号',
      attributes: [],
      imageGroups: { carousel: [], detail: [], sku: [] },
      skus: [
        {
          skuId: '9007199254740993',
          specs: [{ name: '版本', value: '国内版' }],
          merchantCode: 'CN-CODE',
          barcode: '6901234567892',
          price: '32.00',
          stock: 0,
          isOnSale: null,
        },
      ],
    })
    expect(api.calls).toEqual(['Network.enable', 'Network.getResponseBody'])
  } finally {
    observer.dispose()
  }
  expect(api.attached).toBe(false)
  expect(api.listenerCount('message')).toBe(0)
})
it.each(['', 'invalid-image', 'http://cdn.example.com/insecure.jpg'])(
  'keeps SKU data and sibling images when one thumbnail is unusable (%s)',
  async (badUrl) => {
    const { api, observer } = fixture()
    try {
      await observer.ready()
      const data = record()
      const sku = data.result.skus[0]!
      const validUrl = 'https://cdn.example.com/second.jpg'
      api.response('detail', {
        ...data,
        result: {
          ...data.result,
          skus: [
            { ...sku, thumb_url: badUrl },
            { ...sku, sku_id: '222', thumb_url: validUrl },
          ],
        },
      })
      const result = await observer.wait(signal())
      expect(result.skus).toHaveLength(2)
      expect(result.skus[0]).toMatchObject({ skuId: sku.sku_id, price: '32.00', stock: 0 })
      expect(result.imageGroups.sku).toEqual([{ skuId: '222', position: 2, url: validUrl }])
    } finally {
      observer.dispose()
    }
  },
)
it('keeps native gallery positions, skips deleted images, and joins SKU images by sku_id', async () => {
  const { api, observer } = fixture()
  try {
    await observer.ready()
    const value = record() as unknown as {
      success: true
      result: Record<string, unknown> & { skus: Array<Record<string, unknown>> }
    }
    value.result.carousel_gallery = [
      { url: 'https://cdn.example.com/carousel-1.jpg' },
      { url: 'https://cdn.example.com/deleted.jpg', is_deleted: true },
      { url: 'https://cdn.example.com/carousel-3.jpg' },
    ]
    value.result.detail_gallery = [{ url: 'https://cdn.example.com/detail-1.webp' }]
    value.result.skus[0]!.thumb_url = 'https://cdn.example.com/sku.png'
    value.result.skus[0]!.is_onsale = 1
    api.response('grouped', value)
    const result = await observer.wait(signal())
    expect(result.imageGroups).toEqual({
      carousel: [
        { url: 'https://cdn.example.com/carousel-1.jpg', position: 1 },
        { url: 'https://cdn.example.com/carousel-3.jpg', position: 3 },
      ],
      detail: [{ url: 'https://cdn.example.com/detail-1.webp', position: 1 }],
      sku: [
        {
          url: 'https://cdn.example.com/sku.png',
          position: 1,
          skuId: '9007199254740993',
        },
      ],
    })
    expect(result.skus[0]).toMatchObject({ skuId: '9007199254740993', isOnSale: 1 })
  } finally {
    observer.dispose()
  }
})
it('接受实页未标记删除与无属性的 null，完整保留10轮播、20详情和3个SKU图', async () => {
  const { api, observer } = fixture()
  try {
    await observer.ready()
    const value = record()
    api.response('nullable', {
      ...value,
      result: {
        ...value.result,
        carousel_gallery: Array.from({ length: 10 }, (_, i) => ({
          url: `https://img.pddpic.com/carousel-${i}.jpg`,
          is_deleted: null,
        })),
        detail_gallery: Array.from({ length: 20 }, (_, i) => ({
          url: `https://img.pddpic.com/detail-${i}.jpg`,
          is_deleted: null,
        })),
        goods_property_list: null,
        skus: Array.from({ length: 3 }, (_, i) => ({
          ...value.result.skus[0],
          sku_id: String(i + 1),
          thumb_url: `https://img.pddpic.com/sku-${i}.jpg`,
        })),
      },
    })
    const result = await observer.wait(signal())
    expect(result.attributes).toEqual([])
    expect(result.imageGroups.carousel).toHaveLength(10)
    expect(result.imageGroups.detail).toHaveLength(20)
    expect(result.imageGroups.sku).toHaveLength(3)
  } finally {
    observer.dispose()
  }
})
it('结构错误报告字段路径与实际类型，不输出原始字段值或响应', async () => {
  const { api, observer } = fixture()
  try {
    await observer.ready()
    const value = record()
    api.response('invalid', {
      ...value,
      result: { ...value.result, goods_property_list: 'secret-token-private-value' },
    })
    const failure = await observer.wait(signal()).catch((cause: unknown) => cause)
    expect(failure).toBeInstanceOf(Error)
    const message = (failure as Error).message
    expect(message).toContain('result.goods_property_list')
    expect(message).toContain('实际类型 string')
    expect(message).not.toContain('secret-token-private-value')
  } finally {
    observer.dispose()
  }
})
it('缺少sku_id不使用提交id，条码缺失不回填商家编码，分价格精确转元', async () => {
  const { api, observer } = fixture()
  try {
    await observer.ready()
    const value = record()
    const sku: Record<string, unknown> = { ...value.result.skus[0], multi_price: 1 }
    delete sku.sku_id
    delete sku.sku69_code
    delete sku.multi_price_in_yuan
    delete sku.quantity
    api.response('detail', { ...value, result: { ...value.result, skus: [sku] } })
    expect((await observer.wait(signal())).skus[0]).toMatchObject({
      skuId: '',
      barcode: '',
      merchantCode: 'CN-CODE',
      price: '0.01',
      stock: null,
    })
  } finally {
    observer.dispose()
  }
})
it('忽略其他路径和来源以及上轮响应，不读取它们的body', async () => {
  const { api, observer } = fixture()
  try {
    await observer.ready()
    api.response('other', { secret: true }, 'https://mms.pinduoduo.com/private/other')
    api.response('foreign', record(), `https://example.com${nativePath}`)
    api.request('old')
    observer.begin({ productId: '123', mallId: '456' })
    api.finish('old', record())
    await expect(observer.wait(signal(), 25)).rejects.toThrow('尚未')
    expect(api.calls).toEqual(['Network.enable'])
  } finally {
    observer.dispose()
  }
})
it.each(['goods_id', 'mall_id'] as const)('拒绝身份不符：%s，begin清除旧结果', async (field) => {
  const { api, observer } = fixture()
  try {
    await observer.ready()
    api.response('first', record())
    await observer.wait(signal())
    observer.begin({ productId: '123', mallId: '456' })
    const value = record()
    api.response('wrong', { ...value, result: { ...value.result, [field]: 'other' } })
    await expect(observer.wait(signal())).rejects.toThrow('身份')
  } finally {
    observer.dispose()
  }
})
it.each(['unsafe-id', 'unsafe-stock', 'price-mismatch', 'negative-price'])(
  '拒绝不可安全使用的数字：%s',
  async (kind) => {
    const { api, observer } = fixture()
    try {
      await observer.ready()
      const value = record()
      const sku: Record<string, unknown> = { ...value.result.skus[0] }
      if (kind === 'unsafe-id') sku.sku_id = 9007199254740992
      if (kind === 'unsafe-stock') sku.quantity = '9007199254740992'
      if (kind === 'price-mismatch') sku.multi_price = 3300
      if (kind === 'negative-price') sku.multi_price_in_yuan = '-1'
      api.response('bad', { ...value, result: { ...value.result, skus: [sku] } })
      await expect(observer.wait(signal())).rejects.toThrow()
    } finally {
      observer.dispose()
    }
  },
)
it('拒绝跨源重定向及超大响应，不读取body', async () => {
  const { api, observer } = fixture()
  try {
    await observer.ready()
    api.request('redirect')
    api.finish('redirect', record(), 'https://example.com/private')
    await expect(observer.wait(signal())).rejects.toThrow('请求失败')
    observer.begin({ productId: '123', mallId: '456' })
    api.request('large')
    api.finish('large', record(), nativeUrl, 2097153)
    await expect(observer.wait(signal())).rejects.toThrow('容量')
    expect(api.calls).toEqual(['Network.enable'])
  } finally {
    observer.dispose()
  }
})
it('取消、观察断开与占用明确失败，dispose幂等', async () => {
  const { api, observer } = fixture()
  try {
    await observer.ready()
    const controller = new AbortController()
    controller.abort()
    await expect(observer.wait(controller.signal)).rejects.toThrow()
    api.emit('detach', {}, 'target_closed')
    await expect(observer.wait(signal())).rejects.toThrow('中断')
    expect(() =>
      createPlatformProductObserver({
        debugger: api as unknown as NativeHistoryDebugger,
        getURL: () => nativeUrl,
        isDestroyed: () => false,
      }),
    ).toThrow('占用')
  } finally {
    observer.dispose()
    observer.dispose()
  }
})

const entryPath = '/glide/v2/mms/edit/commit/create_by_sn'
const entryUrl = `https://mms.pinduoduo.com${entryPath}`
it('在Runtime初始化重放当前页权限异常前绑定商品，保留明确拒绝证据', async () => {
  const api = new DebuggerFixture()
  api.enableException = 'initial-permission'
  api.exceptions.set(api.enableException, { code: 40010, message: '缺少以下权限：编辑商品' })
  const observer = createPlatformProductEntryObserver({
    debugger: api as unknown as NativeHistoryDebugger,
    getURL: () => 'https://mms.pinduoduo.com/goods/goods_list',
    isDestroyed: () => false,
  })
  observer.begin('123')
  try {
    await observer.ready()
    await expect(observer.wait(signal())).resolves.toMatchObject({ status: 'permission-denied' })
  } finally {
    observer.dispose()
  }
})
it('平台在编辑请求前明确拒绝40010编辑权限时返回有限范围，不冒充禁售', async () => {
  const { api, observer } = entryFixture()
  try {
    await observer.ready()
    api.exceptions.set('denied', {
      code: 40010,
      message: '您的账号缺少以下权限：编辑商品，无法使用本页面部分或全部功能',
    })
    api.emit('message', {}, 'Runtime.exceptionThrown', {
      exceptionDetails: { exception: { objectId: 'denied' } },
    })
    const result = await observer.wait(signal())
    expect(result).toMatchObject({
      status: 'permission-denied',
      reason: expect.stringContaining('编辑商品'),
    })
    expect(api.calls).not.toContain('Network.getResponseBody')
  } finally {
    observer.dispose()
  }
})
it.each([
  { code: 40010, message: '缺少以下权限：查询订单' },
  { code: 429, message: '缺少以下权限：编辑商品' },
])('其他权限和限流异常不降级详情范围：$code / $message', async (value) => {
  const { api, observer } = entryFixture()
  try {
    await observer.ready()
    api.exceptions.set('other', value)
    api.emit('message', {}, 'Runtime.exceptionThrown', {
      exceptionDetails: { exception: { objectId: 'other' } },
    })
    await expect(observer.wait(signal(), 25)).rejects.toThrow('尚未确认')
  } finally {
    observer.dispose()
  }
})
it('上一商品的迟到权限异常不覆盖新商品结果', async () => {
  const { api, observer } = entryFixture()
  try {
    await observer.ready()
    api.exceptions.set('old', { code: 40010, message: '缺少以下权限：编辑商品' })
    api.emit('message', {}, 'Runtime.exceptionThrown', {
      exceptionDetails: { exception: { objectId: 'old' } },
    })
    observer.begin('456')
    await expect(observer.wait(signal(), 25)).rejects.toThrow('尚未确认')
  } finally {
    observer.dispose()
  }
})
function entryFixture() {
  const api = new DebuggerFixture()
  const observer = createPlatformProductEntryObserver({
    debugger: api as unknown as NativeHistoryDebugger,
    getURL: () => 'https://mms.pinduoduo.com/goods/goods_list',
    isDestroyed: () => false,
  })
  observer.begin('123')
  return { api, observer }
}
function entryResponse(api: DebuggerFixture, id: string, body: unknown, productId: unknown = 123) {
  api.emit('message', {}, 'Network.requestWillBeSent', {
    requestId: id,
    type: 'XHR',
    request: { url: entryUrl, method: 'POST', postData: JSON.stringify({ goods_id: productId }) },
  })
  api.finish(id, body, entryUrl)
}
it('编辑入口仅900009明确禁售可标blocked，安全截限原因而不暴露响应', async () => {
  const { api, observer } = entryFixture()
  try {
    await observer.ready()
    entryResponse(api, 'blocked', {
      success: false,
      error_code: 900009,
      error_msg: '禁售'.repeat(600),
      result: null,
      private: 'not-projected',
    })
    const result = await observer.wait(signal())
    expect(result.status).toBe('blocked')
    if (result.status === 'blocked') expect(result.reason.length).toBe(1000)
    expect(JSON.stringify(result)).not.toContain('not-projected')
    observer.begin('123')
    entryResponse(api, 'success', {
      success: true,
      result: { goods_id: '123', goods_commit_id: 'not-projected' },
    })
    expect(await observer.wait(signal())).toEqual({ status: 'opened' })
  } finally {
    observer.dispose()
  }
})
it.each([10001, 401, 900010])('编辑入口其他错误%s不得当禁售跳过', async (errorCode) => {
  const { api, observer } = entryFixture()
  try {
    await observer.ready()
    entryResponse(api, 'failed', {
      success: false,
      error_code: errorCode,
      error_msg: '验证或权限错误',
      result: null,
    })
    await expect(observer.wait(signal())).rejects.toThrow('查询失败')
  } finally {
    observer.dispose()
  }
})
it.each([12345, 'commit-sn', null])(
  '原生入口成功结果为%s时只表明受理，不拿提交ID代替商品身份',
  async (result) => {
    const { api, observer } = entryFixture()
    try {
      await observer.ready()
      entryResponse(api, 'opened', { success: true, result })
      expect(await observer.wait(signal())).toEqual({ status: 'opened' })
    } finally {
      observer.dispose()
    }
  },
)
it.each(['456', 9007199254740992])('编辑入口拒绝不匹配或不安全请求商品ID %s', async (productId) => {
  const { api, observer } = entryFixture()
  try {
    await observer.ready()
    entryResponse(api, 'mismatch', { success: false, error_code: 900009, result: null }, productId)
    await expect(observer.wait(signal())).rejects.toThrow('身份')
    expect(api.calls).toEqual(['Network.enable', 'Runtime.enable'])
  } finally {
    observer.dispose()
  }
})
it('编辑入口begin清除旧请求结果，取消和dispose均停止等待', async () => {
  const { api, observer } = entryFixture()
  try {
    await observer.ready()
    entryResponse(api, 'success', { success: true, result: { goods_id: 123 } }, '123')
    expect(await observer.wait(signal())).toEqual({ status: 'opened' })
    observer.begin('123')
    await expect(observer.wait(signal(), 25)).rejects.toThrow('尚未')
    const controller = new AbortController()
    controller.abort()
    await expect(observer.wait(controller.signal)).rejects.toThrow()
    observer.dispose()
    await expect(observer.wait(signal())).rejects.toThrow('关闭')
  } finally {
    observer.dispose()
  }
  expect(api.attached).toBe(false)
})
it('编辑入口没有可核验的请求商品身份时不将禁售错误记到当前商品', async () => {
  const { api, observer } = entryFixture()
  try {
    await observer.ready()
    api.response(
      'entry',
      { success: false, error_code: 900009, error_msg: '商品禁售中，不可编辑', result: null },
      entryUrl,
    )
    await expect(observer.wait(signal(), 30)).rejects.toThrow('身份')
  } finally {
    observer.dispose()
  }
})
it('编辑入口观察忽略其他路径和来源，不读取无关响应', async () => {
  const { api, observer } = entryFixture()
  try {
    await observer.ready()
    api.response('foreign', { private: true }, `https://example.com${entryPath}`)
    api.response('different', { private: true }, nativeUrl)
    await expect(observer.wait(signal(), 25)).rejects.toThrow('尚未')
    expect(api.calls).toEqual(['Network.enable', 'Runtime.enable'])
  } finally {
    observer.dispose()
  }
})

isolatePlatformCases()
it('disposing a read-only observer twice releases all debugger listeners without reading a body', async () => {
  const { api, observer } = fixture()
  await observer.ready()
  observer.dispose()
  observer.dispose()
  expect(api.attached).toBe(false)
  expect(api.listenerCount('message')).toBe(0)
  expect(api.calls).toEqual(['Network.enable'])
})
