import {
  platformProductMetadataSchema,
  type PlatformProductMetadata,
} from '../src/shared/contracts/platform-product'

/** 仅在已核对的只读详情页读取语义区块，不采集SKU表格、库存或整页正文作为资料。 */
export function readPddProductMetadataDom(productId: string): PlatformProductMetadata {
  const url = new URL(location.href)
  if (
    url.origin !== 'https://mms.pinduoduo.com' ||
    url.pathname !== '/goods/goods_detail' ||
    url.searchParams.get('goods_id') !== productId ||
    url.username ||
    url.password
  )
    throw Error('商品文字资料页面来源或编号不一致')
  if (
    !(document.body.innerText || document.body.textContent || '').match(
      new RegExp(`ID[:：]\\s*${productId}(?!\\d)`),
    )
  )
    throw Error('商品文字资料页面身份尚未核实')
  const text = (node: Element | null | undefined) => {
    if (!node) return ''
    const copy = node.cloneNode(true) as Element
    for (const ignored of Array.from(copy.querySelectorAll('style,script,button'))) ignored.remove()
    return (copy.textContent || '').replace(/\u00a0/g, ' ').trim()
  }
  const rows = Array.from(document.querySelectorAll('.goods-detail-item .item-list'))
  const row = (label: string) => {
    const found = rows.filter(
      (node) => text(node.querySelector(':scope > .item-list-label')) === label,
    )
    return found.length === 1 ? found[0] : undefined
  }
  const value = (label: string) => text(row(label)?.querySelector(':scope > .item-list-text'))
  const coverage: PlatformProductMetadata['collectionCoverage'] = {
    basic: { status: 'unavailable', source: 'page', reason: '标题或分类区域未取得' },
    attributes: {
      status: 'unavailable',
      source: 'page',
      reason: '属性区域未完成加载，不能用主响应null确认无属性',
    },
    description: { status: 'unavailable', source: 'page', reason: '描述区域未取得' },
    services: { status: 'unavailable', source: 'page', reason: '服务与承诺区域未完整取得' },
    shipping: { status: 'unavailable', source: 'page', reason: '配送模板及区域未完整取得' },
  }
  const title = value('商品标题')
  const categoryPath = value('商品分类')
    .split(/\s*>\s*/)
    .filter(Boolean)
  if (title && categoryPath.length)
    coverage.basic = { status: 'captured', source: 'page', reason: '' }
  const description = value('商品描述')
  if (row('商品描述'))
    coverage.description = {
      status: description ? 'captured' : 'empty',
      source: 'page',
      reason: description ? '' : '已加载的描述区域为空',
    }
  const attributes = Array.from(row('商品属性')?.querySelectorAll('.property-list') ?? []).map(
    (node) => ({
      name: text(node.querySelector('.item-label')),
      value: text(node.querySelector('.item-value')),
    }),
  )
  if (attributes.length && attributes.every((item) => item.name && item.value))
    coverage.attributes = { status: 'captured', source: 'page', reason: '' }
  else if (/^(?:无|暂无属性|无商品属性)$/.test(value('商品属性')))
    coverage.attributes = { status: 'empty', source: 'page', reason: '页面明确无属性' }
  const names = [
    '商品类型',
    '是否二手',
    '是否保密发货',
    '是否定制',
    '是否预售',
    '承诺发货时间',
    '拼单要求',
    '承诺',
  ]
  const serviceCommitments = names.flatMap((name) =>
    value(name) ? [{ name, value: value(name) }] : [],
  )
  const missing = names.filter((name) => !value(name))
  if (!missing.length) coverage.services = { status: 'captured', source: 'page', reason: '' }
  else coverage.services.reason = `未取得：${missing.join('、')}`
  const template = row('运费模板')
  const regionBlock = (name: string) => {
    const found = Array.from(template?.querySelectorAll('.temp-list') ?? []).filter(
      (node) => text(node.querySelector('.temp-list-label')) === name,
    )
    return found.length === 1 ? found[0]!.querySelector('.temp-list-text') : null
  }
  const regions = (node: Element | null) =>
    !node
      ? null
      : text(node) === '无'
        ? []
        : text(node)
            .split(/[、，,\r\n]+/)
            .map((s) => s.trim())
            .filter(Boolean)
  const templateName = text(template?.querySelector('.template-name')) || null
  const freeRegions = regions(regionBlock('包邮配送区域'))
  const excludedRegions = regions(regionBlock('不配送区域'))
  const paidBlock = regionBlock('买家付运费区域')
  const groups = Array.from(paidBlock?.querySelectorAll('.region-wrap') ?? [])
  const rawPaidRules = !paidBlock
    ? null
    : text(paidBlock) === '无'
      ? []
      : groups.length
        ? groups.map((group) => ({
            regions: text(group.firstElementChild)
              .replace(/^\d+[）)]\s*/, '')
              .split(/[、，,\r\n]+/)
              .map((s) => s.trim())
              .filter(Boolean),
            ruleText: text(group.querySelector('.cost-text')),
          }))
        : null
  const paidRules = rawPaidRules?.every((rule) => rule.regions.length && rule.ruleText)
    ? rawPaidRules
    : null
  if (
    templateName &&
    freeRegions !== null &&
    excludedRegions !== null &&
    paidRules !== null &&
    paidRules.every((rule) => rule.regions.length && rule.ruleText)
  )
    coverage.shipping = { status: 'captured', source: 'page', reason: '' }
  return {
    productId,
    title,
    description,
    categoryPath,
    attributes: attributes.filter((item) => item.name && item.value),
    serviceCommitments,
    shipping: { templateName, freeRegions, paidRules, excludedRegions },
    collectionCoverage: coverage,
  }
}

