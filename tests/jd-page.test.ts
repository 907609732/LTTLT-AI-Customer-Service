import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import type { BrowserWindow, Session, WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createJdPageReader, JdItemReadError } from '../electron/jd/page'
import { jdEditLocation, jdListScript, jdOnSaleListUrl } from '../electron/jd/page-script'
import { jdDetailScript } from '../electron/jd/page-fields'

// 执行实际发送给 Electron 的脚本，不连接京麦。
type Dom = { window: Window & typeof globalThis; reconfigure(opts: { url: string }): void }
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options: { url: string; runScripts: 'outside-only' }) => Dom
}
const opened: Dom[] = []
afterEach(() => {
  for (const dom of opened.splice(0)) dom.window.close()
})

const legacy = 'https://wares-jdm.jd.com/list/AllWare'
const editUrl = (id: string) => `https://wares-jdm.jd.com/popPublish?productId=${id}`
const picture = 'https://img10.360buyimg.com/jfs/product.jpg'
const signal = () => new AbortController().signal
const product = (id: string, { code = '', button = false, target = editUrl(id), count = 2 } = {}) => `
  <tr><td><div class="ware-info">
    <img data-src="${picture}">
    <div class="ware-info__name"><span class="product-name">商品 ${id}</span></div>
    <div class="ware-info__text"><span>商品编码：${id}</span><span>货号：${code}</span></div>
    <div>${count} 个 SKU</div>
  </div></td><td>${button ? '<button type="button">修改商品</button>' : `<a href="${target}">修改商品</a>`}</td></tr>`
const list = (products: string, { page = 1, total = 1, last = true, tab = '售卖中' } = {}) => `
  <div role="tab" aria-selected="true">${tab}（${total}）</div>
  <table><thead><tr><th>商品信息</th></tr></thead><tbody>${products}</tbody></table>
  <nav aria-label="pagination"><span class="jd-pagination__total">共 ${total} 条</span>
  <span aria-current="true">${page}</span><button aria-label="下一页" ${last ? 'disabled' : ''}></button></nav>`
const column = (title: string, spec = '') => `<th><div class="custom-header ${spec}"><span class="custom-header__title-text">${title}</span></div></th>`
const sku = (id: string, option: string, price: string) => `<tr class="render-row"><td>${id}</td><td>${option}</td><td><div class="shop-sku-spec-image"></div></td><td><input value="${price}"></td></tr>`
const editForm = (skus = sku('91', '红', '19.90') + sku('92', '蓝', '29.90')) => `
  <form>
    <div class="shop-title"><input placeholder="请输入商品标题" value="商品详情"></div>
    <div class="shop-brand"><input value="品牌 A"></div>
    <div class="shop-itemnum"><input value="M-42"></div>
    <div class="shop-attr-header"><div class="shop-dynamic-component"><div class="shop-dynamic-component-title">材质</div><input value="铁"></div></div>
    <div role="tab" aria-selected="true">一套主图模式</div>
    <div class="shop-spu-img"><div class="main-img"><div class="shop-main-img-upload-wrapper"><img src="${picture}"></div></div></div>
    <div class="shop-multi-video-select"></div>
    <div class="shop-editor_detail-view-content-detail"><p>详情原文</p><img data-src="${picture}"></div>
    <div class="jd-form-item"><span class="jd-form-item__label">发货时效</span><input type="radio" value="sku" checked></div>
    <div class="jd-form-item"><span class="jd-form-item__label">指定快递配送</span><label><input type="radio" checked>不指定</label></div>
    <div class="jd-form-item"><span class="jd-form-item__label">设置运费模版</span><input value="模板 A"></div>
    <table><thead><tr>${column('SKU编码')}${column('颜色', 'anchor_1')}${column('规格图')}${column('京东价')}</tr></thead><tbody>${skus}</tbody></table>
    <button type="submit">保存</button>
  </form>`

function domAt(html: string, url: string) {
  const dom = new JSDOM(`<body>${html}</body>`, { url, runScripts: 'outside-only' })
  opened.push(dom)
  const w = dom.window
  Object.defineProperties(w.HTMLElement.prototype, {
    innerText: { get(this: HTMLElement) { return this.textContent } },
    getClientRects: { value(this: HTMLElement) { return this.closest('[hidden]') ? [] : [{}] } },
    checkVisibility: { value(this: HTMLElement) { return !this.closest('[style="display:none"]') } },
  })
  const submit = vi.fn((e: Event) => e.preventDefault())
  w.document.addEventListener('submit', submit)
  return { dom, w, submit }
}

