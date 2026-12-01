import { expect, it } from 'vitest'
import { buildProductTrainingInput } from '../src/shared/knowledge/product-training-input'

const json = (value: unknown) => JSON.stringify(value)

it('merges stored platform sources into the training-input JSON shape', () => {
  const sources = [
    {
      removed: false,
      updatedAt: 3,
      json: json({
        productId: '827465172495',
        title: '小米门锁锁芯',
        merchantCode: '',
        description: '小米门锁锁芯整件描述',
        attributes: [{ name: '品牌', value: '无品牌' }],
        categoryPath: ['基础建材', '家用五金', '锁芯'],
        images: [],
        skus: [
          {
            skuId: '1792514855727',
            specs: [{ name: '型号', value: 'E10/E20/E30/1S' }],
          },
        ],
      }),
    },
    {
      removed: false,
      updatedAt: 3,
      json: json({
        productId: '827465172495',
        serviceCommitments: [{ name: '承诺', value: '7天无理由退货' }],
        shipping: {
          templateName: '默认模板',
          freeRegions: ['北京'],
          paidRules: [{ regions: ['西藏'], ruleText: '付费规则' }],
          excludedRegions: ['香港'],
        },
      }),
    },
    {
      removed: false,
      updatedAt: 3,
      json: json({
        productId: '827465172495',
        image: {
          group: 'carousel',
          position: 1,
          image_path: 'images/carousel_01.jpg',
          description: '暂未进行AI训练',
        },
      }),
    },
    {
      removed: false,
      updatedAt: 3,
      json: json({
        productId: '827465172495',
        image: {
          group: 'sku',
          position: 1,
          skuId: '1792514855727',
          image_path: 'images/sku_1792514855727.jpg',
          description: '锁芯正面',
        },
      }),
    },
    {
      removed: false,
      updatedAt: 3,
      json: json({ productId: '827465172495', skuId: '1792514855727', price: '54.00' }),
    },
  ]
  const result = buildProductTrainingInput(sources)
  expect(result).not.toBeNull()
  const parsed = JSON.parse(result!)
  expect(Object.keys(parsed)).toEqual([
    'productId',
    'title',
    'merchantCode',
    'description',
    'attributes',
    'categoryPath',
    'serviceCommitments',
    'shipping',
    'carousel',
    'detail',
    'sku',
    'notes',
  ])
  // 占位描述不进入训练文本。
  expect(parsed.carousel).toEqual([{ image: 'images/carousel_01.jpg', text: '' }])
  expect(parsed.sku).toEqual([
    {
      skuId: '1792514855727',
      image: 'images/sku_1792514855727.jpg',
      spec: 'E10/E20/E30/1S',
      price: '54.00',
      text: '锁芯正面',
    },
  ])
  expect(parsed.shipping.paidRules).toEqual([{ regions: ['西藏'], ruleText: '付费规则' }])
})

it('fills image text from approved knowledge descriptions by image path', () => {
  const sources = [
    {
      removed: false,
      updatedAt: 2,
      json: json({
        productId: '1',
        title: '商品',
        skus: [{ skuId: '9', specs: [{ name: '型号', value: 'A' }] }],
      }),
    },
    {
      removed: false,
      updatedAt: 2,
      json: json({
        productId: '1',
        image: {
          group: 'detail',
          position: 10,
          image_path: 'images/detail_10.jpg',
          description: '暂未进行AI训练',
        },
      }),
    },
  ]
  const result = buildProductTrainingInput(sources, {
    'images/detail_10.jpg': '黑色锁体正面，印有 xiaomi 字样',
  })
  expect(result).not.toBeNull()
  expect(JSON.parse(result!).detail).toEqual([
    { image: 'images/detail_10.jpg', text: '黑色锁体正面，印有 xiaomi 字样' },
  ])
})

it('returns null when no static product source is available', () => {
  const result = buildProductTrainingInput([
    {
      removed: false,
      updatedAt: 1,
      json: json({ productId: '1', image: { group: 'carousel', position: 1 } }),
    },
  ])
  expect(result).toBeNull()
})
