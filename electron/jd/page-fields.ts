import { jdEditLocation } from './page-script'

// Adapted from jd-product-sku/detail-collector.js. Only expand sections and scroll the SKU grid.
async function inspectDetail(allowed: typeof jdEditLocation, itemId: string, count: number, deadline: number) {
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const clean = (value: string | null | undefined) => value?.trim() || null
  const label = (el?: Element | null) => clean((el as HTMLElement | undefined)?.innerText ?? el?.textContent)
  const value = (el?: ParentNode | null, selector = 'input:not([type]), input[type="text"], textarea') => clean(el?.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)?.value)
  const items = <T extends Element = HTMLElement>(el: ParentNode | null | undefined, selector: string) => Array.from(el?.querySelectorAll<T>(selector) ?? [])
  const unique = <T>(values: (T | null)[]) => [...new Set(values.filter((v): v is T => v !== null))]
  const started = performance.timeOrigin
  function check() {
    if (window !== window.top || !allowed(location.href, itemId) || performance.timeOrigin !== started)
      throw Error('修改页与所选京麦商品不一致')
  }
  function mediaUrl(raw: string | null | undefined) {
    if (!raw) return null
    try {
      const url = new URL(raw, location.href)
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
    } catch { return null }
  }
  const imageSrc = (img: Element) => mediaUrl(img.getAttribute('data-src') || img.getAttribute('src'))
  const imageUrls = (root?: Element | null) => unique((root?.matches('img') ? [root] : items(root, 'img')).map(imageSrc))
  const missingImages = (root?: Element | null) => items(root, 'img').some((img) => !imageSrc(img))
  const field = (name: string) => items(document, '.jd-form-item__label').find((el) => label(el) === name)?.closest('.jd-form-item')
  function expand(name: string) {
    const section = items(document, '.js-expand-box').find((el) => label(el.querySelector(':scope > .level-3 .title')) === name)
    const toggle = section?.querySelector<HTMLElement>(':scope > .level-3 .js-expand-btn')
    if (toggle && label(toggle) === '展开') toggle.click()
  }
  function attributes() {
    return items(document, '.shop-attr-header .shop-dynamic-component-title').flatMap((title) => {
      const name = label(title)
      const group = title.closest('.shop-dynamic-component')
      const values = unique([
        ...items<HTMLInputElement>(group, 'input:not([type]), input[type="text"], textarea').map((input) => clean(input.value)),
        ...items(group, '.jd-select-v2__selected-item:not(.jd-select-v2__input-wrapper):not(.jd-select-v2__input-calculator), .jd-tag, input:checked').map((node) => label(node.closest('label') ?? node)),
      ]).filter((entry) => !/^(请选择|请输入)$/.test(entry))
      return name && values.length ? [{ name, value: values.join('、') }] : []
    })
  }
  function getSkuTable() {
    for (const table of items<HTMLTableElement>(document, 'table')) {
      const cells = Array.from(table.tHead?.rows[0]?.cells ?? [])
      const names = cells.map((cell) => label(cell.querySelector('.custom-header__title-text')))
      const code = names.indexOf('SKU编码')
      const picture = names.findIndex((name) => name?.startsWith('规格图'))
      const price = names.findIndex((name) => name?.startsWith('京东价'))
      if (code < 0 || picture < 0 || price < 0) continue
      const options = cells.flatMap((cell, index) => {
        const name = names[index]
        const classes = cell.querySelector('.custom-header')?.classList
        return name && Array.from(classes ?? []).some((c) => /^anchor_\d+$/.test(c)) ? [{ index, name }] : []
      })
      return { table, code, picture, price, options }
    }
  }
  async function readSkus({ table, code, picture, price, options }: NonNullable<ReturnType<typeof getSkuTable>>) {
    const rows = new Map<string, { id: string; price: string; specs: { name: string; value: string }[]; images: string[] } | null>()
    function scan() {
      check()
      for (const row of items<HTMLTableRowElement>(table, 'tr.render-row')) {
        const id = label(row.cells[code])
        if (!id || !/^\d{1,100}$/.test(id)) continue
        const gallery = row.cells[picture]?.querySelector('.shop-sku-spec-image')
        const jdPrice = value(row.cells[price])
        const specs = options.flatMap(({ index, name }) => {
          const v = label(row.cells[index])
          return v ? [{ name, value: v }] : []
        })
        const ready = gallery && !missingImages(gallery) && jdPrice && /^\d+(?:\.\d+)?$/.test(jdPrice) && specs.length === options.length
        rows.set(id, ready ? { id, price: jdPrice, specs, images: imageUrls(gallery) } : null)
      }
    }
    const scroll = table.closest<HTMLElement>('.jd-scrollbar__wrap')
    const top = scroll?.scrollTop ?? 0
    try {
      if (scroll && top > 0) { scroll.scrollTop = 0; await delay(150) }
      scan()
      while (scroll && Date.now() < deadline && rows.size < count && scroll.scrollTop + scroll.clientHeight + 1 < scroll.scrollHeight) {
        const before = scroll.scrollTop
        scroll.scrollTop += Math.max(1, Math.floor(scroll.clientHeight / 2))
        if (scroll.scrollTop <= before) break
        await delay(150)
        scan()
      }
    } finally {
      if (scroll && scroll.scrollTop !== top) scroll.scrollTop = top
    }
    const ready = [...rows.values()].filter((row) => row !== null)
    return rows.size === count && ready.length === count ? ready : null
  }
  async function snapshot() {
    const title = value(document, '.shop-title input[placeholder="请输入商品标题"]')
    const preview = document.querySelector('.shop-editor_detail-view-content-detail')
    const skuTable = getSkuTable()
    const videos = document.querySelector('.shop-multi-video-select')
    if (document.readyState !== 'complete' || !title || !preview || !skuTable || !videos || !document.querySelector('.shop-brand input') || !document.querySelector('.shop-attr-header')) return null
    expand('其他属性')
    expand('其他设置')
    const delivery = field('发货时效')
    const dispatch = delivery?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value
    const dispatchTime = dispatch === 'spu' ? value(delivery) : null
    const courier = label(field('指定快递配送')?.querySelector('input:checked')?.closest('label'))
    if ((dispatch !== 'spu' && dispatch !== 'sku') || (dispatch === 'spu' && !dispatchTime) || !courier) return null
    const gallery = document.querySelector('.shop-spu-img')
    const variants = items(document, '.content-item').flatMap((item) => {
      if (!item.querySelector('.sale-tile[drawtitle][attrvaluealias]')) return []
      return items(item, '.shop-sku-img .shop-sku-img-layout').flatMap((group) => {
        const ratio = label(group.querySelector('.shop-sku-img-layout__title'))
        return ratio?.startsWith('1:1') || ratio?.startsWith('3:4') ? [{ ratio, urls: imageUrls(group.querySelector('.shop-sku-img-group')) }] : []
      })
    })
    const square = unique([...imageUrls(gallery?.querySelector('.main-img .shop-main-img-upload-wrapper')), ...variants.filter((v) => v.ratio.startsWith('1:1')).flatMap((v) => v.urls)])
    const tall = unique([...imageUrls(gallery?.querySelector('.long-img .shop-main-img-upload-wrapper')), ...variants.filter((v) => v.ratio.startsWith('3:4')).flatMap((v) => v.urls)])
    const mode = items(document, '[role="tab"][aria-selected="true"]').some((el) => /^(一套|多套)主图模式$/.test(label(el) ?? ''))
    if (!mode || !square.length || items(document, '.shop-spu-img, .shop-sku-img').some(missingImages) || missingImages(preview)) return null
    const videoUrls = unique(items<HTMLMediaElement>(videos, 'video, video source, a[href]').map((el) => {
      const url = mediaUrl(el.currentSrc || el.getAttribute('src') || el.getAttribute('href'))
      return el.tagName !== 'A' || (url && /\.(mp4|m3u8|webm|mov)(?:[?#]|$)/i.test(url)) ? url : null
    }))
    const videoCards = items(videos, '.shop-multi-video-select__content-list-item:not(.shop-multi-video-select__content-list-uploader)')
    if (videoCards.length > videoUrls.length || videoCards.some((card) => !card.querySelector('video[src], video source[src], a[href]'))) return null
    const skus = await readSkus(skuTable)
    if (!skus) return null
    const pairs = (rows: [string, string | null][]) => rows.flatMap(([name, val]) => val ? [{ name, value: val }] : [])
    return {
      itemId, title, skus,
      merchantCode: value(document, '.shop-itemnum input') ?? '',
      attributes: [...pairs([['品牌', value(document, '.shop-brand input')], ['型号', value(document, '.shop-model input')]]), ...attributes()],
      description: label(preview) ?? '',
      carousel: unique([...square, ...tall]),
      detailImages: imageUrls(preview),
      freightTemplate: value(field('设置运费模版') ?? field('设置运费模板')),
      services: pairs([['发货时效', dispatchTime ?? (dispatch === 'sku' ? '按 SKU 设置' : null)], ['商品毛重(公斤)', value(field('商品毛重(公斤)'))], ['无理由退货', value(field('无理由退货'))], ['指定快递配送', courier]]),
      videoUrls,
    }
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > 1000) return null
  let prior: string | undefined, stableSince = 0
  while (Date.now() < deadline) {
    check()
    const detail = await snapshot()
    check()
    if (detail) {
      const serial = JSON.stringify(detail)
      if (serial !== prior) stableSince = Date.now()
      else if (Date.now() - stableSince >= 650) return detail
      prior = serial
    } else prior = undefined
    await delay(250)
  }
  return null
}

export function jdDetailScript(itemId: string, count: number, deadline: number) {
  return `(${inspectDetail.toString()})((${jdEditLocation.toString()}),${JSON.stringify(itemId)},${count},${deadline})`
}
