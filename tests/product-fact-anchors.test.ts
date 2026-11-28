// @vitest-environment node
import { expect, it } from 'vitest'
import { productFactAnchors } from '../electron/knowledge/product-learning'
import { validateProductKnowledgeStructure } from '../src/shared/knowledge/product-package'
import type { ProductKnowledgePackage } from '../src/shared/contracts/product-knowledge'
import { productKnowledgePackageSchema } from '../src/shared/contracts/product-knowledge'

/** 限制必须由程序保真；不能假设视觉模型总会填写conditions或独立模型一定发现遗漏。 */
it.each([
  ['商品重约4g。', '约4g'],
  ['商品重约 4g。', '约 4g'],
  ['识别距离1cm以内。', '1cm以内'],
  ['建议距离为 1cm 以内。', '1cm 以内'],
  ['长度45mm不含挂绳。', '不含挂绳'],
  ['不包含卡包、卡套、挂链等。', '不包含卡包、卡套、挂链等'],
  ['手机需保持与门锁蓝牙直连。', '需保持与门锁蓝牙直连'],
  ['请勿在高温下使用。', '请勿在高温下使用'],
  ['保修期为1年，7天退货。', '1年'],
])('关键原文提取保留 %s', (text, required) => {
  expect(productFactAnchors(text)).toContain(required)
})

/** 空白不是商品参数，但任何数字、约量、单位、否定或型号内部字串变化仍必须拒绝。 */
it.each([
  ['重约 4g', '重约4g', true],
  ['重约4g', '重约 4 g', true],
  ['建议距离1cm 以内', '建议距离1 cm以内', true],
  ['仅支持具备 NFC 功能的门锁', '仅支持具备NFC功能的门锁', true],
  ['不支持小米以外品牌', '支持小米以外品牌', false],
  ['重约 4g', '重4g', false],
  ['重约4g', '重约14g', false],
  ['长度45mm', '长度145mm', false],
  ['重4g', '重4kg', false],
  ['距离1cm以内', '距离1cm', false],
  ['适用于 AB C 型号', '适用于 ABC 型号', false],
])('只允许排版等价：%s → %s', (original, changed, accepted) => {
  const value = productKnowledgePackageSchema.parse({
    schemaVersion: 1,
    title: '合成保真夹具',
    inputs: [
      {
        id: 'i',
        text: original,
        kind: 'image',
        anchors: productFactAnchors(original),
        evidence: [
          {
            kind: 'image',
            sourceId: 's',
            revision: 1,
            resultId: 'r',
            imageSha256: 'h',
            bindingId: 'b',
          },
        ],
      },
    ],
    sections: [
      { id: 's', title: '资料', facts: [{ id: 'f', text: changed, inputFactIds: ['i'] }] },
    ],
    coverage: [{ inputFactId: 'i', disposition: 'used', factIds: ['f'] }],
  })
  expect(validateProductKnowledgeStructure(value)).toEqual(
    accepted ? [] : expect.arrayContaining([expect.stringMatching(/^关键原文遗漏：/u)]),
  )
})

it.each([
  ['商品重约4g。', '商品重4g。'],
  ['识别距离1cm以内。', '识别距离1cm。'],
  ['建议距离为 1cm 以内。', '建议距离为 1cm。'],
  ['长度45mm不含挂绳。', '长度45mm。'],
  ['手机需保持与门锁蓝牙直连。', '手机可删除卡片。'],
])('候选丢失约量、边界或否定条件时程序拒绝：%s', (original, changed) => {
  const content: ProductKnowledgePackage = {
    schemaVersion: 1,
    title: '合成保真夹具',
    coveredSkuIds: [],
    conflicts: [],
    unknowns: [],
    inputs: [
      {
        id: 'i',
        text: original,
        kind: 'image',
        skuIds: [],
        protected: false,
        anchors: productFactAnchors(original),
        evidence: [
          {
            kind: 'image',
            sourceId: 's',
            revision: 1,
            resultId: 'r',
            imageSha256: 'h',
            bindingId: 'b',
          },
        ],
      },
    ],
    sections: [
      {
        id: 's',
        title: '资料',
        facts: [
          {
            id: 'f',
            text: changed,
            skuIds: [],
            inputFactIds: ['i'],
            conditions: [],
            exceptions: [],
            steps: [],
            risk: 'normal',
            protected: false,
          },
        ],
      },
    ],
    coverage: [{ inputFactId: 'i', disposition: 'used', factIds: ['f'], reason: '' }],
  }
  expect(
    validateProductKnowledgeStructure(content).some((error) => error.startsWith('关键原文遗漏：')),
  ).toBe(true)
})
