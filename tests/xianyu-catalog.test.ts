import { trackPlatformWindow } from './helpers/platform-isolation'
import { isolatePlatformCases } from './helpers/platform-isolation'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { afterEach, expect, it, vi } from 'vitest'
import type { XianyuBridge } from '../electron/xianyu/adapter'
import { readDetailHeader, readItemPage } from '../electron/xianyu/detail'
import { readProfileCatalog } from '../electron/xianyu/catalog'

const bridgeSource = readFileSync('vendor/xianyu-bridge/bridge.js', 'utf8')
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (
    html: string,
    options: { url: string; runScripts: 'outside-only' },
  ) => { window: Window & typeof globalThis }
}
const pages: Window[] = []
afterEach(() => {
  for (const page of pages.splice(0)) page.close()
})

function pageBridge(window: Window & typeof globalThis, href: string) {
  let seq = 0
  const pending = new Map<
    number,
    { resolve: (data: unknown) => void; reject: (error: Error) => void }
  >()
  Object.assign(window, {
    ipc: {
      postMessage(raw: string) {
        const msg = JSON.parse(raw)
        if (msg.kind === 'reply' && pending.has(msg.id)) {
          const promise = pending.get(msg.id)!
          pending.delete(msg.id)
          if (msg.ok)
            promise.resolve(typeof msg.data === 'string' ? JSON.parse(msg.data) : msg.data)
          else promise.reject(Error(msg.err))
        }
      },
    },
  })
  window.eval(bridgeSource)
  const bridge: XianyuBridge = {
    getURL: () => href,
    invoke(op, args) {
      const id = ++seq
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        Reflect.get(window, '__shanhui').handle(
          JSON.stringify({
            id,
            op,
            args: op === 'scanProductCards' ? { ...args, settleMs: 5, idleRounds: 2 } : args,
          }),
        )
      })
    },
  }
  return bridge
}

function profile(total: number, batches: number[][]) {
  const href = 'https://www.goofish.com/personal?userId=213'
  const { window } = trackPlatformWindow(
    new JSDOM(
      `<button role="tab" aria-controls="items">在售${total}</button><main id="items"><a href="/item?id=999"><span class="title">已卖商品</span></a></main>`,
      { url: href, runScripts: 'outside-only' },
    ),
  )
  pages.push(window)
  window.document.cookie = 'unb=213; path=/'
  const render = (ids: number[]) => {
    window.document.querySelector('main')!.innerHTML = ids
      .map((id) => `<a href="/item?id=${id}"><span class="title">商品 ${id}</span></a>`)
      .join('')
  }
  let batch = 0
  window.document.querySelector('button')!.onclick = () => {
    window.document.querySelector('button')!.setAttribute('aria-selected', 'true')
    window.setTimeout(() => render(batches[0]!), 0)
  }
  window.scrollTo = () => {}
  window.scrollBy = () => {
    batch++
    if (batch < batches.length) render(batches[batch]!)
  }
  const bridge = pageBridge(window, href)
  return { window, bridge }
}

it.each([
  {
    batches: [
      [1, 2],
      [2, 3],
      [3, 4],
    ],
  },
  { batches: [[1], [2], [3], [4]] },
])(
  'reads all on-sale batches from the existing DOM bridge without keeping sold cards from the previous tab %s',
  async ({ batches }) => {
    const { bridge } = profile(4, batches)
    const result = await readProfileCatalog(bridge, '213', new AbortController().signal)
    expect(result).toEqual({
      sellerId: '213',
      total: 4,
      complete: true,
      items: [1, 2, 3, 4].map((id) => ({ productId: String(id), title: `商品 ${id}` })),
    })
  },
)
it('reads nested tab counts and scrolls the actual virtual list panel', async () => {
  const { window, bridge } = profile(3, [[1], [2], [3]])
  const tab = window.document.querySelector('button')!
  tab.innerHTML = '<span>在售</span><span>（3）</span>'
  const list = window.document.querySelector('main')!
  list.style.overflowY = 'auto'
  const advancePanel = window.scrollBy.bind(window)
  window.scrollBy = vi.fn()
  Object.defineProperties(list, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 1200 },
    scrollTop: {
      get() {
        return 0
      },
      set(value: number) {
        if (value > 0) advancePanel(0, value)
      },
    },
  })
  const result = await readProfileCatalog(bridge, '213', new AbortController().signal)
  expect(result).toMatchObject({ total: 3, complete: true })
  expect(result.items.map((p) => p.productId)).toEqual(['1', '2', '3'])
})
it('continues past the legacy 500-card limit', async () => {
  const ids = Array.from({ length: 505 }, (_, i) => i + 1)
  const { bridge } = profile(ids.length, [ids.slice(0, 255), ids.slice(254)])
  const result = await readProfileCatalog(bridge, '213', new AbortController().signal)
  expect(result.complete).toBe(true)
  expect(result.items.map((item) => Number(item.productId))).toEqual(ids)
})
it('keeps incomplete scrolls partial and accepts a verified empty catalog', async () => {
  const signal = new AbortController().signal
  expect(await readProfileCatalog(profile(3, [[1]]).bridge, '213', signal)).toMatchObject({
    total: 3,
    complete: false,
  })
  expect(await readProfileCatalog(profile(0, [[]]).bridge, '213', signal)).toMatchObject({
    total: 0,
    complete: true,
    items: [],
  })
})
it('rejects a foreign profile or switched account and stops on a visible platform challenge', async () => {
  const { bridge, window } = profile(1, [[1]])
  const signal = new AbortController().signal
  await expect(readProfileCatalog(bridge, '456', signal)).rejects.toThrow('当前闲鱼店铺')
  window.document.cookie = 'unb=456; path=/'
  await expect(readProfileCatalog(bridge, '213', signal)).rejects.toThrow('身份已变化')
  window.document.cookie = 'unb=213; path=/'
  const frame = window.document.createElement('iframe')
  frame.src = 'https://www.goofish.com/captcha'
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 250 } as DOMRect)
  window.document.body.append(frame)
  await expect(readProfileCatalog(bridge, '213', signal)).rejects.toThrow('人工验证')
})

