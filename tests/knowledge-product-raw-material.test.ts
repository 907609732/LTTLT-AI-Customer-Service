import { describe, expect, it } from 'vitest'
import type { KnowledgeSource } from '@/shared/contracts/knowledge'
import { productRawView } from '@/shared/knowledge/product-raw-material'

function source(text: string, kind: KnowledgeSource['kind'] = 'platform'): KnowledgeSource {
  return {
    id: 's1',
    kind,
    storeId: 'store-1',
    label: '平台商品资料',
    text,
    locator: {},
    assetIds: [],
    revision: 2,
    hash: 'h',
    updatedAt: 1_700_000_000_000,
  }
}

const field = (view: ReturnType<typeof productRawView>, group: string, label: string) =>
  view?.groups.find((g) => g.key === group)?.fields.find((f) => f.label === label)?.value

describe('productRawView', () => {
  it('非平台来源或非 JSON 文本不生成视图', () => {
    expect(productRawView(source('{}', 'document'))).toBeNull()
    expect(productRawView(source('not json'))).toBeNull()
  })

  it('目录快照按同名字段宽松读取，缺失字段为未采集(null)', () => {
    const view = productRawView(
      source(
        JSON.stringify({
          productId: '123',
          title: '五金扳手',
          specifications: '红色 / 10 寸',
          scope: '仅列表级资料',
          thumbnailUrl: 'https://x/y.jpg',
        }),
      ),
    )
    expect(view?.structured).toBe(false)
    expect(field(view, 'basic', '商品编号')).toBe('123')
    expect(field(view, 'basic', '商品标题')).toBe('五金扳手')
    expect(field(view, 'basic', '商品分类')).toBeNull()
    expect(field(view, 'attributes', '规格')).toBe('红色 / 10 寸')
    expect(field(view, 'description', '描述')).toBeNull()
    expect(field(view, 'shipping', '运费模板')).toBeNull()
    expect(view?.capturedAt).toBeNull()
    expect(view?.notes).toContain('仅列表级资料')
    expect(view?.json).toContain('\n  "productId"')
  })

  it('配送规则逐项展示', () => {
    const view = productRawView(
      source(
        JSON.stringify({
          productId: '9',
          capturedAt: 1_700_000_000_000,
          shipping: {
            templateName: '默认模板',
            freeRegions: ['浙江', '上海'],
            paidRules: [{ regions: ['新疆'], ruleText: '首件 10 元' }],
            excludedRegions: [],
          },
        }),
      ),
    )
    expect(view?.capturedAt).toBe(1_700_000_000_000)
    expect(field(view, 'shipping', '运费模板')).toBe('默认模板')
    expect(field(view, 'shipping', '包邮区域')).toBe('浙江、上海')
    expect(field(view, 'shipping', '买家付运费区域')).toBe('新疆：首件 10 元')
    expect(field(view, 'shipping', '不配送区域')).toBe('')
  })
})
