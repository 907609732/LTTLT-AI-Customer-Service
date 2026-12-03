import { z } from 'zod'
import { platformProductUrlSchema } from '../src/shared/contracts/platform-product'
import type { NativeHistoryDebugger } from './platform-learning-chat'
import { sanitizePddDiagnostic } from './pdd-collection-diagnostics'
import type { PddMetadataEvidence } from './pdd-product-metadata'

const origin = 'https://mms.pinduoduo.com'
const detailPath = '/glide/v2/mms/query/commit/on_shop/detail'
const maxBodyBytes = 2 * 1024 * 1024
const idSchema = z
  .union([z.string().trim().min(1).max(200), z.number().int().nonnegative().safe()])
  .transform(String)
const text = (max: number) => z.string().trim().max(max)
const optionalText = (max: number) =>
  text(max)
    .nullish()
    .transform((value) => value ?? '')
const decimalInput = z.union([z.string(), z.number().finite()])
const galleryImage = z
  .object({
    url: z.string().url().max(4000),
    // 平台以 null 表示未标记删除，只有显式 true/1/"1" 才跳过该位置。
    is_deleted: z.union([z.boolean(), z.number(), z.string()]).nullish(),
  })
  .passthrough()
const schema = z.object({
  success: z.literal(true),
  result: z.object({
    goods_id: idSchema,
    mall_id: idSchema,
    cats: z.array(z.string().nullish()).nullish(),
    cost_template_id: idSchema.nullish(),
    out_goods_sn: optionalText(200),
    goods_name: text(500).min(1),
    goods_desc: optionalText(20000),
    skus: z
      .array(
        z.object({
          sku_id: idSchema.nullish(),
          spec: z.array(z.object({ parent_name: text(200), spec_name: text(500) })).max(100),
          out_sku_sn: optionalText(200),
          sku69_code: optionalText(200),
          multi_price_in_yuan: decimalInput.nullish(),
          multi_price: decimalInput.nullish(),
          price_in_yuan: decimalInput.nullish(),
          price: decimalInput.nullish(),
          quantity: decimalInput.nullish(),
          is_onsale: decimalInput.nullish(),
          thumb_url: platformProductUrlSchema.nullable().catch(null).optional(),
        }),
      )
      .max(10000),
    carousel_gallery: z.array(galleryImage).max(500).optional(),
    detail_gallery: z.array(galleryImage).max(1000).optional(),
    goods_property_list: z
      .array(z.object({ name: text(200), value: text(1000) }).passthrough())
      .max(500)
      .nullish(),
  }),
})

class PlatformProductResponseSchemaError extends Error {}
/** 仅记录已知schema字段路径和数据类型，绝不把字段值或原始响应拼入诊断。 */
function responseSchemaError(cause: z.ZodError, input: unknown) {
  const details = cause.issues.slice(0, 6).map((issue) => {
    let value: unknown = input
    for (const part of issue.path)
      value = value && typeof value === 'object' ? Reflect.get(value, part) : undefined
    const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
    return `${issue.path.join('.') || 'response'}（实际类型 ${kind}，${issue.code}）`
  })
  return new PlatformProductResponseSchemaError(
    `商品详情字段校验失败：${details.join('；')}${cause.issues.length > 6 ? `；另有${cause.issues.length - 6}处` : ''}`,
  )
}

