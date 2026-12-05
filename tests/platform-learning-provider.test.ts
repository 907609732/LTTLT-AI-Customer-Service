import { isolatePlatformCases } from './helpers/platform-isolation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createPddLearningProvider,
  PlatformProductDetailBlockedError,
  PlatformProductDetailPermissionError,
  type PddLearningWindow,
} from '../electron/pdd-learning-provider'
import type { NativeHistoryObserver } from '../electron/platform-learning-chat'

const live = {
  authenticated: true,
  mallId: 'mall-1',
  customerServiceId: 'cs-1',
  storeName: '夹具店',
}
const range = { maxPages: 5, maxRecords: 100, productStatus: 'all' as const }
const providers: ReturnType<typeof createPddLearningProvider>[] = []
afterEach(() => {
  for (const provider of providers.splice(0)) provider.dispose()
  vi.unstubAllGlobals()
})
beforeEach(() => {
  vi.stubGlobal('location', new URL('https://mms.pinduoduo.com/goods/goods_list'))
  document.body.innerHTML = `<main id="pdd-app-skeleton-main-content">
    <div role="tablist"><button role="tab" aria-selected="true">全部商品</button><button role="tab" aria-selected="false">出售中</button></div>
    <table><thead><tr><th>商品信息</th><th>价格</th><th>商品状态</th></tr></thead><tbody>
    <tr><td><a href="https://mobile.yangkeduo.com/goods.html?goods_id=12345678">纯棉上衣</a><span>商品ID：12345678</span></td><td>19.90</td><td>出售中</td></tr>
    </tbody></table><div>共有 1 条</div></main>`
})
function fixture(native = false) {
  const readProductDetail = vi.fn(
    async () =>
      undefined as
        | import('../src/shared/contracts/platform-product').PlatformProductDetail
        | undefined,
  )
  let mallId = 'mall-1',
    origin = 'https://mms.pinduoduo.com/chat-merchant/index.html'
  let active = true,
    destroyed = false,
    shown = 0
  const loaded: string[] = [],
    partitions: string[] = []
  const historyObserver: NativeHistoryObserver = {
    ready: async () => {},
    begin: () => {},
    dispose: () => {},
    waitUsers: async () => ({ mallId: 'mall-1', total: 1, uids: ['buyer-1'] }),
    waitMessages: async () => ({
      mallId: 'mall-1',
      uid: 'buyer-1',
      total: 2,
      pageNum: null,
      messages: [
        { id: 'q', at: Date.parse('2026-11-10T12:00:00+08:00'), type: 0, seller: false },
        { id: 'a', at: Date.parse('2026-11-10T12:01:00+08:00'), type: 0, seller: true },
      ],
    }),
  }
  const history = vi.fn(async (_uid: string, _options: { limit: number }) => ({
    ok: true,
    messages: [
      {
        msgId: 'q',
        from: 'buyer',
        type: 'text',
        content: '多久发货',
        ts: Date.parse('2026-11-10T12:00:00+08:00'),
      },
      {
        msgId: 'a',
        from: 'seller',
        type: 'text',
        content: '以承诺为准',
        ts: Date.parse('2026-11-10T12:01:00+08:00'),
      },
    ],
  }))
  const fetchImage = vi.fn(
    async () =>
      new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]), {
        headers: { 'content-type': 'image/png' },
      }),
  )
  let popup: (details: { url: string }) => { action: 'deny' } = () => ({ action: 'deny' })
  const page = {
    session: { fetch: fetchImage } as unknown as import('electron').Session,
    getURL: () => origin,
    isDestroyed: () => destroyed,
    executeJavaScript: async (script: string) => Function(`return (${script})`)() as unknown,
    setWindowOpenHandler: (handler: typeof popup) => {
      popup = handler
    },
    on: () => {},
  }
  const win: PddLearningWindow = {
    webContents: page,
    loadURL: async (url: string) => {
      loaded.push(url)
      origin = url
      vi.stubGlobal('location', new URL(url))
    },
    isDestroyed: () => destroyed,
    destroy: () => {
      destroyed = true
    },
    show: () => {
      shown++
    },
    setTitle: () => {},
  }
  const adapter = {
    readIdentity: async (): Promise<unknown> => ({ ...live, mallId }),
    _wc: () => page,
    pendingSnapshot: async () => ({ ok: true, count: 1, uids: ['buyer-1'] }),
    conversationHistory: history,
  }
  const provider = createPddLearningProvider({
    namespace: 'local',
    getStore: (id) => ({ id, platform: 'pdd-web', mallId: 'mall-1' }),
    getAdapter: () => adapter,
    accountId: () => 'local',
    assertActive: () => {
      if (!active) throw Error('工作区已变化')
    },
    identityScript: () => JSON.stringify({ ...live }),
    createWindow: (partition) => {
      partitions.push(partition)
      return win
    },
    now: () => 1000,
    ...(!native ? { readProductDetail } : {}),
    timeoutMs: 100,
    createHistoryObserver: () => historyObserver,
    runQuery: async (
      _page: unknown,
      action: () => Promise<void>,
      ready: () => Promise<boolean>,
    ) => {
      await action()
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
      if (!(await ready())) throw Error('尚未确认平台查询完成')
    },
  })
  providers.push(provider)
  return {
    provider,
    readProductDetail,
    fetchImage,
    loaded,
    partitions,
    adapter,
    history,
    historyObserver,
    win,
    mall: (value: string) => {
      mallId = value
    },
    origin: (value: string) => {
      origin = value
    },
    deactivate: () => {
      active = false
    },
    destroyed: () => destroyed,
    shown: () => shown,
    popup: (url: string) => popup({ url }),
  }
}