export interface PddMetadataEvidence {
  categoryPath?: string[]
  attributes?: Array<{ name: string; value: string }>
  propertiesReady?: boolean
  propertiesError?: string
  shippingReady?: boolean
  shippingError?: string
  templateName?: string
  paidGroups?: number
  freeRegionCount?: number
  excludedRegionCount?: number
  paidAmounts?: Array<{
    firstStandard: number
    firstCost: number
    addStandard: number
    addCost: number
  }>
}
/** 空值不等于无资料；补充响应完成及页面内容核对后，才能宣告属性和配送完整。 */
export function mergePddProductMetadata(
  native: {
    productId: string
    title: string
    description: string
    attributes: Array<{ name: string; value: string }>
  },
  page: PlatformProductMetadata,
  evidence: PddMetadataEvidence,
): PlatformProductMetadata {
  const result = platformProductMetadataSchema.parse(page)
  if (result.productId !== native.productId) throw Error('商品文字资料编号与原生响应不一致')
  const fail = (section: keyof PlatformProductMetadata['collectionCoverage'], reason: string) => {
    result.collectionCoverage[section] = { status: 'unavailable', source: 'native+page', reason }
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  if (
    result.title !== native.title ||
    (evidence.categoryPath && !same(result.categoryPath, evidence.categoryPath))
  )
    fail('basic', '页面标题或分类与本轮原生响应冲突')
  if (result.description !== native.description) fail('description', '页面描述与本轮原生响应冲突')
  const actual = evidence.attributes ?? (native.attributes.length ? native.attributes : undefined)
  const ordered = (items: Array<{ name: string; value: string }>) =>
    [...items].sort((a, b) => a.name.localeCompare(b.name))
  if (actual && !same(ordered(actual), ordered(result.attributes)))
    fail('attributes', '页面属性与本轮原生属性响应冲突')
  else if (evidence.propertiesReady && actual?.length === 0 && result.attributes.length === 0)
    result.collectionCoverage.attributes = {
      status: 'empty',
      source: 'native+page',
      reason: '本商品属性请求成功并明确返回空列表，页面无属性条目',
    }
  if (!evidence.propertiesReady)
    fail(
      'attributes',
      evidence.propertiesError || '尚未确认本商品属性请求完成，不能采用属性条目或空态',
    )
  if (!evidence.shippingReady)
    fail('shipping', evidence.shippingError || '本商品运费模板补充请求尚未完成或身份不符')
  else if (evidence.templateName && evidence.templateName !== result.shipping.templateName)
    fail('shipping', '页面运费模板名称与本轮原生响应冲突')
  else if (
    evidence.paidGroups !== undefined &&
    result.shipping.paidRules?.length !== evidence.paidGroups
  )
    fail('shipping', '页面收费区域组数与本轮模板不一致')
  else if (
    (evidence.freeRegionCount !== undefined &&
      result.shipping.freeRegions?.length !== evidence.freeRegionCount) ||
    (evidence.excludedRegionCount !== undefined &&
      result.shipping.excludedRegions?.length !== evidence.excludedRegionCount)
  )
    fail('shipping', '页面配送地区数量与本轮原生模板不一致')
  else if (evidence.paidAmounts && result.shipping.paidRules) {
    for (const [index, rule] of result.shipping.paidRules.entries()) {
      const match = rule.ruleText.match(
        /^付费规则：([\d.]+)[^\d\s]+内([\d.]+)元，每增加([\d.]+)[^\d\s]+，加([\d.]+)元$/,
      )
      const amount = evidence.paidAmounts[index]
      // 只比较已识别的页面规则；金额按分比较，原文与单位仍逐字保留，不生成运费报价。
      if (
        match &&
        amount &&
        (Number(match[1]) !== amount.firstStandard ||
          Math.round(Number(match[2]) * 100) !== amount.firstCost ||
          Number(match[3]) !== amount.addStandard ||
          Math.round(Number(match[4]) * 100) !== amount.addCost)
      )
        fail('shipping', '页面收费金额或计费步长与本轮原生模板冲突')
    }
  }
  return result
}