export interface NativePlatformProduct {
  productId: string
  mallId: string
  merchantCode: string
  title: string
  description: string
  attributes: Array<{ name: string; value: string }>
  imageGroups: {
    carousel: Array<{ url: string; position: number }>
    detail: Array<{ url: string; position: number }>
    sku: Array<{ url: string; position: number; skuId: string }>
  }
  skus: Array<{
    skuId: string
    specs: Array<{ name: string; value: string }>
    merchantCode: string
    barcode: string
    price: string
    stock: number | null
    isOnSale: number | null
  }>
}
export interface PlatformProductObserver {
  ready(): Promise<void>
  begin(expected: { productId: string; mallId: string }): void
  wait(signal: AbortSignal, timeoutMs?: number): Promise<NativePlatformProduct>
  metadata(): PddMetadataEvidence
  dispose(): void
}
interface Page {
  debugger?: NativeHistoryDebugger
  getURL(): string
  isDestroyed(): boolean
}
function integer(value: string | number): bigint {
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    throw Error('商品原生数字超出安全精度')
  const raw = String(value)
  if (!/^\d+$/.test(raw)) throw Error('商品原生整数格式未核实')
  const parsed = BigInt(raw)
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('商品原生数字超出安全精度')
  return parsed
}
function cents(value: string | number): bigint {
  const raw = String(value)
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) throw Error('商品原生价格格式未核实')
  const [whole, fraction = ''] = raw.split('.')
  const amount = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('商品原生价格超出安全精度')
  return amount
}
function price(yuan: string | number | null | undefined, fen: string | number | null | undefined) {
  const yuanValue = yuan === null || yuan === undefined ? null : cents(yuan)
  const fenValue = fen === null || fen === undefined ? null : integer(fen)
  if (yuanValue !== null && fenValue !== null && yuanValue !== fenValue)
    throw Error('商品原生价格元与分不一致')
  const value = yuanValue ?? fenValue
  return value === null ? '' : `${value / 100n}.${String(value % 100n).padStart(2, '0')}`
}
function matchesSource(value: unknown) {
  try {
    const url = new URL(String(value))
    return url.origin === origin && url.pathname === detailPath
  } catch {
    return false
  }
}

