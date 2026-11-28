import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * 京麦商家网关（sff.jd.com）只读查询：店铺信息与在售商品。
 *
 * 请求头分 portal / wares 两族（交付包 docs/06 实测）：混用会返回 code 321；
 * wares 族需要本机 yunduo-js-compute 生成 h5st。Cookie 只在内存中使用。
 */

const SFF_BASE = 'https://sff.jd.com/api?v=1.0'
const APP_ID_PRODUCT = '3MC69M4R3HFKCQ4S01DN'
const APP_ID_SHOP = '8XHP0KESXQ0E3CWBLRVN'
const API = {
  findAccountInfo: 'dsm.shop.pageframe.navigation.accountFacade.findAccountInfo',
  getShopInfo: 'dsm.seller.center.shop.view.ohs.api.shopinfo.ShopQueryFacade.getShopInfo',
  queryValidProductList: 'dsm.product.manage.ProductInfoReadViewService.queryValidProductList',
} as const
const STATIC_EID =
  'jdd03IVVQINOKLQCSHCHXOL765H454IDY2PZAMO2SWU4FGZV4QWNBZNU7WERPS357M5UTRA3QTYIBE4VKIIIW4VUIEOVJ2IAAAAM3HJW6UOIAAAAADZEPNXQY6SIJ7QX'
const JM_PC_UA =
  'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.5359.125 Safari/537.36 JM_PC/13.4.6.0 Language/zh_CN jmpc;jdlog;windows;13.4.6.0;(Windows 10 Version 2009); JMPCHLM'
const WARE_REFERER = 'https://wares-jdm.jd.com/ware/wareList?activeTab=OnsaleWare&businessModel=0'
const SHOP_INFO_BODY = {
  callerParam: {
    buid: 301,
    appName: 'shop-v10-vender',
    timezone: 'GMT+8',
    tenantId: 1024,
    nationId: 'CN',
    currency: '123',
    language: 'CN',
    operator: '',
    site: '',
    terminal: '',
  },
  venderInfoQueryParamFilter: { includeData: ['VENDER_PIN', 'COMPANY_INFO'] },
}

export interface JingmaiShopAccount {
  venderId: string
  shopName: string
  shopKind: 'pop' | 'vc' | 'jingxi' | 'xiaodian' | 'unknown'
}

export interface JingmaiProductRow {
  productId: string
  name: string
  raw: Record<string, unknown>
}

export interface JingmaiProductPage {
  ok: boolean
  rows: JingmaiProductRow[]
  total: number
  code: unknown
  error: string
}

type CookieMap = Record<string, string>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function cookieHeader(map: CookieMap): string {
  return Object.entries(map)
    .filter(([name, value]) => name && value !== undefined && value !== null && value !== '')
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
}

function stripBelongCookie(map: CookieMap): CookieMap {
  const out: CookieMap = {}
  for (const [name, value] of Object.entries(map))
    if (name.toLowerCase() !== 'b_belong') out[name] = value
  return out
}

function pickEid(map: CookieMap): string {
  for (const name of ['3AB9D23F7A4B3CSS', '3AB9D23F7A4B3C9B', '3AB9D23F7A4B3C55'])
    if (map[name]) return map[name]
  return STATIC_EID
}

function traceId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function buildUrl(api: string, appId: string): string {
  return `${SFF_BASE}&appId=${encodeURIComponent(appId)}&api=${encodeURIComponent(api)}`
}

function portalHeaders(map: CookieMap, extra: Record<string, string> = {}): Record<string, string> {
  return {
    accept: 'application/json, text/plain, */*',
    'content-type': 'application/json;charset=UTF-8',
    'dsm-lang': 'zh-CN',
    'dsm-platform': 'pc',
    'jm-platform': 'web',
    'user-agent': JM_PC_UA,
    'x-requested-with': 'XMLHttpRequest',
    cookie: cookieHeader(stripBelongCookie(map)),
    ...extra,
  }
}

function waresHeaders(map: CookieMap, h5st: string): Record<string, string> {
  return {
    accept: 'application/json, text/plain, */*',
    'accept-language': 'zh_CN,zh;q=0.9',
    'content-type': 'application/json;charset=UTF-8',
    'dsm-eid': pickEid(map),
    'dsm-file-path': 'lineation-price',
    'dsm-lang': 'zh_CN',
    'dsm-language': 'zh_CN',
    'dsm-platform': 'pc',
    'dsm-site': '',
    'dsm-trace-id': traceId(),
    h5st,
    origin: 'https://wares-jdm.jd.com',
    referer: WARE_REFERER,
    'sec-ch-ua': '"Chromium";v="108"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-site',
    'user-agent': JM_PC_UA,
    'x-referer-page': 'https://wares-jdm.jd.com/ware/wareList',
    'x-requested-with': 'XMLHttpRequest',
    'x-rp-client': 'h5_1.0.0',
    cookie: cookieHeader(stripBelongCookie(map)),
  }
}

