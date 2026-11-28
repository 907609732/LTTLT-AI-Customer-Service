import { z } from 'zod'
import type { KnowledgeSource } from '../contracts/knowledge'
import {
  platformProductDetailSchema,
  productCollectionCoverageSchema,
  productShippingSchema,
  type PlatformProductDetail,
} from '../contracts/platform-product'

/**
 * 商品原始资料的只读视图投影：只解析已有来源的 text，不调用新服务。
 * 完整平台快照（platformProductDetailSchema）优先；列表级目录快照等旧格式按同名字段宽松读取，
 * 读不到的字段一律为 null（界面显示「未采集」），不把缺失冒充为“明确为空”。
 */
export type RawCoverage = 'captured' | 'empty' | 'unavailable' | null
export interface RawField {
  label: string
  /** null = 未采集；'' = 平台明确为空 */
  value: string | null
  multiline?: boolean
}
export interface RawGroup {
  key: 'basic' | 'attributes' | 'description' | 'services' | 'shipping'
  title: string
  coverage: RawCoverage
  reason: string
  fields: RawField[]
}
export interface ProductRawView {
  sourceId: string
  label: string
  revision: number
  removed: boolean
  updatedAt: number
  capturedAt: number | null
  structured: boolean
  detailStatus: string | null
  notes: string[]
  groups: RawGroup[]
  /** 已采集（非 null）的商品字段数，用于把有内容的资料排在前面。 */
  filled: number
  json: string
}

/** 编辑弹窗展示项：视图投影 + 来源店铺/原始文件标签（由调用方用既有标签函数生成）。 */
export interface ProductRawItem {
  view: ProductRawView
  origin: string
  fileLabel: string
}

const attributeList = z.array(z.object({ name: z.string(), value: z.string() }).passthrough())
const stringList = z.array(z.string())

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
function text(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : null
}
function list(items: string[] | null | undefined): string | null {
  return items == null ? null : items.join('、')
}
function pretty(raw: string) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}

function strictDetail(obj: Record<string, unknown>): PlatformProductDetail | null {
  const direct = platformProductDetailSchema.safeParse(obj)
  if (direct.success) return direct.data
  const nested = platformProductDetailSchema.safeParse(obj.platformDetail)
  return nested.success ? nested.data : null
}

export function productRawView(
  source: KnowledgeSource,
  options?: { includeJson?: boolean },
): ProductRawView | null {
  if (source.kind !== 'platform') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(source.text)
  } catch {
    return null
  }
  const obj = record(parsed)
  if (!obj) return null
  const detail = strictDetail(obj)
  // 宽松路径：沿用同名字段，未知结构保持 null。
  const loose = detail ?? obj
  const coverageParse = productCollectionCoverageSchema.safeParse(loose.collectionCoverage)
  const coverage = coverageParse.success ? coverageParse.data : undefined
  const attrs = attributeList.safeParse(loose.attributes)
  const services = attributeList.safeParse(loose.serviceCommitments)
  const shippingParse = productShippingSchema.safeParse(loose.shipping)
  const shipping = shippingParse.success ? shippingParse.data : null
  const category = stringList.safeParse(loose.categoryPath)
  const specText = text(obj.specifications)
  const description = text(loose.description)
  const capturedAt = typeof loose.capturedAt === 'number' ? loose.capturedAt : null

  const group = (key: RawGroup['key'], title: string, fields: RawField[]): RawGroup => ({
    key,
    title,
    coverage: coverage?.[key]?.status ?? null,
    reason: coverage?.[key]?.reason ?? '',
    fields,
  })
  const pairs = (items: { name: string; value: string }[]) =>
    items.map((item) => ({ label: item.name, value: item.value }))

  const attributeFields: RawField[] = attrs.success ? pairs(attrs.data) : []
  if (!detail && specText) attributeFields.push({ label: '规格', value: specText, multiline: true })

  const notes = [text(obj.detailNote), text(obj.scope)].filter((v): v is string => Boolean(v))
  const groups: RawGroup[] = [
    group('basic', '基本信息', [
      { label: '商品编号', value: text(loose.productId) ?? text(obj.id) },
      { label: '商品标题', value: text(loose.title) },
      { label: '商品分类', value: category.success ? category.data.join(' > ') || null : null },
    ]),
    group('attributes', '商品属性', attributeFields),
    group('description', '商品描述', [
      {
        label: '描述',
        value: description || (coverage?.description?.status === 'empty' ? '' : null),
        multiline: true,
      },
    ]),
    group('services', '服务与承诺', services.success ? pairs(services.data) : []),
    group('shipping', '配送规则', [
      { label: '运费模板', value: shipping ? shipping.templateName : null },
      { label: '包邮区域', value: list(shipping?.freeRegions) },
      {
        label: '买家付运费区域',
        value:
          shipping?.paidRules == null
            ? null
            : shipping.paidRules
                .map((rule) => `${rule.regions.join('、')}：${rule.ruleText}`)
                .join('\n'),
        multiline: true,
      },
      { label: '不配送区域', value: list(shipping?.excludedRegions) },
    ]),
  ]
  return {
    sourceId: source.id,
    label: source.label,
    revision: source.revision,
    removed: Boolean(source.removed),
    updatedAt: source.updatedAt,
    capturedAt,
    structured: Boolean(detail),
    detailStatus: text(loose.detailStatus),
    notes,
    groups,
    filled: groups.reduce((n, g) => n + g.fields.filter((f) => f.value !== null).length, 0),
    // 工具日志只需要上述五个文字区，避免复制原始地址、图片及 SKU 动态字段。
    json: options?.includeJson === false ? '' : pretty(source.text),
  }
}
