// Adapted from jd-product-sku/collector.js. Keep the functions serialized into the page self-contained.
export const jdOnSaleListUrl = 'https://wares-jdm.jd.com/ware/wareList?activeTab=OnsaleWare&businessModel=0'

export function approvedJdLocation(href: string) {
  try {
    const u = new URL(href)
    return u.protocol === 'https:' && u.origin === 'https://wares-jdm.jd.com' && !u.username && !u.password && !u.hash
  } catch {
    return false
  }
}

export function jdEditLocation(href: string, productId: string, allowEntry = false) {
  try {
    const u = new URL(href)
    if (u.protocol !== 'https:' || u.username || u.password || u.hash || !/^\d{1,100}$/.test(productId)) return false
    if (u.origin === 'https://wares-jdm.jd.com' && /^\/(popPublish|newPublish)\/?$/.test(u.pathname)) {
      const ids = u.searchParams.getAll('productId')
      return ids.length === 1 && ids[0] === productId
    }
    return allowEntry && u.origin === 'https://ware.shop.jd.com' &&
      /^\/rest\/shop\/ware\/publish3\/\d+\/\d+\/(\d+)\/?$/.exec(u.pathname)?.[1] === productId
  } catch {
    return false
  }
}

export function jdOnSaleLocation(href: string) {
  if (!approvedJdLocation(href)) return false
  const u = new URL(href)
  const tabs = u.searchParams.getAll('activeTab')
  const models = u.searchParams.getAll('businessModel')
  return u.pathname === '/ware/wareList' && tabs.length === 1 && tabs[0] === 'OnsaleWare' && models.length === 1 && models[0] === '0'
}