const computeCache = new Map<string, { callMethod(method: string, input: string): unknown }>()

function computeDir(projectDir: string): string {
  return (
    process.env.LINGTU_JINGMAI_COMPUTE_DIR ||
    process.env.YUNDUO_COMPUTE_DIR ||
    path.join(projectDir, '..', 'YunDuoAi', 'resources', 'yunduo-js-compute', 'compute')
  )
}

/** 本机云朵签名组件是可选依赖：缺失时商品接口明确不可用，不伪造 h5st。 */
export function signH5st(body: string, projectDir = process.cwd()): string {
  const entry = path.join(computeDir(projectDir), 'index.js')
  if (!existsSync(entry))
    throw new Error('本机未安装京麦签名组件（yunduo-js-compute），商品查询暂不可用')
  let loaded = computeCache.get(entry)
  if (!loaded) {
    const loader = createRequire(path.join(projectDir, 'package.json'))
    const compute: unknown = loader(entry)
    if (!isRecord(compute) || typeof compute.callMethod !== 'function')
      throw new Error('京麦签名组件不完整，请恢复 yunduo-js-compute')
    loaded = compute as { callMethod(method: string, input: string): unknown }
    computeCache.set(entry, loaded)
  }
  const stdout = process.stdout as unknown as
    | { write?: (...args: unknown[]) => boolean }
    | undefined
  const original = stdout?.write
  if (stdout && original) stdout.write = () => true
  try {
    const token = String(loaded.callMethod('jd.h5st', body))
      .replace(/^load rac js fail!/i, '')
      .trim()
    if (!token) throw new Error('京麦签名组件返回空 h5st')
    return token
  } finally {
    if (stdout && original) stdout.write = original
  }
}

