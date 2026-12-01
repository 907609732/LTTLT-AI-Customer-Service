import { readFileSync } from 'node:fs'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import KnowledgeProductRawMetadata from '../src/modules/knowledge/components/KnowledgeProductRawMetadata.vue'
import { platformProductDetailSchema } from '../src/shared/contracts/platform-product'
const fixture = JSON.parse(
  readFileSync('tests/fixtures/knowledge-ingestion/pdd-product-metadata.json', 'utf8'),
)
it('原始资料分组展示服务、地域和完整收费规则，不展示库存', () => {
  const detail = platformProductDetailSchema.parse({
    ...fixture.expected,
    merchantCode: '',
    images: [],
    skus: [],
    capturedAt: 1000,
    sourceUrl: 'https://mms.pinduoduo.com/goods/goods_detail?goods_id=994052849469',
  })
  const wrapper = mount(KnowledgeProductRawMetadata, { props: { detail } })
  expect(wrapper.findAll('h4')).toHaveLength(5)
  expect(wrapper.text()).toContain('新疆西藏收费默认模板')
  expect(wrapper.text()).toContain('1件内28.00元，每增加1件，加25.00元')
  expect(wrapper.text()).toContain('香港、澳门、台湾')
  expect(wrapper.text()).not.toContain('库存')
  wrapper.unmount()
})
it('旧数据没有新增字段时显示未采集，不显示成包邮或明确无资料', () => {
  const detail = platformProductDetailSchema.parse({
    productId: '1',
    title: '旧商品',
    description: '',
    attributes: [],
    merchantCode: '',
    images: [],
    skus: [],
    capturedAt: 1000,
    sourceUrl: 'https://mms.pinduoduo.com/goods/goods_detail?goods_id=1',
  })
  const wrapper = mount(KnowledgeProductRawMetadata, { props: { detail } })
  expect(wrapper.text()).toContain('未采集服务与承诺')
  expect(wrapper.text()).not.toContain('明确为空')
  wrapper.unmount()
})
