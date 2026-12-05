import type { BrowserWindow, Session, WebContents } from 'electron'
import type {
  PlatformLearningIdentity,
  PlatformLearningPage,
  PlatformLearningProduct,
} from '../../src/shared/contracts/platform-learning'
import { platformLearningProductSchema } from '../../src/shared/contracts/platform-learning'
import type { PddProductCollectInput } from '../pdd-learning-provider'
import { decodeProductImage } from '../product-image-response'
import { createJdPageReader, JdItemReadError } from './page'
import { jdOnSaleListUrl } from './page-script'

interface JdProviderOptions {
  getPage(storeId: string): WebContents | undefined
  createReadWindow(session: Session): BrowserWindow
  diagnose?(storeId: string, text: string): void
  /** 登录核验成功后，把京麦顶栏店名交给主进程命名店铺卡片。 */
  onStoreName?(storeId: string, name: string): void
}

// 只保存京东公开商品图，不转发页面凭据、签名参数，也不请求任意商品描述里的地址。
function publicImage(raw: string): string | undefined {
  try {
    const url = new URL(raw)
    if (
      url.protocol === 'https:' &&
      /^img\d+\.360buyimg\.com$/.test(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname !== '/'
    )
      return url.href
  } catch {
    /* 非 URL 不是可用的商品图片。 */
  }
  return undefined
}

const productId = /^\d{1,100}$/
const windowSource = 'jd-window'
export function createJdCollectionProvider(
  options: JdProviderOptions,
  reader = createJdPageReader(options.getPage, options.createReadWindow),
) {
  type ImageScope = { storeId: string; sessionKey: string; urls: Set<string> }
  const images = new WeakMap<AbortSignal, ImageScope>()
  // 预览下载使用独立的取消信号；目录授权只随原店铺窗口存活。
  const catalogImages = new WeakMap<WebContents, ImageScope>()

  // 共用采集契约中的 accountId 用来绑定本次目录的窗口会话，不是京麦账号。
  async function identity(storeId: string, diagnostics = false): Promise<PlatformLearningIdentity> {
    const lines = diagnostics ? ['京麦登录核验（商品目录能力检查）'] : undefined
    const report =
      lines &&
      ((text: string) => {
        lines.push(text)
      })
    try {
      const sessionKey = await reader.identity(storeId, report)
      // 顶栏店名只用于本地卡片显示；读取或写入失败都不改变登录核验结果。
      if (diagnostics) {
        const name = reader.shopName ? await reader.shopName(storeId).catch(() => '') : ''
        if (name) {
          report?.(`京麦顶栏店铺名：${name}`)
          try {
            options.onStoreName?.(storeId, name)
          } catch {
            /* 保存店名失败不影响登录核验。 */
          }
        }
      }
      return { storeId, platform: 'jd', accountId: sessionKey, platformStoreId: windowSource }
    } catch (cause) {
      report?.('结果：失败，未进入商品导入')
      throw cause
    } finally {
      if (lines) options.diagnose?.(storeId, lines.join('\n'))
    }
  }
  async function check(expected: PlatformLearningIdentity, signal: AbortSignal) {
    signal.throwIfAborted()
    if (
      expected.platform !== 'jd' ||
      expected.platformStoreId !== windowSource ||
      (await reader.identity(expected.storeId, undefined, signal)) !== expected.accountId
    )
      throw Error('京麦后台窗口或页面已变化，请重新读取商品目录')
    signal.throwIfAborted()
  }
  async function collectProducts(
    input: PddProductCollectInput,
  ): Promise<PlatformLearningPage<PlatformLearningProduct>> {
    const { identity: expected, signal } = input
    const { storeId, accountId: sessionKey } = expected
    await check(expected, signal)
    if (input.cursor || input.range.productStatus !== 'on-sale')
      throw Error('京麦仅读取本店在售商品目录')
    const base = { identity: expected, nextCursor: null, exhausted: true, capturedAt: Date.now() }
    if (input.catalogOnly) {
      const page = options.getPage(storeId)
      if (!page || page.isDestroyed()) throw Error('当前京麦店铺窗口已关闭')
      const { products, declared } = await reader.list(storeId, sessionKey, signal)
      await check(expected, signal)
      if (options.getPage(storeId) !== page || page.isDestroyed())
        throw Error('京麦后台窗口已更换')
      const rows = new Map<string, PlatformLearningProduct>()
      const limit = Math.min(input.range.maxRecords, 10000)
      for (const row of products) {
        if (rows.size >= limit) break
        if (!productId.test(row.itemId) || !row.title.trim() || row.title.length > 500) continue
        const thumbnailUrl = row.images.map(publicImage).find((url) => url !== undefined)
        rows.set(row.itemId, {
          id: row.itemId,
          title: row.title.trim(),
          description: '',
          specifications: '',
          merchantCode: row.merchantCode,
          ...(thumbnailUrl ? { thumbnailUrl } : {}),
        })
      }
      const urls = new Set(
        [...rows.values()].flatMap(({ thumbnailUrl }) => (thumbnailUrl ? [thumbnailUrl] : [])),
      )
      catalogImages.set(page, { storeId, sessionKey, urls })
      return {
        ...base,
        scope: '京麦本店在售商品',
        items: [...rows.values()],
        total: declared ?? undefined,
        rangeComplete: declared !== null && declared === rows.size && products.length === rows.size,
      }
    }

    const ids = input.productIds
    if (ids?.length !== 1 || !productId.test(ids[0]!)) throw Error('请选择一件已核对的京麦商品')
    const id = ids[0]!
    images.delete(signal)
    const skipped = (scope: string) => ({ ...base, scope, items: [], rangeComplete: false })
    // 确认导入后始终读取所选商品的完整详情，不需要额外开启选项。
    input.onDiagnostic?.({
      at: Date.now(),
      step: '读取京麦修改页',
      status: 'started',
      path: '',
      message: `商品 ${id}：正在打开「修改商品」并等待详情和 SKU 核对`,
    })
    let detail: Awaited<ReturnType<typeof reader.detail>>
    try {
      detail = await reader.detail(storeId, sessionKey, id, signal)
    } catch (cause) {
      if (!(cause instanceof JdItemReadError)) throw cause
      await check(expected, signal)
      return skipped(`${cause.message || '未取得京麦商品详情'}；已跳过该件并保留原资料`)
    }
    await check(expected, signal)
    if (detail.itemId !== id) throw Error('京麦详情的商品编号与所选目录不一致')
    const imageGroup = (entries: string[], skuId?: string) => entries.flatMap((raw, index) => {
      const url = publicImage(raw)
      return url ? [{ url, position: index + 1, ...(skuId ? { skuId } : {}) }] : []
    })
    const carousel = imageGroup(detail.carousel)
    const bodyImages = imageGroup(detail.detailImages)
    const skuImages = detail.skus.flatMap((sku) => imageGroup(sku.images, sku.id))
    const urls = [...new Set([...carousel, ...bodyImages, ...skuImages].map((entry) => entry.url))]
    if (carousel.length !== detail.carousel.length || bodyImages.length !== detail.detailImages.length ||
        skuImages.length !== detail.skus.reduce((n, sku) => n + sku.images.length, 0))
      return skipped('京麦部分图片不符合公开商品图来源要求，已跳过该件并保留原资料')
    const capturedAt = Date.now()
    const result = platformLearningProductSchema.safeParse({
      id,
      title: detail.title,
      description: detail.description,
      specifications: detail.attributes.map(({ name, value }) => `${name}: ${value}`).join('\n'),
      merchantCode: detail.merchantCode,
      ...(carousel[0] ? { thumbnailUrl: carousel[0].url } : {}),
      sourceUrl: jdOnSaleListUrl,
      platformDetail: {
        productId: id,
        title: detail.title,
        description: detail.description,
        attributes: detail.attributes,
        serviceCommitments: detail.services,
        shipping: { templateName: detail.freightTemplate, freeRegions: null, paidRules: null, excludedRegions: null },
        merchantCode: detail.merchantCode,
        images: urls.slice(0, 200),
        imageGroups: { carousel, detail: bodyImages, sku: skuImages },
        skus: detail.skus.map(({ id, price, specs }) => ({ skuId: id, price, specs, stock: null, barcode: '', merchantCode: '' })),
        skuInventoryKnown: false,
        capturedAt,
        sourceUrl: jdOnSaleListUrl,
        detailStatus: 'complete',
        detailNote: '京麦修改页只读采集；SKU 数量与列表核对，库存、条码未核验。',
      },
    })
    if (!result.success) return skipped('京麦商品字段不符合导入范围，已跳过该件并保留原资料')
    images.set(signal, { storeId, sessionKey, urls: new Set(urls) })
    input.onDiagnostic?.({
      at: Date.now(),
      step: '核对京麦详情',
      status: 'succeeded',
      path: '',
      message: `商品 ${id}：已核对 ${detail.skus.length} 个 SKU，取得 ${result.data.platformDetail?.images.length ?? 0} 个图片地址`,
    })
    return {
      ...base,
      capturedAt,
      items: [result.data],
      scope: '京麦本店商品详情',
      rangeComplete: true,
      total: 1,
    }
  }
  async function readProductImage(input: {
    identity: PlatformLearningIdentity
    url: string
    signal: AbortSignal
  }) {
    const { identity: expected, url, signal } = input
    signal.throwIfAborted()
    const page = options.getPage(expected.storeId)
    if (!page || page.isDestroyed()) throw Error('当前京麦店铺窗口已关闭')
    const scope = images.get(signal) ?? catalogImages.get(page)
    if (
      !scope ||
      scope.storeId !== expected.storeId ||
      expected.platform !== 'jd' ||
      expected.platformStoreId !== windowSource ||
      scope.sessionKey !== expected.accountId ||
      !scope.urls.has(url)
    )
      throw Error('图片不属于本次所选京麦商品')
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(abort, 20000)
    // 图片只来自已核验的公开 CDN；目录会话由采集器在保存前再次核对。
    try {
      const response = await page.session.fetch(url, {
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      })
      try {
        const image = await decodeProductImage(response, (reader) => reader.read())
        controller.signal.throwIfAborted()
        if (options.getPage(expected.storeId) !== page || page.isDestroyed())
          throw Error('京麦后台窗口已更换')
        return image
      } finally {
        if (!response.bodyUsed) await response.body?.cancel().catch(() => undefined)
      }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }
  return { identity, collectProducts, readProductImage }
}