/** Bounded passive projection of the owned platform page's native detail response; never replays HTTP. */
export function createPlatformProductObserver(page: Page): PlatformProductObserver {
  const api = page.debugger
  if (!api) throw Error('商品原生响应观察接口未就绪')
  if (api.isAttached()) throw Error('商品窗口原生响应观察已被占用，请关闭调试面板后重试')
  api.attach('1.3')
  let epoch = 0,
    closed = false,
    error = ''
  let expected: { productId: string; mallId: string } | undefined
  let result: NativePlatformProduct | undefined
  let evidence: PddMetadataEvidence = {},
    expectedTemplate = '',
    template:
      | ({ id: string; name: string; paidGroups: number } & Pick<
          PddMetadataEvidence,
          'paidAmounts' | 'freeRegionCount' | 'excludedRegionCount'
        >)
      | undefined,
    regionsReady = false
  const supplements = new Map<
    string,
    { epoch: number; kind: 'properties' | 'shipping' | 'regions'; ok: boolean }
  >()
  const supplementPaths = {
    properties: '/draco-ms/mms/query-goods-property',
    shipping: '/express_inf/cost_template/get_one',
    regions: '/express_inf/cost_template/queryAllRegion',
  } as const
  const refreshShipping = () => {
    evidence.shippingReady = Boolean(
      regionsReady && expectedTemplate && template?.id === expectedTemplate,
    )
    if (evidence.shippingReady && template) {
      evidence.templateName = template.name
      evidence.paidGroups = template.paidGroups
      evidence.paidAmounts = template.paidAmounts
      evidence.freeRegionCount = template.freeRegionCount
      evidence.excludedRegionCount = template.excludedRegionCount
    }
  }
  async function readSupplement(
    requestId: string,
    request: { epoch: number; kind: 'properties' | 'shipping' | 'regions' },
  ) {
    try {
      const raw = z
        .object({ body: z.string(), base64Encoded: z.boolean() })
        .parse(await api!.sendCommand('Network.getResponseBody', { requestId }))
      if (
        closed ||
        epoch !== request.epoch ||
        !expected ||
        raw.base64Encoded ||
        Buffer.byteLength(raw.body) > maxBodyBytes
      )
        return
      checkPage()
      const response = z
        .object({ success: z.literal(true), result: z.unknown() })
        .parse(JSON.parse(raw.body))
      if (request.kind === 'properties') {
        const properties = z
          .object({
            goods_properties: z
              .array(
                z.object({
                  name: text(200).min(1),
                  values: z
                    .array(z.object({ value: text(1000).min(1), unit: optionalText(100) }))
                    .max(100),
                }),
              )
              .max(200),
          })
          .parse(response.result)
        evidence.attributes = properties.goods_properties
          .filter((p) => p.values.length > 0)
          .map((p) => ({
            name: p.name,
            value: p.values.map((v) => `${v.value}${v.unit}`).join('、'),
          }))
        evidence.propertiesReady = true
      } else if (request.kind === 'shipping') {
        const value = z
          .object({
            costTemplateId: idSchema,
            costTemplateName: text(500).min(1),
            dispatchCost: z.array(z.unknown()).max(200),
            dispatchFree: z.object({ areaList: z.array(z.unknown()) }).nullish(),
            nondeliveryAreas: z.array(z.unknown()).nullish(),
          })
          .parse(response.result)
        template = {
          id: value.costTemplateId,
          name: value.costTemplateName,
          paidGroups: value.dispatchCost.length,
        }
        const amounts = z
          .array(
            z.object({
              firstStandard: z.number().finite().nonnegative(),
              firstCost: z.number().int().nonnegative(),
              addStandard: z.number().finite().nonnegative(),
              addCost: z.number().int().nonnegative(),
            }),
          )
          .safeParse(value.dispatchCost)
        if (amounts.success) template.paidAmounts = amounts.data
        const provinces = z
          .array(z.object({ province: z.number().int().positive() }).strict())
          .safeParse(value.dispatchFree?.areaList)
        if (provinces.success) template.freeRegionCount = provinces.data.length
        if (value.nondeliveryAreas?.every((area) => typeof area === 'number'))
          template.excludedRegionCount = value.nondeliveryAreas.length
      } else {
        regionsReady = z
          .array(z.object({}).passthrough())
          .min(1)
          .max(10000)
          .safeParse(response.result).success
      }
      refreshShipping()
    } catch {
      if (!closed && epoch === request.epoch)
        evidence[request.kind === 'properties' ? 'propertiesError' : 'shippingError'] =
          request.kind === 'properties'
            ? '本商品属性补充响应未成功或字段未识别'
            : '本商品运费模板或地区补充响应未成功或字段未识别'
      /* 补充资料失败只使相应区域未完成，不影响已取得的主详情和图片。 */
    }
  }
  const requests = new Map<string, { epoch: number; ok: boolean }>()
  const ready = api.sendCommand('Network.enable').then(() => undefined)
  const checkPage = () => {
    if (page.isDestroyed()) throw Error('商品采集窗口已关闭')
    let valid = false
    try {
      valid = new URL(page.getURL()).origin === origin
    } catch {
      /* Invalid page is rejected. */
    }
    if (!valid) throw Error('商品采集页面来源已变化')
  }
  async function readBody(requestId: string, request: { epoch: number }) {
    try {
      const raw: unknown = await api!.sendCommand('Network.getResponseBody', { requestId })
      if (closed || epoch !== request.epoch || !expected) return
      checkPage()
      const response = z.object({ body: z.string(), base64Encoded: z.boolean() }).parse(raw)
      if (response.base64Encoded || Buffer.byteLength(response.body, 'utf8') > maxBodyBytes)
        throw Error('商品原生响应超出观察容量，未截断或采用部分结果')
      const payload: unknown = JSON.parse(response.body)
      const checked = schema.safeParse(payload)
      if (!checked.success) throw responseSchemaError(checked.error, payload)
      const parsed = checked.data.result
      if (parsed.goods_id !== expected.productId || parsed.mall_id !== expected.mallId)
        throw Error('商品原生响应身份与当前店铺或商品不一致')
      evidence.categoryPath = parsed.cats
        ?.filter((cat): cat is string => typeof cat === 'string' && !!cat.trim())
        .map((cat) => cat.trim())
      expectedTemplate = parsed.cost_template_id ?? ''
      if (parsed.goods_property_list && !evidence.propertiesReady) {
        evidence.attributes = parsed.goods_property_list.map((row) => ({
          name: row.name,
          value: row.value,
        }))
        evidence.propertiesReady = true
      }
      refreshShipping()
      const skus = parsed.skus.map((sku) => ({
        skuId: sku.sku_id ?? '',
        specs: sku.spec.map((spec) => ({ name: spec.parent_name, value: spec.spec_name })),
        merchantCode: sku.out_sku_sn,
        barcode: sku.sku69_code,
        price: price(sku.multi_price_in_yuan, sku.multi_price),
        stock:
          sku.quantity === null || sku.quantity === undefined
            ? null
            : Number(integer(sku.quantity)),
        isOnSale:
          sku.is_onsale === null || sku.is_onsale === undefined
            ? null
            : Number(integer(sku.is_onsale)),
      }))
      const knownIds = skus.map((sku) => sku.skuId).filter(Boolean)
      if (new Set(knownIds).size !== knownIds.length) throw Error('商品原生SKU编号重复')
      result = {
        productId: parsed.goods_id,
        mallId: parsed.mall_id,
        merchantCode: parsed.out_goods_sn,
        title: parsed.goods_name,
        description: parsed.goods_desc,
        attributes: (parsed.goods_property_list ?? []).flatMap((row) =>
          row.name && row.value ? [{ name: row.name, value: row.value }] : [],
        ),
        imageGroups: {
          carousel: (parsed.carousel_gallery ?? []).flatMap((row, index) =>
            row.is_deleted === true || row.is_deleted === 1 || row.is_deleted === '1'
              ? []
              : [{ url: row.url, position: index + 1 }],
          ),
          detail: (parsed.detail_gallery ?? []).flatMap((row, index) =>
            row.is_deleted === true || row.is_deleted === 1 || row.is_deleted === '1'
              ? []
              : [{ url: row.url, position: index + 1 }],
          ),
          sku: parsed.skus.flatMap((sku, index) =>
            sku.sku_id && sku.thumb_url
              ? [{ url: sku.thumb_url, position: index + 1, skuId: sku.sku_id }]
              : [],
          ),
        },
        skus,
      }
    } catch (cause) {
      if (!closed && epoch === request.epoch)
        error =
          cause instanceof PlatformProductResponseSchemaError ||
          (cause instanceof Error && /身份|容量|精度|价格|编号/.test(cause.message))
            ? sanitizePddDiagnostic(cause.message)
            : '商品原生响应字段未识别，未采用不完整结果'
    }
  }
  const onMessage = (_event: unknown, method: string, input: unknown) => {
    if (closed || !expected || !input || typeof input !== 'object') return
    const data = input as Record<string, unknown>
    if (typeof data.requestId !== 'string') return
    const requestId = data.requestId
    // 补充请求必须来自同一窗口本次导航；属性请求还须携带当前商品ID。
    if (
      method === 'Network.requestWillBeSent' &&
      data.request &&
      typeof data.request === 'object'
    ) {
      const nativeRequest = data.request as Record<string, unknown>
      try {
        const url = new URL(String(nativeRequest.url))
        const kind = (Object.keys(supplementPaths) as Array<keyof typeof supplementPaths>).find(
          (key) => supplementPaths[key] === url.pathname,
        )
        if (url.origin === origin && kind && ['XHR', 'Fetch'].includes(String(data.type))) {
          if (kind === 'properties') {
            const payload: unknown = nativeRequest.postData
              ? JSON.parse(String(nativeRequest.postData))
              : Object.fromEntries(url.searchParams)
            const identity = z.object({ goods_id: idSchema }).safeParse(payload)
            if (!identity.success || identity.data.goods_id !== expected.productId) return
          }
          if (supplements.size < 100) supplements.set(requestId, { epoch, kind, ok: false })
          return
        }
      } catch {
        return
      }
    }
    const supplement = supplements.get(requestId)
    if (supplement && supplement.epoch === epoch) {
      if (method === 'Network.responseReceived') {
        const response = data.response as Record<string, unknown> | undefined
        try {
          const url = new URL(String(response?.url))
          supplement.ok =
            url.origin === origin &&
            url.pathname === supplementPaths[supplement.kind] &&
            response?.status === 200 &&
            /json/i.test(String(response.mimeType))
        } catch {
          supplement.ok = false
        }
        if (!supplement.ok)
          evidence[supplement.kind === 'properties' ? 'propertiesError' : 'shippingError'] =
            `补充查询未成功，HTTP ${String(response?.status ?? '未知')}`
      } else if (method === 'Network.loadingFinished') {
        supplements.delete(requestId)
        if (
          supplement.ok &&
          typeof data.encodedDataLength === 'number' &&
          data.encodedDataLength <= maxBodyBytes
        )
          void readSupplement(requestId, supplement)
      } else if (method === 'Network.loadingFailed') {
        supplements.delete(requestId)
        evidence[supplement.kind === 'properties' ? 'propertiesError' : 'shippingError'] =
          '平台补充查询连接失败，当前区域未取得'
      }
      return
    }
    if (method === 'Network.requestWillBeSent') {
      const request = data.request
      if (!request || typeof request !== 'object' || !['XHR', 'Fetch'].includes(String(data.type)))
        return
      if (!matchesSource(Reflect.get(request, 'url'))) return
      if (requests.size >= 1000) {
        error = '商品原生请求观察容量已满'
        return
      }
      requests.set(requestId, { epoch, ok: false })
      return
    }
    const request = requests.get(requestId)
    if (!request || request.epoch !== epoch) return
    if (method === 'Network.responseReceived') {
      const response = data.response
      request.ok =
        !!response &&
        typeof response === 'object' &&
        matchesSource(Reflect.get(response, 'url')) &&
        Reflect.get(response, 'status') === 200 &&
        /json/i.test(String(Reflect.get(response, 'mimeType')))
    } else if (method === 'Network.loadingFinished') {
      requests.delete(requestId)
      if (
        typeof data.encodedDataLength !== 'number' ||
        !Number.isFinite(data.encodedDataLength) ||
        data.encodedDataLength < 0 ||
        data.encodedDataLength > maxBodyBytes
      ) {
        error = '商品原生响应超出观察容量，未截断'
        return
      }
      if (!request.ok) {
        error = '平台商品查询请求失败，未采用结果'
        return
      }
      void readBody(requestId, request)
    } else if (method === 'Network.loadingFailed') {
      requests.delete(requestId)
      error = '平台商品查询请求失败，未采用结果'
    }
  }
  const onDetach = () => {
    if (!closed) error = '商品原生响应观察已中断，请重新采集'
  }
  api.on('message', onMessage)
  api.on('detach', onDetach)
  return {
    ready: () => ready,
    begin(value) {
      expected = z.object({ productId: idSchema, mallId: idSchema }).strict().parse(value)
      epoch++
      result = undefined
      error = ''
      requests.clear()
      supplements.clear()
      evidence = {}
      expectedTemplate = ''
      template = undefined
      regionsReady = false
    },
    metadata: () => structuredClone(evidence),
    async wait(signal, timeoutMs = 10000) {
      await ready
      const generation = epoch,
        until = Date.now() + timeoutMs
      do {
        signal.throwIfAborted()
        if (closed || error) throw Error(error || '商品原生响应观察已关闭')
        if (generation !== epoch) throw Error('商品原生响应观察范围已变化')
        checkPage()
        if (result) return structuredClone(result)
        await new Promise<void>((resolve) => setTimeout(resolve, 20))
      } while (Date.now() < until)
      throw Error('尚未确认平台商品详情原生响应，请检查平台后重试')
    },
    dispose() {
      if (closed) return
      closed = true
      epoch++
      expected = undefined
      result = undefined
      requests.clear()
      supplements.clear()
      api.removeListener('message', onMessage)
      api.removeListener('detach', onDetach)
      try {
        if (api.isAttached()) api.detach()
      } catch {
        /* Owned window teardown detached it. */
      }
    },
  }
}

