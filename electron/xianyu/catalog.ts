import { checkShopSession, withShopPage } from './shop-page'
import { z } from 'zod'
import type { WebContents } from 'electron'
import type { XianyuBridge } from './adapter'

const tabCounts = z.object({
  found: z.boolean(),
  onSaleCount: z.number().int().nonnegative().nullable(),
})
const scanResult = z.object({
  items: z.array(z.object({ itemId: z.string().regex(/^\d+$/), title: z.string().trim().min(1) })),
  tab: tabCounts.extend({ clicked: z.boolean() }),
})
const labels = { onSaleText: '在售', soldText: '已售出', verifiedProfile: true }
const selectors = {
  card: {
    exact: 'a[href*="/item?"][href*="id="]',
    fallback: 'a[href^="item?"][href*="id="]',
  },
  cardTitle: {
    exact: '[class*="title" i]',
    fallback: '[title],h2,h3,[class*="desc" i],[class*="name" i]',
  },
}
const verifyLocation = (href: string, sellerId: string) => {
  const url = new URL(href)
  if (
    url.origin !== 'https://www.goofish.com' ||
    url.pathname !== '/personal' ||
    url.searchParams.get('userId') !== sellerId
  )
    throw Error('页面已离开当前闲鱼店铺，请重新读取')
}

export async function readProfileCatalog(
  bridge: XianyuBridge,
  sellerId: string,
  signal: AbortSignal,
) {
  const check = async () => {
    verifyLocation(bridge.getURL?.() ?? '', sellerId)
    await checkShopSession(bridge, sellerId, signal)
  }
  await check()
  const scanned = scanResult.parse(
    await bridge.invoke(
      'scanProductCards',
      {
        selectors,
        ...labels,
        sellerId,
        soldNeedles: ['已售出', '已下架'],
        maxCards: 10000,
        maxRounds: 1600,
        settleMs: 500,
        idleRounds: 7,
      },
      15 * 60_000,
    ),
  )
  await check()
  const counts = tabCounts.parse(await bridge.invoke('readTabCounts', labels))
  if (
    !scanned.tab.clicked ||
    !scanned.tab.found ||
    !counts.found ||
    scanned.tab.onSaleCount !== counts.onSaleCount
  )
    throw Error('闲鱼在售范围已变化，请重新读取')
  const items = scanned.items.map(({ itemId: productId, title }) => ({ productId, title }))
  if (
    new Set(items.map((i) => i.productId)).size !== items.length ||
    (counts.onSaleCount !== null && items.length > counts.onSaleCount)
  )
    throw Error('闲鱼商品列表与在售数量不符，请重新读取')
  signal.throwIfAborted()
  return {
    sellerId,
    items,
    total: counts.onSaleCount,
    complete: items.length === counts.onSaleCount,
  }
}

export async function readShopCatalog(
  source: WebContents,
  createBridge: (wc: WebContents) => XianyuBridge,
  sellerId: string,
  signal: AbortSignal,
) {
  if (!/^\d+$/.test(sellerId)) throw Error('闲鱼卖家编号无效')
  const url = new URL('https://www.goofish.com/personal')
  url.searchParams.set('userId', sellerId)
  return withShopPage(
    source,
    createBridge,
    url,
    (_page, bridge) => readProfileCatalog(bridge, sellerId, signal),
    signal,
  )
}