function fixture(source = domAt(list(product('42')), legacy)) {
  const session = {} as Session
  function makePage(view: ReturnType<typeof domAt>) {
    let destroyed = false
    const frame = {
      frameToken: 'fixture-frame', detached: false,
      get url() { return view.w.location.href },
      executeJavaScript: vi.fn(async (script: string) => view.w.eval(script) as unknown),
    }
    const page = Object.assign(new EventEmitter(), {
      session, mainFrame: frame, getURL: () => frame.url,
      isDestroyed: () => destroyed,
      isLoadingMainFrame: () => false,
      setWindowOpenHandler: vi.fn(),
    })
    const destroy = vi.fn(() => {
      destroyed = true
      frame.detached = true
      page.emit('destroyed')
    })
    return { page, frame, destroy }
  }
  const original = makePage(source)
  const getPage = vi.fn((storeId: string) => storeId === 'local' ? original.page as unknown as WebContents : undefined)
  const windows: { destroy: ReturnType<typeof vi.fn>; loadURL: ReturnType<typeof vi.fn> }[] = []
  const nextPages: ReturnType<typeof domAt>[] = []
  const redirects = new Map<string, string>()
  const create = vi.fn((selected: Session) => {
    expect(selected).toBe(session)
    const view = nextPages.shift()
    if (!view) throw Error('意外创建了采集窗口')
    const { page, destroy } = makePage(view)
    const loadURL = vi.fn(async (url: string) => {
      const target = redirects.get(url) ?? page.getURL()
      if (url !== target) {
        const event = { url: target, isMainFrame: true, preventDefault: vi.fn() }
        page.emit('will-redirect', event, event.url, false, true)
        if (event.preventDefault.mock.calls.length) throw Error(`ERR_FAILED (-2) loading '${url}'`)
      }
    })
    windows.push({ destroy, loadURL })
    return { webContents: page, destroy, loadURL, isDestroyed: page.isDestroyed } as unknown as BrowserWindow
  })
  return { source, original, nextPages, redirects, windows, create, getPage, reader: createJdPageReader(getPage, create) }
}

