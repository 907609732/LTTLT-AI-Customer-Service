import { sourceFileLabel } from '../../src/shared/knowledge/source-locator-label'
import { estimateContextTokens } from '../context-compression'
import { readPlatformProductSnapshot } from '../knowledge-platform-products'
import { productMaterialResultSchema, type ProductMaterialResult } from '../product-reply-protocol'
import type { KnowledgeRepository } from './repository'

const capturedAtText = (at: number) =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .format(at)
    .replace(',', '')
    .replace(/-/g, '/')

/** 平台把同一属性的多个值用顿号拼接；拆回选项并去重，保持平台顺序。 */
const attributeValues = (items: { name: string; value: string }[]) => {
  const values = new Map<string, string[]>()
  for (const { name, value } of items) {
    const existing = values.get(name) ?? []
    values.set(name, [
      ...existing,
      ...value
        .split('、')
        .map((item) => item.trim())
        .filter(Boolean),
    ])
  }
  return Object.fromEntries([...values].map(([name, items]) => [name, [...new Set(items)]]))
}

const commitmentValues = (items: { name: string; value: string }[]) => {
  const values = new Map<string, string[]>()
  for (const { name, value } of items) values.set(name, [...(values.get(name) ?? []), value])
  return Object.fromEntries(
    [...values].map(([name, items]) => [name, [...new Set(items)].join('、')]),
  )
}

/**
 * 只读投影本店当前活动绑定的平台采集原始资料，供模型核对采集到的属性与规则。
 * 未采集的区返回 null，不把缺失当成“明确为空”；结果固定标记 isAudited=false。
 */
export function productMaterialResult(
  repo: KnowledgeRepository,
  storeId: string,
  productId: string,
  options: { storeLabel: string; tokenBudget: number },
) {
  const binding = repo.replyBinding(storeId, productId, '')
  const raw = binding && readPlatformProductSnapshot(repo, storeId, binding.id, productId)
  const detail = raw?.detail
  const coverage = detail?.collectionCoverage
  const unavailable = (section: 'attributes' | 'description' | 'services' | 'shipping') =>
    coverage?.[section]?.status === 'unavailable'
  const out: ProductMaterialResult = detail
    ? {
        productId: detail.productId,
        reference_id: `mat_${detail.productId}`,
        sourceRevision: raw.source.revision,
        capturedAt: detail.capturedAt,
        isAudited: false,
        status: 'ok',
        采集信息: {
          平台采集: true,
          采集时间: capturedAtText(detail.capturedAt),
          保存状态: sourceFileLabel(raw.source.locator),
          来源店铺: options.storeLabel ? `${options.storeLabel}（本店）` : null,
        },
        基本信息: {
          商品编号: detail.productId,
          商品标题: detail.title,
          商品分类:
            detail.categoryPath
              ?.filter((value, index, path) => index === 0 || value !== path[index - 1])
              .join(' > ') || null,
        },
        商品属性: unavailable('attributes') ? null : attributeValues(detail.attributes),
        商品描述: unavailable('description')
          ? null
          : detail.description || (coverage?.description?.status === 'empty' ? '' : null),
        服务与承诺: unavailable('services')
          ? null
          : commitmentValues(detail.serviceCommitments ?? []),
        配送规则:
          unavailable('shipping') || !detail.shipping
            ? null
            : {
                运费模板: detail.shipping.templateName,
                包邮配送区域: detail.shipping.freeRegions,
                买家付运费区域:
                  detail.shipping.paidRules?.map((rule) => ({
                    区域: rule.regions.join('、'),
                    付费规则: rule.ruleText.replace(/^付费规则[：:]\s*/u, ''),
                  })) ?? null,
                不配送区域: detail.shipping.excludedRegions,
              },
      }
    : {
        productId,
        isAudited: false,
        status: 'missing',
        error: '本店没有该商品的平台采集原始资料',
      }
  const parsed = productMaterialResultSchema.parse(out)
  const content = JSON.stringify(parsed)
  const sourceId = raw ? raw.source.id : ''
  // 结构完整参与续轮预算；超限时明确失败，不裁剪承诺或配送规则来冒充完整资料。
  if (
    content.length > 16384 ||
    estimateContextTokens([{ role: 'user', content }]) > options.tokenBudget
  )
    return { out: parsed, content, overBudget: true, sourceId }
  return { out: parsed, content, overBudget: false, sourceId }
}