export type PlatformProductEntryResult =
  | { status: 'blocked'; reason: string }
  | { status: 'permission-denied'; reason: string }
  | { status: 'opened' }
export interface PlatformProductEntryObserver {
  ready(): Promise<void>
  begin(productId: string): void
  wait(signal: AbortSignal, timeoutMs?: number): Promise<PlatformProductEntryResult>
  dispose(): void
}
const entryPath = '/glide/v2/mms/edit/commit/create_by_sn'
const entryId = z
  .union([z.string().min(1).max(200).regex(/^\d+$/), z.number().int().positive().safe()])
  .transform(String)
const entryResponseSchema = z.object({
  success: z.boolean(),
  error_code: z.number().int().optional(),
  error_msg: z.string().max(20000).optional(),
  result: z.unknown().optional(),
})
function matchesEntrySource(value: unknown) {
  try {
    const url = new URL(String(value))
    return url.origin === origin && url.pathname === entryPath
  } catch {
    return false
  }
}

/** Only native 900009 is a blocked item; explicit 40010 permission denial permits list-only material. */
export function createPlatformProductEntryObserver(page: Page): PlatformProductEntryObserver {
  const api = page.debugger
  if (!api) throw Error('商品编辑入口原生观察接口未就绪')
  if (api.isAttached()) throw Error('商品窗口原生响应观察已被占用，请关闭调试面板后重试')
  api.attach('1.3')
  const ready = Promise.all([
    api.sendCommand('Network.enable'),
    api.sendCommand('Runtime.enable'),
  ]).then(() => undefined)
  let epoch = 0,
    closed = false,
    error = '',
    expected = ''
  let result: PlatformProductEntryResult | undefined
  const requests = new Map<string, { epoch: number; ok: boolean }>()
  const checkPage = () => {
    if (page.isDestroyed()) throw Error('商品编辑入口窗口已关闭')
    try {
      if (new URL(page.getURL()).origin === origin) return
    } catch {
      /* Reject unverified origins. */
    }
    throw Error('商品编辑入口页面来源已变化')
  }
  async function permissionDenied(objectId: string, generation: number) {
    try {
      // PDD can reject its permission precheck before creating any edit request. Project only
      // the two error fields in the renderer; never retrieve arbitrary exception properties.
      const raw: unknown = await api!.sendCommand('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration:
          'function(){return {code:this.error_code??this.errorCode,message:this.error_msg??this.errorMsg}}',
        returnByValue: true,
      })
      if (closed || generation !== epoch) return
      checkPage()
      const parsed = z
        .object({
          result: z.object({
            value: z.object({ code: z.literal(40010), message: z.string().max(2000) }),
          }),
        })
        .safeParse(raw)
      if (
        parsed.success &&
        /缺少.{0,20}权限[：:].{0,20}编辑商品/.test(parsed.data.result.value.message)
      )
        result = {
          status: 'permission-denied',
          reason:
            '当前拼多多账号缺少“编辑商品”权限；仅采集列表资料，详情与SKU未取得，请向店铺主账号申请授权后重新采集',
        }
    } catch {
      // Unknown page exceptions must retain the original failure, never become a partial success.
    }
  }
  async function body(requestId: string, request: { epoch: number }) {
    try {
      const value: unknown = await api!.sendCommand('Network.getResponseBody', { requestId })
      if (closed || request.epoch !== epoch) return
      checkPage()
      const response = z.object({ body: z.string(), base64Encoded: z.boolean() }).parse(value)
      if (response.base64Encoded || Buffer.byteLength(response.body, 'utf8') > 65536)
        throw Error('商品编辑入口响应超出观察容量')
      const parsed = entryResponseSchema.parse(JSON.parse(response.body))
      if (parsed.result && typeof parsed.result === 'object') {
        const responseId = Reflect.get(parsed.result, 'goods_id')
        if (responseId !== undefined && entryId.parse(responseId) !== expected)
          throw Error('商品编辑入口响应商品身份不符')
      }
      if (parsed.success) {
        result = { status: 'opened' }
      } else if (parsed.error_code === 900009) {
        result = {
          status: 'blocked',
          reason: (parsed.error_msg || '商品禁售中，不可编辑')
            .replace(/\p{Cc}/gu, ' ')
            .trim()
            .slice(0, 1000),
        }
      } else {
        throw Error('平台商品编辑入口查询失败，未将验证码或权限错误当作禁售跳过')
      }
    } catch (cause) {
      if (!closed && request.epoch === epoch)
        error =
          cause instanceof Error && /身份|容量|查询失败/.test(cause.message)
            ? cause.message
            : '平台商品编辑入口查询失败，原生响应未识别'
    }
  }
  const onMessage = (_event: unknown, method: string, input: unknown) => {
    if (closed || !expected || !input || typeof input !== 'object') return
    const data = input as Record<string, unknown>
    if (method === 'Runtime.exceptionThrown') {
      const details = data.exceptionDetails
      const exception = details && typeof details === 'object' && Reflect.get(details, 'exception')
      const objectId =
        exception && typeof exception === 'object' && Reflect.get(exception, 'objectId')
      if (typeof objectId === 'string') void permissionDenied(objectId, epoch)
      return
    }
    if (typeof data.requestId !== 'string') return
    const requestId = data.requestId
    if (method === 'Network.requestWillBeSent') {
      const request = data.request
      if (
        !request ||
        typeof request !== 'object' ||
        !['XHR', 'Fetch'].includes(String(data.type)) ||
        !matchesEntrySource(Reflect.get(request, 'url'))
      )
        return
      // The observed native request is POST JSON {goods_id}; other guessed aliases are rejected.
      try {
        if (Reflect.get(request, 'method') !== 'POST') throw Error('method')
        const postData = Reflect.get(request, 'postData')
        if (typeof postData !== 'string' || Buffer.byteLength(postData, 'utf8') > 16384)
          throw Error('postData')
        const id = z.object({ goods_id: entryId }).parse(JSON.parse(postData)).goods_id
        if (id !== expected) throw Error('goods_id')
      } catch {
        error = '商品编辑入口请求商品身份尚未核实，未采用结果'
        return
      }
      if (requests.size >= 100) {
        error = '商品编辑入口观察容量已满'
        return
      }
      requests.set(requestId, { epoch, ok: false })
      return
    }
    const request = requests.get(requestId)
    if (!request || request.epoch !== epoch) return
    if (method === 'Network.responseReceived') {
      const response = data.response
      request.ok =
        !!response &&
        typeof response === 'object' &&
        matchesEntrySource(Reflect.get(response, 'url')) &&
        Reflect.get(response, 'status') === 200 &&
        /json/i.test(String(Reflect.get(response, 'mimeType')))
    } else if (method === 'Network.loadingFinished') {
      requests.delete(requestId)
      if (
        typeof data.encodedDataLength !== 'number' ||
        !Number.isFinite(data.encodedDataLength) ||
        data.encodedDataLength < 0 ||
        data.encodedDataLength > 65536
      ) {
        error = '商品编辑入口响应超出观察容量'
        return
      }
      if (!request.ok) {
        error = '平台商品编辑入口查询失败，未采用结果'
        return
      }
      void body(requestId, request)
    } else if (method === 'Network.loadingFailed') {
      requests.delete(requestId)
      error = '平台商品编辑入口查询失败，未采用结果'
    }
  }
  const onDetach = () => {
    if (!closed) error = '商品编辑入口原生观察已中断'
  }
  api.on('message', onMessage)
  api.on('detach', onDetach)
  return {
    ready: () => ready,
    begin(productId) {
      expected = entryId.parse(productId)
      epoch++
      result = undefined
      error = ''
      requests.clear()
    },
    async wait(signal, timeoutMs = 10000) {
      await ready
      const generation = epoch,
        until = Date.now() + timeoutMs
      do {
        signal.throwIfAborted()
        if (closed || error) throw Error(error || '商品编辑入口观察已关闭')
        if (generation !== epoch) throw Error('商品编辑入口观察范围已变化')
        checkPage()
        if (result) return structuredClone(result)
        await new Promise<void>((resolve) => setTimeout(resolve, 20))
      } while (Date.now() < until)
      throw Error('尚未确认平台商品编辑入口响应，请检查平台后重试')
    },
    dispose() {
      if (closed) return
      closed = true
      epoch++
      expected = ''
      result = undefined
      requests.clear()
      api.removeListener('message', onMessage)
      api.removeListener('detach', onDetach)
      try {
        if (api.isAttached()) api.detach()
      } catch {
        /* Owned page teardown detached it. */
      }
    },
  }
}