describe('PDD learning provider real-page boundary', () => {
  it('同一采集任务在首页连续读取详情时复用列表，另起任务重新读取', async () => {
    const f = fixture()
    const identity = await f.provider.identity('shop-1')
    const signal = new AbortController().signal
    const input = { identity, range, cursor: null, signal, productIds: ['12345678'] }
    await f.provider.collectProducts(input)
    await f.provider.collectProducts(input)
    expect(f.readProductDetail).toHaveBeenCalledTimes(2)
    expect(f.loaded).toHaveLength(1)
    await f.provider.collectProducts({ ...input, signal: new AbortController().signal })
    expect(f.loaded).toHaveLength(2)
  })

  it('身份暂不可读只重试一次，明确登出不重试且从不伪造身份', async () => {
    const f = fixture()
    const read = vi.spyOn(f.adapter, 'readIdentity')
    read.mockResolvedValueOnce({
      authenticated: null,
      mallId: '',
      customerServiceId: '',
      storeName: '',
      identityError: '店铺信息获取失败或超时，请重试',
    })
    expect((await f.provider.identity('shop')).platformStoreId).toBe('mall-1')
    expect(read).toHaveBeenCalledTimes(2)
    read.mockClear()
    read.mockResolvedValueOnce({
      authenticated: false,
      mallId: '',
      customerServiceId: '',
      storeName: '',
    })
    await expect(f.provider.identity('shop')).rejects.toThrow('身份尚未核实')
    expect(read).toHaveBeenCalledTimes(1)
  })
  it.each([
    [
      'https://mms.pinduoduo.com/goods/goods_detail?goods_id=12345678&page_num=12',
      '商品原生响应观察接口未就绪',
    ],
    ['https://mms.pinduoduo.com/goods/goods_detail?goods_id=99999999', '详情地址与当前商品不一致'],
    ['https://example.com/goods/goods_detail?goods_id=12345678', '详情地址与当前商品不一致'],
  ])('无 href 标题监听先于点击，核对弹窗商品和来源：%s', async (url, reason) => {
    const f = fixture(true)
    document.querySelector('tbody td')!.innerHTML =
      '<span class="goods-id">ID: 12345678</span><span class="goods-name" data-tracking-click-viewid="ele_blue_title">纯棉上衣</span>'
    const clicks = vi.fn(() => f.popup(url))
    document.querySelector('.goods-name')!.addEventListener('click', clicks)
    const logs: import('../src/shared/contracts/knowledge-pipeline').KnowledgeCollectionDiagnostic[] =
      []
    await expect(
      f.provider.collectProducts({
        identity: await f.provider.identity('shop'),
        range,
        cursor: null,
        signal: new AbortController().signal,
        onDiagnostic: (e) => logs.push(e),
        quiet: true,
      }),
    ).rejects.toThrow(reason)
    expect(clicks).toHaveBeenCalledOnce()
    expect(logs.some((e) => e.message.includes('标题没有 href'))).toBe(true)
    // 失败后恢复常规弹窗拦截，不继续接受迟到导航。
    expect(f.popup(url)).toEqual({ action: 'deny' })
  })
  it.each(['规格编码：SKU-ONLY', '商品ID：12345678'])(
    'does not use the next %s field as an empty merchant code',
    async (next) => {
      const f = fixture(),
        identity = await f.provider.identity('shop')
      document
        .querySelector('tbody td')!
        .insertAdjacentHTML('beforeend', `\n<div>商品编码：\n${next}</div>`)
      const page = await f.provider.collectProducts({
        identity,
        range,
        cursor: null,
        signal: new AbortController().signal,
        catalogOnly: true,
        quiet: true,
      })
      expect(page.items[0]?.merchantCode).toBe('')
    },
  )
  it.each([
    '\u5546\u54c1\u7f16\u7801\uff1a\u7f16\u7801\u673a\u793a\u4f8b',
    '\u5546\u54c1\u7f16\u7801\uff1aABC-123 \u7f16\u7801\u673a',
  ])(
    'does not mistake a product title mentioning 商品编码 for a platform code field %s',
    async (title) => {
      const f = fixture(),
        identity = await f.provider.identity('shop')
      document.querySelector('tbody a')!.textContent = title
      const page = await f.provider.collectProducts({
        identity,
        range,
        cursor: null,
        signal: new AbortController().signal,
        catalogOnly: true,
        quiet: true,
      })
      expect(page.items[0]?.merchantCode).toBeUndefined()
    },
  )
  it('reads the verified list thumbnail and root merchant code without using a SKU code or visiting details', async () => {
    const f = fixture(),
      identity = await f.provider.identity('shop')
    document
      .querySelector('tbody td')!
      .insertAdjacentHTML(
        'beforeend',
        '\n<img src="https://img.pddpic.com/list-thumb.png" />\n<div>商品编码：XM-YSP</div>\n<div>规格编码：SKU-ONLY</div>',
      )
    const page = await f.provider.collectProducts({
      identity,
      range,
      cursor: null,
      signal: new AbortController().signal,
      catalogOnly: true,
      quiet: true,
    })
    expect(page.items[0]).toMatchObject({
      merchantCode: 'XM-YSP',
      thumbnailUrl: 'https://img.pddpic.com/list-thumb.png',
    })
    expect(f.readProductDetail).not.toHaveBeenCalled()
    const image = await f.provider.readProductImage({
      identity,
      url: 'https://img.pddpic.com/list-thumb.png',
      signal: new AbortController().signal,
    })
    expect(image.mimeType).toBe('image/png')
  })
  it('distinguishes a verified empty catalog from unreadable rows and keeps quiet failures hidden', async () => {
    const f = fixture(),
      identity = await f.provider.identity('shop')
    document.querySelector('tbody')!.innerHTML = ''
    document
      .querySelector('#pdd-app-skeleton-main-content')!
      .insertAdjacentHTML('beforeend', '<p>共有 0 条 暂无商品</p>')
    const root = document.querySelector('#pdd-app-skeleton-main-content')!
    root.innerHTML = root.innerHTML.replace('共有 1 条', '')
    const empty = await f.provider.collectProducts({
      identity,
      range,
      cursor: null,
      signal: new AbortController().signal,
      catalogOnly: true,
      quiet: true,
    })
    expect(empty.items).toEqual([])
    expect(empty.total).toBe(0)
    expect(empty.rangeComplete).toBe(true)
    root.innerHTML = root.innerHTML.replace('共有 0 条 暂无商品', '共有 1 条')
    await expect(
      f.provider.collectProducts({
        identity,
        range,
        cursor: null,
        signal: new AbortController().signal,
        catalogOnly: true,
        quiet: true,
      }),
    ).rejects.toThrow('空态')
    expect(f.shown()).toBe(0)
  })
  it('refuses oversized and mislabeled image response bytes', async () => {
    const f = fixture(),
      identity = await f.provider.identity('shop')
    f.readProductDetail.mockResolvedValue({
      productId: '12345678',
      title: '棉衣',
      merchantCode: '',
      description: '',
      attributes: [],
      images: ['https://img.pddpic.com/a.png'],
      skus: [],
      capturedAt: 1000,
      sourceUrl: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=12345678',
      detailStatus: 'complete',
      detailNote: '',
    })
    await f.provider.collectProducts({
      identity,
      range,
      cursor: null,
      signal: new AbortController().signal,
      quiet: true,
    })
    f.fetchImage.mockResolvedValueOnce(
      new Response(new Uint8Array([1]), {
        headers: { 'content-type': 'image/png', 'content-length': '10485761' },
      }),
    )
    await expect(
      f.provider.readProductImage({
        identity,
        url: 'https://img.pddpic.com/a.png',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('10MB')
    f.fetchImage.mockResolvedValueOnce(
      new Response('<html/>', { headers: { 'content-type': 'image/png' } }),
    )
    await expect(
      f.provider.readProductImage({
        identity,
        url: 'https://img.pddpic.com/a.png',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('字节')
  })

  it('registers image bytes only for a current verified detail URL and rejects arbitrary URLs', async () => {
    const f = fixture()
    const identity = await f.provider.identity('shop')
    await expect(
      f.provider.readProductImage({
        identity,
        url: 'https://img.pddpic.com/private.png',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('来源')
    f.readProductDetail.mockResolvedValue({
      productId: '12345678',
      title: '棉衣',
      merchantCode: '',
      description: '',
      attributes: [],
      images: ['https://img.pddpic.com/product.png'],
      skus: [],
      capturedAt: 1000,
      sourceUrl: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=12345678',
      detailStatus: 'complete',
      detailNote: '',
    })
    await f.provider.collectProducts({
      identity,
      range,
      cursor: null,
      signal: new AbortController().signal,
      quiet: true,
    })
    const image = await f.provider.readProductImage({
      identity,
      url: 'https://img.pddpic.com/product.png',
      signal: new AbortController().signal,
    })
    expect(image.mimeType).toBe('image/png')
    expect(image.bytes[0]).toBe(137)
    f.fetchImage.mockResolvedValueOnce(
      new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }),
    )
    await expect(
      f.provider.readProductImage({
        identity,
        url: 'https://img.pddpic.com/product.png',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('图片')
    f.mall('another')
    await expect(
      f.provider.readProductImage({
        identity,
        url: 'https://img.pddpic.com/product.png',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('身份')
  })

  it('retains current verified image URLs when the bounded registry crosses capacity', async () => {
    const f = fixture(),
      identity = await f.provider.identity('shop'),
      signal = new AbortController().signal
    const detail = {
      productId: '12345678',
      title: '棉衣',
      merchantCode: '',
      description: '',
      attributes: [],
      images: Array.from({ length: 20000 }, (_, i) => `https://img.pddpic.com/old-${i}.png`),
      skus: [],
      capturedAt: 1000,
      sourceUrl: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=12345678',
      detailStatus: 'complete' as const,
      detailNote: '',
    }
    f.readProductDetail.mockResolvedValue(detail)
    await f.provider.collectProducts({ identity, range, cursor: null, signal, quiet: true })
    f.readProductDetail.mockResolvedValue({
      ...detail,
      images: ['https://img.pddpic.com/current.png'],
    })
    await f.provider.collectProducts({ identity, range, cursor: null, signal, quiet: true })
    expect(
      (
        await f.provider.readProductImage({
          identity,
          url: 'https://img.pddpic.com/current.png',
          signal,
        })
      ).mimeType,
    ).toBe('image/png')
  })

  it('catalog mode returns list-only material without reading product detail', async () => {
    const f = fixture()
    f.readProductDetail.mockRejectedValue(Error('detail must remain unopened'))
    const result = await f.provider.collectProducts(
      Object.assign(
        {
          identity: await f.provider.identity('shop'),
          range,
          cursor: null,
          signal: new AbortController().signal,
        },
        { catalogOnly: true, quiet: true },
      ),
    )
    expect(result.items.map((item) => item.id)).toEqual(['12345678'])
    expect(result.items[0]?.platformDetail).toBeUndefined()
    expect(result.rangeComplete).toBe(true)
  })
  it('selects a native on-sale tab containing a space and product count', async () => {
    const f = fixture()
    const tabs = [...document.querySelectorAll('[role="tab"]')]
    const onSale = tabs[1]!
    onSale.textContent = '出售中 (1)'
    onSale.addEventListener('click', () => {
      tabs[0]!.setAttribute('aria-selected', 'false')
      onSale.setAttribute('aria-selected', 'true')
    })
    const result = await f.provider.collectProducts({
      identity: await f.provider.identity('shop'),
      range: { ...range, productStatus: 'on-sale' },
      cursor: null,
      signal: new AbortController().signal,
      catalogOnly: true,
    })
    expect(onSale.getAttribute('aria-selected')).toBe('true')
    expect(result.items.map((item) => item.id)).toEqual(['12345678'])
  })
  it('selected-detail mode rejects an item absent from the verified catalog page', async () => {
    const f = fixture()
    await expect(
      f.provider.collectProducts(
        Object.assign(
          {
            identity: await f.provider.identity('shop'),
            range,
            cursor: null,
            signal: new AbortController().signal,
          },
          { productIds: ['99999999'], quiet: true },
        ),
      ),
    ).rejects.toThrow('所选')
  })

  it.each([
    new PlatformProductDetailBlockedError('商品禁售中，不可编辑'),
    new PlatformProductDetailPermissionError('当前账号缺少编辑商品权限'),
  ])('明确受限的详情保留列表并披露范围：%s', async (cause) => {
    const f = fixture()
    f.readProductDetail.mockRejectedValue(cause)
    const result = await f.provider.collectProducts({
      identity: await f.provider.identity('shop'),
      range,
      cursor: null,
      signal: new AbortController().signal,
    })
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.platformDetail).toBeUndefined()
    expect(result.rangeComplete).toBe(false)
    expect(result.scope).toContain(cause.message)
  })
  it('将已核对的原生商品详情与本页同编号商品合并', async () => {
    const f = fixture()
    const detail = {
      productId: '12345678',
      title: '纯棉上衣',
      merchantCode: 'PDD-001',
      description: '纯棉',
      attributes: [],
      images: [],
      skus: [
        {
          skuId: 'sku-red',
          specs: [{ name: '颜色', value: '红' }],
          merchantCode: 'RED',
          barcode: '690000000001',
          price: '19.90',
          stock: 0,
        },
      ],
      capturedAt: 1000,
      sourceUrl: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=12345678',
      detailStatus: 'partial' as const,
      detailNote: '',
    }
    f.readProductDetail.mockResolvedValue(detail)
    const result = await f.provider.collectProducts({
      identity: await f.provider.identity('shop'),
      range,
      cursor: null,
      signal: new AbortController().signal,
    })
    expect(result.items[0]?.platformDetail).toEqual(detail)
    expect(f.readProductDetail).toHaveBeenCalledOnce()
  })
  it('reads a verified goods page using the store login partition and normalizes only visible facts', async () => {
    const f = fixture()
    const identity = await f.provider.identity('shop')
    const result = await f.provider.collectProducts({
      identity,
      range,
      cursor: null,
      signal: new AbortController().signal,
    })
    expect(f.partitions).toEqual(['persist:lingtu-local-shop'])
    expect(f.loaded).toEqual(['https://mms.pinduoduo.com/goods/goods_list'])
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({ id: '12345678', title: '纯棉上衣', specifications: '' })
    expect(result.items[0]!.description).toContain('19.90')
    expect(result.scope).toContain('列表')
    expect(result.total).toBe(1)
  })
  it('refuses foreign origins, wrong malls, stale workspace, and changed platform accounts', async () => {
    const f = fixture()
    f.origin('https://example.com/goods/goods_list')
    await expect(f.provider.identity('shop')).rejects.toThrow('来源')
    f.origin('https://mms.pinduoduo.com/chat-merchant/index.html')
    f.mall('mall-other')
    await expect(f.provider.identity('shop')).rejects.toThrow('店铺')
    f.mall('mall-1')
    const identity = await f.provider.identity('shop')
    f.adapter.readIdentity = async () => ({ ...live, customerServiceId: 'cs-other' })
    await expect(
      f.provider.collectProducts({
        identity,
        range,
        cursor: null,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('身份')
    expect(f.loaded).toEqual([])
    f.deactivate()
    await expect(f.provider.identity('shop')).rejects.toThrow('工作区')
  })
  it('queries backend history and verifies native message totals without using the pending queue', async () => {
    const f = fixture()
    document.body.innerHTML = `<main id="pdd-app-skeleton-main-content"><label data-checked="true">按客服账号查询</label><input placeholder="请选择" value="全部"><input data-testid="beast-core-rangePicker-htmlInput" readonly value="2026-11-01 ~ 2026-11-14"><button>查询</button><div class="cs-message-table-header">消费者账号 聊天记录</div><div class="cs-list"><div class="user-item is-active"><span class="user-name">买***</span></div></div><div class="table-section-left-footer"><li class="PGT_simplePager_fixture" title="1/1"></li><li data-testid="beast-core-pagination-next" class="PGT_disabled_fixture"></li></div><div class="message-list"><div class="new-message-list"><div class="message-item-container" id="message-item-q"><div class="message-item"><span class="message-time">2026-11-10 12:00:00</span><div class="message-body"><p class="message-text">多久发货</p></div></div></div><div class="message-item-container" id="message-item-a"><div class="message-item"><span class="message-time">2026-11-10 12:01:00</span><div class="message-body"><p class="message-text">以承诺为准</p></div></div></div></div></div></main>`
    const identity = await f.provider.identity('shop')
    const result = await f.provider.collectChats({
      identity,
      range: { ...range, from: '2026-11-01', to: '2026-11-14' },
      cursor: null,
      signal: new AbortController().signal,
    })
    expect(f.history).not.toHaveBeenCalled()
    expect(result.items).toEqual([
      {
        id: 'buyer-1',
        uid: 'buyer-1',
        messages: [
          {
            id: 'q',
            from: 'buyer',
            type: 'text',
            text: '多久发货',
            at: Date.parse('2026-11-10T12:00:00+08:00'),
          },
          {
            id: 'a',
            from: 'seller',
            type: 'text',
            text: '以承诺为准',
            at: Date.parse('2026-11-10T12:01:00+08:00'),
          },
        ],
      },
    ])
    expect(result.scope).toContain('后台聊天记录')
    expect(result.total).toBe(1)
    expect(result.rangeComplete).toBe(true)
  })
  it('collects and verifies every native message page instead of stopping at the first twenty', async () => {
    const f = fixture()
    document.body.innerHTML = `<main id="pdd-app-skeleton-main-content"><label data-checked="true">按客服账号查询</label><input placeholder="请选择" value="全部"><input data-testid="beast-core-rangePicker-htmlInput" readonly value="2026-11-01 ~ 2026-11-14"><button>查询</button><div class="cs-message-table-header">消费者账号 聊天记录</div><div class="cs-list"><div class="user-item is-active"><span class="user-name">买***</span></div></div><div class="table-section-left-footer"><li class="PGT_simplePager_fixture" title="1/1"></li><li data-testid="beast-core-pagination-next" class="PGT_disabled_fixture"></li></div><div class="message-list"><div class="new-message-list"></div></div><div class="table-section-right-footer"><li class="PGT_pagerItem_fixture PGT_pagerItemActive_fixture">1</li><li data-testid="beast-core-pagination-next"></li></div></main>`
    const render = (part: number) => {
      document.querySelector('.new-message-list')!.innerHTML =
        `<div class="message-item-container" id="message-item-q${part}"><div class="message-item"><span class="message-time">2026-11-10 12:0${part * 2}:00</span><div class="message-body"><p class="message-text">问题${part}</p></div></div></div><div class="message-item-container" id="message-item-a${part}"><div class="message-item"><span class="message-time">2026-11-10 12:0${part * 2 + 1}:00</span><div class="message-body"><p class="message-text">答案${part}</p></div></div></div>`
    }
    render(0)
    let part = 0
    f.historyObserver.waitMessages = async () => ({
      mallId: 'mall-1',
      uid: 'buyer-1',
      total: 4,
      pageNum: part + 1,
      messages: [
        {
          id: `q${part}`,
          at: Date.parse(`2026-11-10T12:0${part * 2}:00+08:00`),
          type: 0,
          seller: false,
        },
        {
          id: `a${part}`,
          at: Date.parse(`2026-11-10T12:0${part * 2 + 1}:00+08:00`),
          type: 0,
          seller: true,
        },
      ],
    })
    document
      .querySelector('.table-section-right-footer [data-testid="beast-core-pagination-next"]')!
      .addEventListener('click', () => {
        part = 1
        document.querySelector(
          '.table-section-right-footer [class*="PGT_pagerItemActive_"]',
        )!.textContent = '2'
        document
          .querySelector('.table-section-right-footer [data-testid="beast-core-pagination-next"]')!
          .classList.add('PGT_disabled_fixture')
        render(1)
      })
    const identity = await f.provider.identity('shop')
    const result = await f.provider.collectChats({
      identity,
      range: { ...range, from: '2026-11-01', to: '2026-11-14' },
      cursor: null,
      signal: new AbortController().signal,
    })
    expect(result.items[0]!.messages.map((message) => message.id)).toEqual(['q0', 'a0', 'q1', 'a1'])
    expect(result.rangeComplete).toBe(true)
  })
  it('rejects ambiguous product structure and visible verification rather than reporting an empty successful page', async () => {
    const f = fixture()
    const identity = await f.provider.identity('shop')
    document.body.innerHTML = '<main id="pdd-app-skeleton-main-content">没有可验证的表格</main>'
    await expect(
      f.provider.collectProducts({
        identity,
        range,
        cursor: null,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('商品')
    document.body.innerHTML = '<div>请完成安全验证</div>'
    const element = document.querySelector('div')!
    element.getClientRects = () =>
      [
        { width: 100, height: 100, bottom: 100, right: 100, top: 0, left: 0 } as DOMRect,
      ] as unknown as DOMRectList
    await expect(f.provider.identity('shop')).rejects.toThrow('人工验证')
  })
  it('cancels pending operations and closes owned collection windows on dispose', async () => {
    const f = fixture()
    await f.provider.reveal('shop', 'products')
    expect(f.loaded).toEqual(['https://mms.pinduoduo.com/goods/goods_list'])
    f.provider.dispose()
    expect(f.destroyed()).toBe(true)
    await expect(f.provider.identity('shop')).rejects.toThrow('关闭')
  })
  it('uses the native goods-status filter before reading the explicitly selected range', async () => {
    const f = fixture()
    document.querySelectorAll('[role="tab"]')[1]!.addEventListener('click', () => {
      document
        .querySelectorAll('[role="tab"]')
        .forEach((tab, index) => tab.setAttribute('aria-selected', String(index === 1)))
    })
    const identity = await f.provider.identity('shop')
    const result = await f.provider.collectProducts({
      identity,
      range: { ...range, productStatus: 'on-sale' },
      cursor: null,
      signal: new AbortController().signal,
    })
    expect(document.querySelectorAll('[role="tab"]')[1]!.getAttribute('aria-selected')).toBe('true')
    expect(result.scope).toContain('在售中')
  })
  it('advances only a verified native next-page control and resumes the validated cursor', async () => {
    const f = fixture()
    document
      .querySelector('main')!
      .insertAdjacentHTML(
        'beforeend',
        '<span aria-current="page">1</span><button aria-label="下一页">下一页</button>',
      )
    document.querySelector('main')!.innerHTML = document
      .querySelector('main')!
      .innerHTML.replace('共有 1 条', '共有 2 条')
    document.querySelector('[aria-label="下一页"]')!.addEventListener('click', () => {
      document.querySelector('[aria-current="page"]')!.textContent = '2'
      document.querySelector('tbody')!.innerHTML =
        '<tr><td><a href="https://mobile.yangkeduo.com/goods.html?goods_id=23456789">麻衬衫</a>商品ID：23456789</td><td>29.90</td><td>出售中</td></tr>'
      document.querySelector('[aria-label="下一页"]')!.setAttribute('disabled', '')
    })
    const identity = await f.provider.identity('shop'),
      signal = new AbortController().signal
    const first = await f.provider.collectProducts({ identity, range, cursor: null, signal })
    expect(first.nextCursor).not.toBeNull()
    const second = await f.provider.collectProducts({
      identity,
      range,
      cursor: first.nextCursor,
      signal,
    })
    expect(second.items[0]!.id).toBe('23456789')
    expect(second.nextCursor).toBeNull()
  })
  it('destroys an owned window when cancellation interrupts its initial navigation', async () => {
    const f = fixture()
    const identity = await f.provider.identity('shop')
    let started = false
    f.win.loadURL = async () => {
      started = true
      return new Promise<void>(() => {})
    }
    const controller = new AbortController()
    const pending = f.provider.collectProducts({
      identity,
      range,
      cursor: null,
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(started).toBe(true))
    controller.abort()
    await expect(pending).rejects.toThrow('取消')
    expect(f.destroyed()).toBe(true)
  })
  it('waits for the native filter query before using the new filter and price together', async () => {
    const f = fixture()
    document.querySelectorAll('[role="tab"]')[1]!.addEventListener('click', () => {
      document
        .querySelectorAll('[role="tab"]')
        .forEach((tab, index) => tab.setAttribute('aria-selected', String(index === 1)))
      setTimeout(() => {
        document.querySelectorAll('tbody td')[1]!.textContent = '29.90'
      }, 25)
    })
    const identity = await f.provider.identity('shop')
    const result = await f.provider.collectProducts({
      identity,
      range: { ...range, productStatus: 'on-sale' },
      cursor: null,
      signal: new AbortController().signal,
    })
    expect(result.items[0]!.description).toContain('29.90')
  })
  it('reads the observed PDD goods-name fields and PGT pagination without inventing specifications', async () => {
    const f = fixture()
    document.body.innerHTML = `<main id="pdd-app-skeleton-main-content">
      <div class="TAB_tabItem_fixture TAB_active_fixture">全部</div><div class="TAB_tabItem_fixture">在售中(26)</div>
      <div class="TB_outerWrapper_fixture"><table><thead><tr><th></th><th>商品信息 批量修改标题</th><th>价格(元)批量修改</th><th>总库存批量修改</th><th>收藏</th><th>累计销量</th><th>30日销量</th><th>商品体检</th><th>创建时间</th><th>操作</th></tr></thead></table>
      <div class="TB_body_fixture"><table><tbody><tr class="TB_tr_fixture"><td></td><td class="goods-info"><div class="detail"><span class="goods-name goods-name_goodsName__fixture">纯棉上衣</span><span class="goods-id">ID: <span class="id0">12345678</span></span></div></td><td>19.90</td><td>12</td><td>0</td><td>3</td><td>1</td><td>正常</td><td>2026-11-01 销售中</td><td>编辑</td></tr></tbody></table></div></div>
      <div class="PGT_outerWrapper_fixture"><span class="PGT_totalText_fixture">共有26条</span><span class="PGT_pagerItem_fixture PGT_pagerItemActive_fixture">1</span><button class="PGT_prev_fixture PGT_disabled_fixture">上一页</button><button class="PGT_next_fixture">下一页</button></div>
      </main>`
    const identity = await f.provider.identity('shop')
    const result = await f.provider.collectProducts({
      identity,
      range,
      cursor: null,
      signal: new AbortController().signal,
    })
    expect(result.items[0]).toMatchObject({ id: '12345678', title: '纯棉上衣', specifications: '' })
    expect(result.items[0]!.description).toContain('销售中')
    expect(result.total).toBe(26)
    expect(result.nextCursor).not.toBeNull()
  })
})

isolatePlatformCases()