describe('京麦网页目录与 SKU 详情', () => {
  it('核验真实列表结构，不读取店铺 ID，不采用其他站点', async () => {
    const f = fixture()
    const report = vi.fn()
    f.source.w.document.body.insertAdjacentHTML('afterbegin', '<span>店铺ID：7139</span>')
    const key = await f.reader.identity('local', report)
    expect(await f.reader.identity('local')).toBe(key)
    expect(report.mock.calls.flat().join(' ')).not.toMatch(/7139|商品 42/)
    expect(f.create).not.toHaveBeenCalled()
    f.source.dom.reconfigure({ url: 'https://wares-jdm.jd.com.example.org/ware/wareList' })
    await expect(f.reader.identity('local')).rejects.toThrow('商品列表')
    expect(f.original.frame.executeJavaScript).toHaveBeenCalledTimes(2)
  })

  it('从顶栏账号区读取店铺名，不把导航入口当店名，没有可信节点时不猜', async () => {
    const f = fixture()
    const header = f.source.w.document.createElement('shop-menu-header')
    const shadow = header.attachShadow({ mode: 'open' })
    shadow.innerHTML =
      '<div class="shop-menu-navigate"><span class="shop-menu-navigate__menu-name">京准通</span></div>' +
      '<div class="shop-menu-navcommon__AccountInfo"><span class="shop-menu-accountV1__right-account-top-name" title="店口五金工作室">店口五金工作室</span></div>'
    f.source.w.document.body.append(header)
    await expect(f.reader.shopName('local')).resolves.toBe('店口五金工作室')
    shadow.querySelector('.shop-menu-navcommon__AccountInfo')!.remove()
    await expect(f.reader.shopName('local')).resolves.toBe('')
    header.remove()
    await expect(f.reader.shopName('local')).resolves.toBe('')
  })

  it('读同店在售列表，等待异步分页且不改变原商品窗口', async () => {
    const f = fixture()
    const first = domAt(list(product('42', { code: 'M-42' }), { total: 2, last: false }), jdOnSaleListUrl)
    first.w.document.querySelector('nav button')!.addEventListener('click', () => {
      first.w.document.querySelector('[aria-current]')!.textContent = '2'
      first.w.setTimeout(() => { first.w.document.body.innerHTML = list(product('43'), { total: 2, page: 2 }) }, 35)
    })
    f.nextPages.push(first)
    const key = await f.reader.identity('local')
    await expect(f.reader.list('local', key, signal())).resolves.toEqual({ declared: 2, products: [
      { itemId: '42', title: '商品 42', merchantCode: 'M-42', images: [picture] },
      { itemId: '43', title: '商品 43', merchantCode: '', images: [picture] },
    ] })
    expect(f.windows[0]?.loadURL).toHaveBeenCalledWith(jdOnSaleListUrl)
    expect(f.windows[0]?.destroy).toHaveBeenCalledTimes(1)
    expect(f.source.w.location.href).toBe(legacy)
    expect(f.create).toHaveBeenCalledTimes(1)
  })

  it('只接受声明为在售的列表，并拒绝总数与分页冲突', async () => {
    const f = fixture()
    const all = domAt(list(product('42'), { tab: '全部商品' }), jdOnSaleListUrl)
    expect(all.w.eval(jdListScript('read'))).toBeNull()
    f.nextPages.push(domAt(list(product('42'), { last: false }), jdOnSaleListUrl))
    const key = await f.reader.identity('local')
    await expect(f.reader.list('local', key, signal())).rejects.toThrow('总数与分页不一致')
    expect(f.windows[0]?.destroy).toHaveBeenCalledTimes(1)
  })

  it('捕获所选商品的修改入口，仅读该商品的稳定详情和实际 SKU', async () => {
    const f = fixture()
    const productList = domAt(list(product('42', { button: true }) + product('43'), { total: 2 }), jdOnSaleListUrl)
    const entry = 'https://ware.shop.jd.com/rest/shop/ware/publish3/1/2/42'
    const open = vi.fn()
    productList.w.open = open
    productList.w.document.querySelector('tbody button')!.addEventListener('click', () => productList.w.open(entry))
    const details = domAt(editForm(), editUrl('42'))
    f.nextPages.push(productList, details)
    const key = await f.reader.identity('local')
    await f.reader.list('local', key, signal())
    expect(productList.w.open).toBe(open)
    expect(open).not.toHaveBeenCalled()
    expect(f.create).toHaveBeenCalledTimes(1)
    await expect(f.reader.detail('local', key, '42', signal())).resolves.toMatchObject({
      itemId: '42', merchantCode: 'M-42', description: '详情原文', carousel: [picture], detailImages: [picture], freightTemplate: '模板 A',
      attributes: [{ name: '品牌', value: '品牌 A' }, { name: '材质', value: '铁' }],
      skus: [
        { id: '91', price: '19.90', specs: [{ name: '颜色', value: '红' }] },
        { id: '92', price: '29.90', specs: [{ name: '颜色', value: '蓝' }] },
      ],
    })
    expect(f.windows[1]?.loadURL).toHaveBeenCalledWith(entry)
    expect(f.windows[1]?.destroy).toHaveBeenCalledTimes(1)
    expect(f.create).toHaveBeenCalledTimes(2)
    expect(details.submit).not.toHaveBeenCalled()
  })

  it('拒绝跨商品入口、重复参数以及未在目录的商品', async () => {
    const f = fixture()
    f.nextPages.push(domAt(list(product('42', { target: editUrl('43') })), jdOnSaleListUrl))
    const key = await f.reader.identity('local')
    await f.reader.list('local', key, signal())
    expect(jdEditLocation(`${editUrl('42')}&productId=43`, '42')).toBe(false)
    await expect(f.reader.detail('local', key, '42', signal())).rejects.toBeInstanceOf(JdItemReadError)
    await expect(f.reader.detail('local', key, '43', signal())).rejects.toBeInstanceOf(JdItemReadError)
    expect(f.create).toHaveBeenCalledTimes(1)
  })

  it('拦截不同商品的详情重定向并释放采集窗口', async () => {
    const f = fixture()
    f.nextPages.push(domAt(list(product('42')), jdOnSaleListUrl), domAt(editForm(), editUrl('43')))
    const key = await f.reader.identity('local')
    await f.reader.list('local', key, signal())
    await expect(f.reader.detail('local', key, '42', signal())).rejects.toThrow(
      /^京麦页面跳转被拦截：目标为京麦修改页，未通过采集范围校验。$/,
    )
    expect(f.windows[1]?.destroy).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('只尝试一次同商品修改页的 HTTPS 跳转（再次降级：%s）', async (downgradeAgain) => {
    const f = fixture()
    const entry = 'https://ware.shop.jd.com/rest/shop/ware/publish3/123/456/42'
    const detail = 'https://wares-jdm.jd.com/popPublish/?categoryId=123&productId=42&publishPageType=4'
    const http = detail.replace('https:', 'http:')
    f.redirects.set(entry, http)
    if (downgradeAgain) f.redirects.set(detail, http)
    f.nextPages.push(domAt(list(product('42', { target: entry })), jdOnSaleListUrl), domAt(editForm(), detail))
    const key = await f.reader.identity('local')
    await f.reader.list('local', key, signal())
    const result = f.reader.detail('local', key, '42', signal())
    if (downgradeAgain) await expect(result).rejects.toThrow('未通过采集范围校验')
    else await expect(result).resolves.toMatchObject({ itemId: '42', skus: [{ id: '91' }, { id: '92' }] })
    expect(f.windows[1]?.loadURL.mock.calls).toEqual([[entry], [detail]])
    expect(f.windows[1]?.destroy).toHaveBeenCalledOnce()
  })

  it.each([
    'http://wares-jdm.jd.com/popPublish?productId=43',
    'http://wares-jdm.jd.com/popPublish?productId=42&productId=43',
    'http://wares-jdm.jd.com:8080/popPublish?productId=42',
    'https://wares-jdm.jd.com:8443/popPublish?productId=42',
    'http://wares-jdm.jd.com/ware/wareList?productId=42',
    'http://wares-jdm.jd.com.example.test/popPublish?productId=42',
    'http://fixture-user:fixture-password@wares-jdm.jd.com/popPublish?productId=42',
  ])('不重开未经核验的详情跳转 (%#)', async (redirect) => {
    const f = fixture()
    f.nextPages.push(domAt(list(product('42')), jdOnSaleListUrl), domAt(editForm(), redirect))
    const key = await f.reader.identity('local')
    await f.reader.list('local', key, signal())
    await expect(f.reader.detail('local', key, '42', signal())).rejects.toThrow(
      /^京麦页面跳转被拦截：目标为非采集站点，未通过采集范围校验。$/,
    )
    expect(f.windows[1]?.loadURL.mock.calls).toEqual([[editUrl('42')]])
    expect(f.windows[1]?.destroy).toHaveBeenCalledOnce()
  })

  it('区分入口加载失败与跳转拦截，错误不包含原始链接', async () => {
    const f = fixture()
    const entry = 'https://ware.shop.jd.com/rest/shop/ware/publish3/123/456/42?token=sample-value'
    f.nextPages.push(domAt(list(product('42', { target: entry })), jdOnSaleListUrl), domAt(editForm(), editUrl('42')))
    const key = await f.reader.identity('local')
    await f.reader.list('local', key, signal())
    const create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce((session) => {
      const win = create(session)
      vi.mocked(win.loadURL).mockRejectedValueOnce(Error(`ERR_FAILED (-2) loading '${entry}'`))
      return win
    })
    await expect(f.reader.detail('local', key, '42', signal())).rejects.toThrow(
      /^京麦页面加载失败：入口为京麦旧版修改入口；ERR_FAILED \(-2\)；未观察到主页面跳转被拦截。$/,
    )
    expect(f.windows[1]?.destroy).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('只在已经进入同商品修改页时接续中止的加载 (%s)', async (committed) => {
    const f = fixture()
    f.nextPages.push(domAt(list(product('42')), jdOnSaleListUrl), domAt(editForm(), committed ? editUrl('42') : 'about:blank'))
    const key = await f.reader.identity('local')
    await f.reader.list('local', key, signal())
    const create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(session => {
      const win = create(session)
      vi.mocked(win.loadURL).mockRejectedValueOnce(Error('ERR_ABORTED (-3)'))
      return win
    })
    const result = f.reader.detail('local', key, '42', signal())
    if (committed) await expect(result).resolves.toMatchObject({ itemId: '42', skus: [{ id: '91' }, { id: '92' }] })
    else await expect(result).rejects.toThrow('ERR_ABORTED (-3)')
    expect(f.windows[1]?.destroy).toHaveBeenCalledOnce()
  })

  it('SKU 未达到列表数量时不返回部分详情', async () => {
    const { w } = domAt(editForm(sku('91', '红', '19.90')), editUrl('42'))
    expect(await w.eval(jdDetailScript('42', 2, Date.now() + 150))).toBeNull()
  })

  it('取消或替换来源窗口后不续用旧目录', async () => {
    const f = fixture()
    const key = await f.reader.identity('local')
    const controller = new AbortController()
    f.nextPages.push(domAt(list(product('42')), jdOnSaleListUrl))
    const create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce((session) => {
      const win = create(session)
      vi.mocked(win.loadURL).mockImplementationOnce(() => {
        controller.abort()
        return Promise.resolve()
      })
      return win
    })
    await expect(f.reader.list('local', key, controller.signal)).rejects.toThrow('取消')
    expect(f.windows[0]?.destroy).toHaveBeenCalledTimes(1)
    f.original.frame.frameToken = 'new-frame'
    await expect(f.reader.list('local', key, signal())).rejects.toThrow('页面已变化')
    expect(f.create).toHaveBeenCalledTimes(1)
  })
})