function itemPage() {
  const href = 'https://www.goofish.com/item?id=123'
  const { window } = trackPlatformWindow(
    new JSDOM(
      `<title>五金配件_闲鱼</title>
    <header data-spm="itemHeader"><a href="/personal?userId=213">五金店</a></header>
    <div class="item-main-container--abc"><div class="item-main-window-list-item--abc"><img src="//img.alicdn.com/main.jpg"></div>
    <div class="item-main-window-list-item--abc"><img src="https://other.invalid/unrelated.jpg"></div>
    <div class="item-main-info--abc"><div class="price--abc">39.90</div><span class="desc--abc">全新配件，适配 M6</span>
    <div class="labels--abc"><div class="item--abc"><div class="label--abc">材质</div><div class="value--abc">铜</div></div></div></div></div>
    <div class="item-feeds-container--abc"><a href="/personal?userId=999">其他卖家</a><img src="https://img.alicdn.com/other.jpg"></div>`,
      { url: href, runScripts: 'outside-only' },
    ),
  )
  pages.push(window)
  window.document.cookie = 'unb=213; path=/'
  const bridge = pageBridge(window, href)
  const header = async () => window.eval(`(${readDetailHeader.toString()})()`)
  const read = () => readItemPage(bridge, header, '213', '123', new AbortController().signal)
  return { window, read, bridge }
}
it('reads the selected seller’s detail, attributes and images without including recommendations', async () => {
  const { read } = itemPage()
  expect(await read()).toMatchObject({
    sellerId: '213',
    productId: '123',
    title: '五金配件',
    description: '全新配件，适配 M6',
    price: '39.90',
    attributes: [{ name: '材质', value: '铜' }],
    images: ['https://img.alicdn.com/main.jpg'],
    sourceUrl: 'https://www.goofish.com/item?id=123',
  })
})
it('refuses a mismatched seller or an item that has left the on-sale catalog', async () => {
  const { read, window } = itemPage()
  window.document.querySelector('header a')!.setAttribute('href', '/personal?userId=999')
  await expect(read()).rejects.toThrow('所属闲鱼店铺')
  window.document.querySelector('header a')!.setAttribute('href', '/personal?userId=213')
  window.document.body.insertAdjacentHTML(
    'beforeend',
    '<div class="item-main-window--a"><div class="item-status--a"></div></div>',
  )
  await expect(read()).rejects.toThrow('状态已变化')
})
it('keeps absent detail fields unknown and rechecks the logged-in seller after reading', async () => {
  const { read, window, bridge } = itemPage()
  window.document.querySelector('.price--abc')!.remove()
  window.document.querySelector('.desc--abc')!.remove()
  expect(await read()).toMatchObject({ price: null, description: '', title: '五金配件' })
  const original = bridge.invoke
  bridge.invoke = async (op, ...rest) => {
    const result = await original(op, ...rest)
    if (op === 'readProductDetail') window.document.cookie = 'unb=999; path=/'
    return result
  }
  await expect(read()).rejects.toThrow('身份已变化')
})

it('marks only actual omitted images or attributes as partial', async () => {
  const { window, read } = itemPage()
  expect((await read()).partialNote).toBe('部分商品图片未读取')
  const gallery = window.document.querySelector('.item-main-window-list-item--abc')!
  window.document.querySelector('img[src*="other.invalid"]')!.parentElement!.remove()
  const row = window.document.querySelector('.labels--abc')!.firstElementChild!
  const addImage = (id: number) =>
    gallery.insertAdjacentHTML('beforeend', `<img src="https://img.alicdn.com/${id}.jpg">`)
  for (let i = 1; i < 12; i++) addImage(i)
  for (let i = 1; i < 60; i++) row.after(row.cloneNode(true))
  const exact = await read()
  expect(exact.images).toHaveLength(12)
  expect(exact.partialNote).toBeUndefined()
  row.after(row.cloneNode(true))
  addImage(12)
  const limited = await read()
  expect(limited.attributes).toHaveLength(60)
  expect(limited.partialNote).toBe('部分商品属性未读取；部分商品图片未读取')
})

isolatePlatformCases()