async function callSff(
  api: string,
  body: Record<string, unknown>,
  options: {
    appId: string
    cookie: CookieMap
    h5st?: boolean
    timeoutMs?: number
    projectDir?: string
  },
): Promise<{ http: number; json: unknown; error: string }> {
  const bodyText = JSON.stringify(body ?? {})
  const headers = options.h5st
    ? waresHeaders(options.cookie, signH5st(bodyText, options.projectDir))
    : portalHeaders(options.cookie)
  try {
    const response = await fetch(buildUrl(api, options.appId), {
      method: 'POST',
      headers,
      body: bodyText,
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    })
    const text = await response.text()
    let json: unknown = null
    try {
      json = JSON.parse(text)
    } catch {
      /* 网关可能返回非 JSON 页面 */
    }
    if (!json)
      return {
        http: response.status,
        json: null,
        error: `网关返回非 JSON（HTTP ${response.status}）`,
      }
    return { http: response.status, json, error: '' }
  } catch (error) {
    return {
      http: 0,
      json: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function parseAccountInfo(raw: unknown): JingmaiShopAccount | null {
  if (!isRecord(raw)) return null
  const data = isRecord(raw.data) ? raw.data : {}
  const venderId = String(data.venderId ?? '').trim()
  const shopName = String(data.shopName ?? data.venderName ?? '').trim()
  if (!venderId) return null
  return { venderId, shopName: shopName || venderId, shopKind: 'unknown' }
}

function parseShopInfo(raw: unknown): JingmaiShopAccount | null {
  if (!isRecord(raw)) return null
  const data = isRecord(raw.data) ? raw.data : {}
  const basic = isRecord(data.shopBasicInfoDTO) ? data.shopBasicInfoDTO : {}
  const account = isRecord(data.venderAccountInfoDTO) ? data.venderAccountInfoDTO : {}
  const base = isRecord(data.venderBaseInfoDTO) ? data.venderBaseInfoDTO : {}
  const business = isRecord(data.venderBusinessInfoDTO) ? data.venderBusinessInfoDTO : {}
  const venderId = String(account.venderId ?? base.venderId ?? business.venderId ?? '').trim()
  const shopName = String(basic.shopName ?? business.venderName ?? '').trim()
  const shopId = String(basic.shopId ?? '').trim()
  if (!venderId && !shopId) return null
  const belongType = String(account.currentBelongType ?? account.belongType ?? '')
  const model = String(business.businessModel ?? '')
  const shopKind: JingmaiShopAccount['shopKind'] =
    belongType === '300' || model === '1' ? 'vc' : 'pop'
  return { venderId: venderId || shopId, shopName: shopName || venderId || shopId, shopKind }
}

/** 店铺身份：先 findAccountInfo，再用 getShopInfo 兜底；两者都是 portal 头。 */
export async function findJingmaiShop(
  cookie: CookieMap,
  options: { timeoutMs?: number; projectDir?: string } = {},
): Promise<{ ok: boolean; account: JingmaiShopAccount | null; code: unknown; error: string }> {
  const first = await callSff(
    API.findAccountInfo,
    {},
    {
      appId: APP_ID_PRODUCT,
      cookie,
      timeoutMs: options.timeoutMs,
      projectDir: options.projectDir,
    },
  )
  const account = parseAccountInfo(first.json)
  if (account) {
    let enriched = account
    // findAccountInfo 常只返回店号；店名再从 getShopInfo 补一次，避免店铺列表只剩数字。
    if (!account.shopName || account.shopName === account.venderId) {
      const detail = await callSff(API.getShopInfo, SHOP_INFO_BODY, {
        appId: APP_ID_SHOP,
        cookie,
        timeoutMs: options.timeoutMs,
        projectDir: options.projectDir,
      })
      const info = parseShopInfo(detail.json)
      if (info)
        enriched = {
          ...account,
          shopName: info.shopName || account.shopName,
          shopKind: info.shopKind,
        }
    }
    return {
      ok: true,
      account: enriched,
      code: (first.json as { code?: unknown }).code,
      error: '',
    }
  }
  const second = await callSff(API.getShopInfo, SHOP_INFO_BODY, {
    appId: APP_ID_SHOP,
    cookie,
    timeoutMs: options.timeoutMs,
    projectDir: options.projectDir,
  })
  const fallback = parseShopInfo(second.json)
  const raw = (second.json ?? first.json) as Record<string, unknown> | null
  const code = raw?.code ?? (second.http || first.http)
  const error = fallback
    ? ''
    : String(raw?.msg ?? raw?.message ?? first.error ?? second.error ?? '店铺信息读取失败')
  return { ok: Boolean(fallback), account: fallback, code, error }
}

function productBody(input: {
  keyword?: string
  page?: number
  size?: number
}): Record<string, unknown> {
  const page = Math.max(1, Number(input.page) || 1)
  const size = Math.max(1, Math.min(50, Number(input.size) || 10))
  return {
    productListQueryReq: {
      productName: String(input.keyword ?? '').trim() || null,
      skuIdList: null,
      categoryIdList: null,
      productIdList: null,
      salesVolume: null,
      jdPrice: null,
      shopCategory: null,
      stockNum: null,
      brandIdList: [],
      itemNum: null,
      onlineTime: null,
      productType: null,
      startOnlineTime: null,
      endOnlineTime: null,
      startOfflineTime: null,
      endOfflineTime: null,
      startCreated: null,
      endCreated: null,
      startModified: null,
      endModified: null,
      categoryIds: [],
      minSalesVolume: null,
      maxSalesVolume: null,
      minJdPrice: null,
      maxJdPrice: null,
      minStockNum: null,
      maxStockNum: null,
      sortMap: { onlineTime: 'desc' },
      pageNum: page,
      pageSize: size,
      productState: '4',
    },
    accessContext: { source: 'web', businessModel: '0', proxyBelongBizId: '' },
  }
}

/** 本机签名组件会向 stdout 打印调试片段；静音窗口覆盖签名、请求与延迟日志。 */
async function muteComputeStdout<T>(operation: () => Promise<T>): Promise<T> {
  const stdout = process.stdout as unknown as
    | { write?: (...args: unknown[]) => boolean }
    | undefined
  const original = stdout?.write
  if (stdout && original) stdout.write = () => true
  try {
    const value = await operation()
    // 组件的调试输出可能排在微任务/几十毫秒后的定时器里。
    await new Promise((resolve) => setTimeout(resolve, 50))
    return value
  } finally {
    if (stdout && original) stdout.write = original
  }
}

/** 在售商品（wares 族，需要 h5st）；返回原始行供知识库按需取字段。 */
export async function queryJingmaiProducts(
  cookie: CookieMap,
  input: {
    keyword?: string
    page?: number
    size?: number
    timeoutMs?: number
    projectDir?: string
  } = {},
): Promise<JingmaiProductPage> {
  return muteComputeStdout(async () => {
    const result = await callSff(API.queryValidProductList, productBody(input), {
      appId: APP_ID_PRODUCT,
      cookie,
      h5st: true,
      timeoutMs: input.timeoutMs ?? 30_000,
      projectDir: input.projectDir,
    })
    if (!isRecord(result.json))
      return {
        ok: false,
        rows: [],
        total: 0,
        code: result.http,
        error: result.error || '商品接口无响应',
      }
    const data = isRecord(result.json.data) ? result.json.data : {}
    const list = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.list)
        ? data.list
        : Array.isArray(data.records)
          ? data.records
          : []
    const code = result.json.code
    const ok = code === 200 || code === '200' || result.json.success === true
    const rows = list.flatMap((item): JingmaiProductRow[] => {
      if (!isRecord(item)) return []
      const productId = String(item.productId ?? item.wareId ?? item.id ?? '').trim()
      const name = String(item.productName ?? item.wareName ?? item.name ?? item.title ?? '').trim()
      if (!productId) return []
      return [{ productId, name: name || productId, raw: item }]
    })
    return {
      ok,
      rows,
      total: Number(data.total ?? data.totalCount ?? rows.length) || 0,
      code,
      error: ok ? '' : String(result.json.msg ?? result.json.message ?? '商品查询失败'),
    }
  })
}
