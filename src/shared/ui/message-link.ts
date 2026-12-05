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
