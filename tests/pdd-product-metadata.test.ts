import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readPddProductMetadataDom,
  mergePddProductMetadata,
} from '../electron/pdd-product-metadata'
import { platformProductMetadataSchema } from '../src/shared/contracts/platform-product'
const fixture = JSON.parse(
  readFileSync('tests/fixtures/knowledge-ingestion/pdd-product-metadata.json', 'utf8'),
) as {
  html: string
  expected: Omit<ReturnType<typeof readPddProductMetadataDom>, 'collectionCoverage'>
}
const id = fixture.expected.productId
const native = () => ({
  productId: id,
  title: fixture.expected.title,
  description: fixture.expected.description,
  attributes: [],
})
const evidence = () => ({
  categoryPath: fixture.expected.categoryPath,
  propertiesReady: true,
  attributes: fixture.expected.attributes,
  shippingReady: true,
  templateName: fixture.expected.shipping.templateName!,
  paidGroups: 2,
})
beforeEach(() => {
  vi.stubGlobal(
    'location',
    new URL(`https://mms.pinduoduo.com/goods/goods_detail?goods_id=${id}&page_num=12`),
  )
  document.body.innerHTML = fixture.html
})
afterEach(() => vi.unstubAllGlobals())
describe('拼多多商品文字区块', () => {
  it('按实际页面结构读取完整资料，不带入库存表格、样式或按钮', () => {
    const result = platformProductMetadataSchema.parse(
      Function(`return (${readPddProductMetadataDom.toString()})`)()(id),
    )
    const { collectionCoverage, ...facts } = result
    expect(facts).toEqual(fixture.expected)
    expect(result.shipping.freeRegions).toHaveLength(29)
    expect(result.serviceCommitments).toHaveLength(8)
    expect(Object.values(collectionCoverage).every((row) => row.status === 'captured')).toBe(true)
    expect(JSON.stringify(result)).not.toMatch(/库存9000|line-clamp|beast-core/)
  })
  it('等待补充响应，不能将页面的过渡空态当作无属性或无配送', () => {
    document.querySelector('.item-list.property')!.remove()
    document.querySelector('.template-name')!.textContent = ''
    for (const node of document.querySelectorAll('.temp-list-text')) node.textContent = '无'
    const result = mergePddProductMetadata(native(), readPddProductMetadataDom(id), {})
    expect(result.collectionCoverage.attributes.status).toBe('unavailable')
    expect(result.collectionCoverage.shipping.status).toBe('unavailable')
    document.body.innerHTML = fixture.html
    const complete = mergePddProductMetadata(native(), readPddProductMetadataDom(id), evidence())
    expect(
      Object.values(complete.collectionCoverage).every((row) => row.status === 'captured'),
    ).toBe(true)
  })
  it('只有成功的本商品空属性响应才能确认空，不根据主详情null推断', () => {
    document.querySelector('.item-list.property')!.remove()
    const result = mergePddProductMetadata(native(), readPddProductMetadataDom(id), {
      ...evidence(),
      attributes: [],
    })
    expect(result.collectionCoverage.attributes.status).toBe('empty')
    expect(
      mergePddProductMetadata(native(), readPddProductMetadataDom(id), {}).collectionCoverage
        .attributes.status,
    ).toBe('unavailable')
  })
  it('属性、模板和收费组数冲突都如实报告，不静默覆盖', () => {
    const result = mergePddProductMetadata(native(), readPddProductMetadataDom(id), {
      ...evidence(),
      attributes: [{ name: '开锁方式', value: '未知型号' }],
      templateName: '另一模板',
    })
    expect(result.collectionCoverage.attributes.reason).toContain('冲突')
    expect(result.collectionCoverage.shipping.reason).toContain('冲突')
    expect(
      mergePddProductMetadata(native(), readPddProductMetadataDom(id), {
        ...evidence(),
        paidGroups: 3,
      }).collectionCoverage.shipping.reason,
    ).toContain('组数')
    expect(
      mergePddProductMetadata(native(), readPddProductMetadataDom(id), {
        ...evidence(),
        freeRegionCount: 28,
      }).collectionCoverage.shipping.reason,
    ).toContain('地区数量')
    expect(
      mergePddProductMetadata(native(), readPddProductMetadataDom(id), {
        ...evidence(),
        paidAmounts: [{ firstStandard: 1, firstCost: 2800, addStandard: 1, addCost: 9900 }],
      }).collectionCoverage.shipping.reason,
    ).toContain('收费金额')
  })
  it('保留多种计费单位的规则原文，局部结构缺失只标对应区域失败', () => {
    document.querySelector('.cost-text')!.textContent =
      '付费规则：1千克内28.00元，每增加0.5千克，加25.00元'
    expect(readPddProductMetadataDom(id).shipping.paidRules?.[0]?.ruleText).toContain('0.5千克')
    document.querySelector('.cost-text')!.remove()
    const result = platformProductMetadataSchema.parse(readPddProductMetadataDom(id))
    expect(result.collectionCoverage.shipping.status).toBe('unavailable')
    expect(result.collectionCoverage.basic.status).toBe('captured')
  })
  it('拒绝异源、错误商品以及缺少页面身份标记', () => {
    vi.stubGlobal('location', new URL(`https://example.com/goods/goods_detail?goods_id=${id}`))
    expect(() => readPddProductMetadataDom(id)).toThrow('来源')
    vi.stubGlobal(
      'location',
      new URL('https://mms.pinduoduo.com/goods/goods_detail?goods_id=99999'),
    )
    expect(() => readPddProductMetadataDom(id)).toThrow('编号')
    vi.stubGlobal(
      'location',
      new URL(`https://mms.pinduoduo.com/goods/goods_detail?goods_id=${id}`),
    )
    document.querySelector('header')!.remove()
    expect(() => readPddProductMetadataDom(id)).toThrow('身份')
  })
})