function inspectList(
  allowed: typeof approvedJdLocation,
  editAllowed: typeof jdEditLocation,
  action: 'probe' | 'read' | number,
) {
  if (window !== window.top || !allowed(location.href)) return null
  if (Array.from(document.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"], input[type="password"]')).some((el) => el.getClientRects().length && el.checkVisibility())) return null
  if (action !== 'probe') {
    const selectedStatus = Array.from(document.querySelectorAll('[role="tab"][aria-selected="true"]'))
      .map((tab) => tab.textContent?.trim() ?? '')
    if (selectedStatus.some((text) => /^(全部商品|已下架)(?:\s*[（(]|\s*$)/.test(text))) return null
  }
  const pagination = document.querySelector('[aria-label="pagination"]')
  const next = pagination?.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')
  const totalText = pagination?.querySelector('.jd-pagination__total')?.textContent?.trim() ?? ''
  const count = /^共\s*([\d,]+)\s*条$/.exec(totalText)?.[1]
  const table = Array.from(document.querySelectorAll('table')).find((t) => t.tHead?.textContent?.includes('商品信息'))
  if (!pagination || !next || count === undefined || !table) return null
  const total = Number(count.replaceAll(',', ''))
  const page = Number(pagination.querySelector('[aria-current="true"]')?.textContent?.trim() ?? (total === 0 ? 1 : NaN))
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(page) || page < 1) return null
  const started = performance.timeOrigin
  if (action === 'probe') return { started }
  const last = next.disabled || next.getAttribute('aria-disabled') === 'true'
  if (typeof action === 'number') {
    if (last || page !== action) return null
    next.click()
    return { started }
  }
  const infos = Array.from(table.querySelectorAll<HTMLElement>('.ware-info'))
  if (infos.length > 1000 || (total === 0) !== (infos.length === 0)) return null
  const products = []
  for (const info of infos) {
    const title = info.querySelector('.ware-info__name .product-name')?.textContent?.trim()
    const labels = Array.from(info.querySelectorAll('.ware-info__text > span')).map((el) => el.textContent?.trim() ?? '')
    // 京麦的数字「商品编码」是商品 ID；商家货号是另一个字段。
    const itemId = labels.map((text) => /^商品编码\s*[:：]\s*(\d{1,100})$/.exec(text)?.[1]).find(Boolean)
    if (!title || !itemId) return null
    const rawCode = labels.map((text) => /^(?:货号|商品货号|商家货号)\s*[:：]\s*(.{0,200})$/.exec(text)?.[1]).find(Boolean)
    const merchantCode = rawCode && !/^[-—]+$/.test(rawCode) ? rawCode.trim() : ''
    const image = info.querySelector<HTMLImageElement>('img')
    const rawImage = image?.getAttribute('data-src') || image?.currentSrc || image?.getAttribute('src')
    let thumbnail: string | undefined
    if (rawImage) {
      try { thumbnail = new URL(rawImage, location.href).href } catch { /* 无合法主图地址。 */ }
    }
    const skuText = info.innerText || info.textContent || ''
    const expectedSkuCount = Number(/(?:^|\s)(\d{1,4})\s*个\s*SKU(?:\s|$)/i.exec(skuText)?.[1] ?? 0)
    const controls = Array.from(info.closest('tr')?.querySelectorAll<HTMLAnchorElement | HTMLButtonElement>('a[href], button') ?? [])
    const control = controls.find((el) => el.textContent?.trim() === '修改商品' && el.getAttribute('aria-disabled') !== 'true')
    let editUrl: string | null = null
    const capture = (raw: unknown) => {
      if (typeof raw !== 'string') return
      try {
        const href = new URL(raw, location.href).href
        if (editAllowed(href, itemId, true)) editUrl = href
      } catch { /* 不跟随未知目标。 */ }
    }
    if (control instanceof HTMLAnchorElement) capture(control.href)
    else if (control && !control.disabled && (!control.form || control.type === 'button')) {
      // 京麦原生按钮同步产生修改页链接。只观察目标，不打开窗口，也不提交任何表单。
      const original = window.open
      window.open = (url) => { capture(url); return null }
      try { control.click() } finally { window.open = original }
    }
    products.push({ itemId, title, merchantCode, editUrl, expectedSkuCount, images: thumbnail ? [thumbnail] : [] })
  }
  return { started, page, total, last, products }
}

export function jdListScript(action: 'probe' | 'read' | number) {
  return `(${inspectList.toString()})((${approvedJdLocation.toString()}),(${jdEditLocation.toString()}),${JSON.stringify(action)})`
}

/**
 * 京麦顶栏是自带 Shadow DOM 的 <shop-menu-header>；店名在账号区的
 * right-account-top-name 节点上。导航条里的「京准通」「商智」等是入口，不是店名，
 * 所以只认这些明确节点；找不到时返回 null，调用方保留原备注。
 */
function inspectShopHeader(allowed: typeof approvedJdLocation) {
  if (window !== window.top || !allowed(location.href)) return null
  const header = document.querySelector('shop-menu-header')
  if (!header) return null
  const clean = (raw: string | null | undefined) =>
    (raw ?? '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim()
  const useful = (raw: string | null | undefined) => {
    const text = clean(raw)
    if (text.length < 2 || text.length > 60) return ''
    if (!/[A-Za-z\u4e00-\u9fa5]/.test(text)) return ''
    return text
  }
  const nameSelectors = [
    '.shop-menu-accountV1__right-account-top-name',
    '.shop-menu-account__right-account-top-name',
    '[class*="right-account-top-name"]',
    '[class*="shop-name"]',
  ]
  const roots: ParentNode[] = [header]
  if (header.shadowRoot) roots.push(header.shadowRoot)
  const seen = new Set<ParentNode>()
  while (roots.length) {
    const root = roots.shift()!
    if (seen.has(root)) continue
    seen.add(root)
    for (const selector of nameSelectors) {
      for (const element of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
        if (element.checkVisibility && !element.checkVisibility()) continue
        const name = useful(element.getAttribute('title')) || useful(element.textContent)
        if (name) return { name }
      }
    }
    for (const element of Array.from(root.querySelectorAll<HTMLElement>('*')))
      if (element.shadowRoot) roots.push(element.shadowRoot)
  }
  const declared = ['shop-name', 'data-shop-name']
    .map((name) => useful(header.getAttribute(name)))
    .find(Boolean)
  return declared ? { name: declared } : null
}

export function jdShopHeaderScript() {
  return `(${inspectShopHeader.toString()})(${approvedJdLocation.toString()})`
}
