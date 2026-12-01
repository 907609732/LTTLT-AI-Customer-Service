import { estimateContextTokens } from '../context-compression'
import { readPlatformProductSnapshot } from '../knowledge-platform-products'
import { productDetailResultSchema, type ProductDetailResult } from '../product-reply-protocol'
import { createProductRetrieval, hasReviewedNumber, type ProductDetails } from './product-retrieval'
import type { KnowledgeRepository } from './repository'

// 默认包邮必须覆盖已知省级区域，部分地区列表无法推出其余地区的配送方式。
const shippingRegions =
  '北京 天津 河北 山西 内蒙古 辽宁 吉林 黑龙江 上海 江苏 浙江 安徽 福建 江西 山东 河南 湖北 湖南 广东 广西 海南 重庆 四川 贵州 云南 西藏 陕西 甘肃 青海 宁夏 新疆 香港 澳门 台湾'.split(
    ' ',
  )
const normalized = (value: string) => value.normalize('NFKC').replace(/\s+/gu, '')
const capturedTime = (at: number) => {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at)
  return parts.replace(',', '')
}
const pairs = (items: { name: string; value: string }[]) => {
  const values = new Map<string, string[]>()
  for (const { name, value } of items) values.set(name, [...(values.get(name) ?? []), value])
  return Object.fromEntries(
    [...values].map(([name, items]) => [name, [...new Set(items)].join('、')]),
  )
}

/** 按本店活动根商品投影实际模型结果，旧审核证据仍由统一 resolver 提供并参与发送前复核。 */
export function productDetailResult(
  repo: KnowledgeRepository,
  storeId: string,
  result: ProductDetails,
  tokenBudget: number,
) {
  const binding = repo.replyBinding(storeId, result.product_code, '')
  const raw = binding && readPlatformProductSnapshot(repo, storeId, binding.id, result.product_code)
  const detail = raw?.detail
  const shipping = detail?.shipping
  const coverage = detail?.collectionCoverage
  const knownRegions = shipping && [
    ...(shipping.freeRegions ?? []),
    ...(shipping.paidRules?.flatMap((rule) => rule.regions) ?? []),
    ...(shipping.excludedRegions ?? []),
  ]
  const regionsComplete =
    knownRegions &&
    shippingRegions.every((region) =>
      knownRegions.some(
        (name) =>
          name === region ||
          name.startsWith(region + '省') ||
          name.startsWith(region + '市') ||
          name.startsWith(region + '自治区'),
      ),
    )
  const out: ProductDetailResult = {
    reference_id: `prod_${result.product_code}`,
    productId: result.product_code,
    title: detail?.title ?? binding?.title ?? '',
    category: detail?.categoryPath?.length
      ? detail.categoryPath.filter((name, i, path) => name !== path[i - 1]).join(' > ')
      : null,
    attributes: pairs(
      coverage?.attributes.status === 'unavailable' ? [] : (detail?.attributes ?? []),
    ),
    serviceCommitments: pairs(
      (coverage?.services.status === 'unavailable' ? [] : (detail?.serviceCommitments ?? [])).map(
        (item) => ({ ...item, name: item.name === '承诺' ? '售后承诺' : item.name }),
      ),
    ),
    shipping:
      shipping && coverage?.shipping.status !== 'unavailable'
        ? {
            templateName: shipping.templateName,
            defaultFree:
              regionsComplete && shipping.freeRegions !== null
                ? shipping.freeRegions.length > 0
                : null,
            freeRegions: shipping.freeRegions,
            paidRules:
              shipping.paidRules?.map((rule) => `${rule.regions.join('、')}：${rule.ruleText}`) ??
              null,
            excludedRegions: shipping.excludedRegions,
          }
        : null,
    skus: (detail?.skus ?? [])
      .filter((sku) => !!repo.replyBinding(storeId, result.product_code, sku.skuId))
      .map((sku) => ({
        skuId: sku.skuId,
        spec: sku.specs.map(({ name, value }) => `${name}: ${value}`).join(' / '),
        merchantCode: sku.merchantCode,
        price: /^\d+(?:\.\d+)?$/u.test(sku.price) ? sku.price : null,
      })),
    capturedAt: detail ? capturedTime(detail.capturedAt) : null,
    isAudited: false,
    ...(result.evidence.length ? { evidence: result.evidence } : {}),
    ...(result.status !== 'found' && result.status !== 'budget' ? { status: result.status } : {}),
  }
  // 全部业务值都必须被本店当前版本的审核答案覆盖，单张图片审核不代表整件商品审核。
  const approved = repo
    .resolveKnowledge(
      {
        storeId,
        productId: result.product_code,
        query: '',
        limit: 50,
        maxCharacters: 60000,
      },
      { productOnly: true },
    )
    .citations.filter((ref) => ref.field === 'fact' && repo.validateCitations([ref]).valid)
  const answers = approved.map((ref) => normalized(ref.answer))
  const values = [
    out.title,
    ...(detail?.categoryPath ?? []),
    ...Object.values(out.attributes),
    ...Object.values(out.serviceCommitments),
    shipping?.templateName ?? '',
    ...(shipping?.freeRegions ?? []),
    ...(shipping?.excludedRegions ?? []),
    ...(shipping?.paidRules?.flatMap((rule) => rule.regions) ?? []),
    ...(shipping?.paidRules?.map((rule) => rule.ruleText) ?? []),
    ...out.skus.flatMap((sku) => [sku.spec, sku.merchantCode]),
  ].filter(Boolean)
  out.isAudited =
    !!raw &&
    detail?.detailStatus === 'complete' &&
    detail.capturedAt <= Date.now() &&
    result.status === 'found' &&
    approved.some((ref) =>
      ref.sourceRefs.some(
        (source) => source.sourceId === raw.source.id && source.revision === raw.source.revision,
      ),
    ) &&
    values.every((value) => answers.some((answer) => answer.includes(normalized(value))))
  if (out.isAudited) {
    const retrieval = createProductRetrieval(repo)
    // 价格审核沿用同 SKU 原始动态来源、数值一致和有效期检查。
    for (const sku of out.skus.filter((item) => item.price !== null)) {
      const price = retrieval.detail({
        storeId,
        productId: result.product_code,
        skuId: sku.skuId,
        question: '',
        fields: ['price'],
        tokenBudget: 1800,
      })
      if (
        price.out.status !== 'found' ||
        !price.out.evidence.some(
          (item) => item.field === 'price' && hasReviewedNumber(item.answer, sku.price!, 'price'),
        )
      )
        out.isAudited = false
      approved.push(...price.references)
    }
  }
  const parsed = productDetailResultSchema.parse(out)
  const content = JSON.stringify(parsed)
  // 全部结构参与续轮预算，不裁剪服务承诺或配送规则来制造完整结果。
  if (content.length > 16384 || estimateContextTokens([{ role: 'user', content }]) > tokenBudget)
    return { out: parsed, content, overBudget: true, auditReferences: [] }
  return { out: parsed, content, overBudget: false, auditReferences: out.isAudited ? approved : [] }
}
