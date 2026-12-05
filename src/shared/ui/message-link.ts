export function describeMessageLink(text: string) {
  const value = text.trim()
  if (!/^https?:\/\/[^\s]+$/i.test(value)) return null
  try {
    const url = new URL(value)
    const platform =
      url.hostname === 'mobile.yangkeduo.com' && url.pathname === '/goods.html'
        ? 'pdd-web'
        : url.hostname === 'www.goofish.com' && url.pathname === '/item'
          ? 'xianyu'
          : undefined
    const ids = platform ? url.searchParams.getAll(platform === 'pdd-web' ? 'goods_id' : 'id') : []
    const [id] = ids
    const productId =
      !url.username &&
      !url.password &&
      !url.port &&
      ids.length === 1 &&
      id &&
      /^\d{1,100}$/.test(id)
        ? id
        : undefined
    return { hostname: url.hostname, productId, platform }
  } catch {
    return null
  }
}

export function messageLinkPreview(text: string) {
  const link = describeMessageLink(text)
  if (!link) return text
  return link.productId ? '商品链接 · ' + link.productId : '链接 · ' + link.hostname
}

export type MessageLink = NonNullable<ReturnType<typeof describeMessageLink>>

type LinkProduct = { productId?: string; title?: string; imageUrl?: string }

export function indexMessageLinkProducts(products: readonly (LinkProduct | undefined)[] = []) {
  const byId = new Map<string, LinkProduct>()
  for (const product of products) {
    if (product?.productId) byId.set(product.productId, product)
  }
  return byId
}

export function describeMessageLinkCard(
  link: MessageLink,
  platform: string | undefined,
  catalog: ReadonlyMap<string, LinkProduct>,
  evidence: ReadonlyMap<string, LinkProduct>,
) {
  const id = platform === link.platform ? link.productId : undefined
  const item = id ? catalog.get(id) : undefined
  const recorded = id ? evidence.get(id) : undefined
  return {
    product: Boolean(link.productId),
    title: item?.title || recorded?.title || (link.productId ? '商品链接' : '链接'),
    detail: link.productId ? `商品编号 ${link.productId}` : link.hostname,
    images: [item?.imageUrl, recorded?.imageUrl].filter((url): url is string => Boolean(url)),
  }
}

export type MessageLinkCardDetails = ReturnType<typeof describeMessageLinkCard>
