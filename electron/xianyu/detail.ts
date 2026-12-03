import { xianyuProductImageUrl as imageUrl } from './image-url'
import type { WebContents } from 'electron'
import { z } from 'zod'
import type { XianyuBridge } from './adapter'
import { checkShopSession, withShopPage } from './shop-page'

export interface XianyuProductDetail {
  sellerId: string
  productId: string
  title: string
  description: string
  attributes: { name: string; value: string }[]
  images: string[]
  price: string | null
  sourceUrl: string
  partialNote?: string
  capturedAt: number
}

const detailFields = z.object({
  href: z.string(),
  attrs: z.array(z.object({ label: z.string(), value: z.string() })).max(60),
  images: z.array(z.string()).max(12),
  attrsPartial: z.boolean(),
  imagesPartial: z.boolean(),
})
const selectors = {
  detailAttrRow: { exact: '[class*="item-main-info--"] [class*="labels--"] > [class*="item--"]' },
  detailAttrLabel: { exact: '[class*="label--"]' },
  detailAttrValue: { exact: '[class*="value--"]' },
  detailImage: {
    exact: '[class*="item-main-window-list-item--"] img',
    fallback: '[class*="item-main-window-carousel--"] img[class*="carouselImg--"]',
  },
}

/** Reads only the detail header and seller's item panel; feed cards and the logged-in user's nav are separate. */
export function readDetailHeader() {
  const main = document.querySelector('[class*="item-main-info--"]')
  const sellerHeader = document.querySelector(
    '[data-spm="itemHeader"],[class*="item-user-container--"]',
  )
  const owners = new Set<string>()
  for (const el of Array.from(sellerHeader?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])) {
    const url = new URL(el.href, location.href)
    if (url.origin === location.origin && url.pathname === '/personal') {
      const id = url.searchParams.get('userId')
      if (id) owners.add(id)
    }
  }
  const text = (node: Element | null | undefined) =>
    ((node as HTMLElement | null)?.innerText ?? node?.textContent ?? '').trim()
  const description = text(main?.querySelector('[class*="desc--"]'))
  const title =
    document.title.match(/^(.+?)[_｜|]\s*闲鱼\s*$/)?.[1]?.trim() ||
    description.split(/[\r\n]/)[0]?.slice(0, 500) ||
    ''
  const price =
    text(
      main?.querySelector(
        '[class~="price"],[class^="price--"],[class*=" price--"],[class^="priceText--"]',
      ),
    ) || null
  return {
    sellerId: owners.size === 1 ? [...owners][0] : null,
    href: location.href,
    title,
    description,
    price,
    ready: Boolean(main && title && owners.size === 1),
    unavailable: !!document.querySelector('[class*="item-main-window--"] [class*="item-status--"]'),
  }
}

export async function readItemPage(
  bridge: XianyuBridge,
  header: () => Promise<ReturnType<typeof readDetailHeader>>,
  sellerId: string,
  productId: string,
  signal: AbortSignal,
): Promise<XianyuProductDetail> {
  const expected = new URL('https://www.goofish.com/item')
  expected.searchParams.set('id', productId)
  const checkUrl = (value: string) => {
    const url = new URL(value)
    if (
      url.origin !== expected.origin ||
      url.pathname !== expected.pathname ||
      url.searchParams.get('id') !== productId
    )
      throw Error('闲鱼商品页面已切换，请重新读取')
  }
  const validatedHeader = async () => {
    signal.throwIfAborted()
    checkUrl(bridge.getURL?.() ?? '')
    const data = await header()
    checkUrl(data.href)
    if (data.sellerId && data.sellerId !== sellerId)
      throw Error('商品详情所属闲鱼店铺与当前店铺不一致')
    if (data.unavailable) throw Error('闲鱼商品状态已变化，请重新核对在售目录')
    return data
  }
  await checkShopSession(bridge, sellerId, signal)
  let data = await validatedHeader()
  for (let i = 0; !data.ready && i < 25; i++) {
    await new Promise((resolve) => setTimeout(resolve, 400))
    if (i % 5 === 0) await checkShopSession(bridge, sellerId, signal)
    data = await validatedHeader()
  }
  if (!data.ready) throw Error('闲鱼商品详情尚未加载完整，无法核对卖家或商品标题')
  const fields = detailFields.parse(
    await bridge.invoke('readProductDetail', { selectors, reportCoverage: true }),
  )
  checkUrl(fields.href)
  await checkShopSession(bridge, sellerId, signal)
  const after = await validatedHeader()
  if (!after.ready || after.sellerId !== sellerId) throw Error('闲鱼商品页面已变化，请重新读取')
  if (data.title.length > 500 || data.description.length > 20000)
    throw Error('闲鱼商品文字超过可保存范围')
  const attributes = fields.attrs.map(({ label, value }) => ({
    name: label.replace(/\s+/g, ' ').trim(),
    value: value.trim(),
  }))
  const usable = fields.images.map(imageUrl)
  const images = [...new Set(usable.filter((s): s is string => !!s))]
  const missing = []
  if (fields.attrsPartial) missing.push('部分商品属性未读取')
  if (fields.imagesPartial || usable.includes(null)) missing.push('部分商品图片未读取')
  signal.throwIfAborted()
  return {
    sellerId,
    productId,
    title: data.title,
    description: data.description,
    price: data.price,
    attributes,
    images,
    sourceUrl: expected.href,
    ...(missing.length ? { partialNote: missing.join('；') } : {}),
    capturedAt: Date.now(),
  }
}

export async function readShopDetail(
  source: WebContents,
  createBridge: (wc: WebContents) => XianyuBridge,
  sellerId: string,
  productId: string,
  signal: AbortSignal,
) {
  if (!/^\d+$/.test(productId) || !/^\d+$/.test(sellerId)) throw Error('闲鱼卖家或商品编号无效')
  const url = new URL('https://www.goofish.com/item')
  url.searchParams.set('id', productId)
  return withShopPage(
    source,
    createBridge,
    url,
    (page, bridge) =>
      readItemPage(
        bridge,
        () => page.executeJavaScript(`(${readDetailHeader.toString()})()`),
        sellerId,
        productId,
        signal,
      ),
    signal,
  )
}
