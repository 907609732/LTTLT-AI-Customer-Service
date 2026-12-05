import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
} from './helpers/knowledge-harness'
import { rmSync } from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { createKnowledgeRuntime } from '../electron/knowledge-runtime'
import { createContextCompressor } from '../electron/context-compression'
import { unobservedConversationMessages } from '../electron/conversation-context'
import {
  createProductReply,
  localProductTools,
  localKnowledgeThinking,
  type ProductReplyInput,
} from '../electron/product-reply'
import { createProductRetrieval } from '../electron/knowledge/product-retrieval'
import type { KnowledgeDraftInput } from '../src/shared/contracts/knowledge'
import pddSample from './fixtures/knowledge-ingestion/pdd-product-metadata.json'

const cleanup: (() => void)[] = []

it.each([
  {
    purpose: 'reply' as const,
    model: 'deepseek-v4.1-flash',
    baseUrl: 'http://127.0.0.1:8788/v1',
    expected: undefined,
  },
  {
    purpose: undefined,
    model: 'deepseek-v4.1-flash',
    baseUrl: 'http://127.0.0.1:8788/v1',
    expected: undefined,
  },
  {
    purpose: 'learning' as const,
    model: 'gpt-unlisted',
    baseUrl: 'http://127.0.0.1:8788/v1',
    expected: undefined,
  },
  {
    purpose: 'learning' as const,
    model: 'deepseek-v4.1-flash',
    baseUrl: 'http://public.example/v1',
    expected: undefined,
  },
  {
    purpose: 'learning' as const,
    model: 'deepseek-v4.1-flash',
    baseUrl: 'http://127.0.0.1:8788/v1',
    expected: { type: 'disabled' },
  },
])(
  '思考选项只作用于授权学习协议 $purpose/$model/$baseUrl',
  ({ purpose, model, baseUrl, expected }) => {
    const settings = {
      provider: 'openai',
      model: 'deepseek-v4.1-flash',
      baseUrl: 'http://127.0.0.1:8788/v1',
    }
    expect(localKnowledgeThinking({ ...settings, model, baseUrl }, purpose)).toEqual(expected)
  },
)
afterEach(() => {
  disposeKnowledgeResources(cleanup)
})

const answer = (reply: string, references: string[] = [], outcome = 'reply') => ({
  choices: [
    { finish_reason: 'stop', message: { content: JSON.stringify({ reply, outcome, references }) } },
  ],
})
const call = (code: string, fields = ['fact']) => ({
  choices: [
    {
      finish_reason: 'tool_calls',
      message: {
        content: null,
        tool_calls: [
          {
            id: 'read_product',
            type: 'function',
            function: {
              name: 'get_product_detail',
              arguments: JSON.stringify({ product_code: code, fields }),
            },
          },
        ],
      },
    },
  ],
})
const queryCall = (
  parameters: { keyword?: string; page?: number } = {},
  callId = 'query_products',
) => ({
  choices: [
    {
      finish_reason: 'tool_calls',
      message: {
        content: null,
        tool_calls: [
          {
            id: callId,
            type: 'function',
            function: {
              name: 'query_products',
              arguments: JSON.stringify(parameters),
            },
          },
        ],
      },
    },
  ],
})
const materialCall = (code: string) => ({
  choices: [
    {
      finish_reason: 'tool_calls',
      message: {
        content: null,
        tool_calls: [
          {
            id: 'read_material',
            type: 'function',
            function: {
              name: 'get_product_material',
              arguments: JSON.stringify({ product_code: code }),
            },
          },
        ],
      },
    },
  ],
})
const stockCall = (
  code: string,
  parameters: Record<string, string> = {},
  callId = 'read_stock',
) => ({
  choices: [
    {
      finish_reason: 'tool_calls',
      message: {
        content: null,
        tool_calls: [
          {
            id: callId,
            type: 'function',
            function: {
              name: 'get_product_stock',
              arguments: JSON.stringify({ product_code: code, ...parameters }),
            },
          },
        ],
      },
    },
  ],
})
const skuToolCall = {
  id: 'read_sku_catalog',
  type: 'function',
  function: { name: 'get_product_skus', arguments: '{}' },
}
const skuCall = () => ({
  choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [skuToolCall] } }],
})
type MockCompletion = {
  choices: {
    finish_reason: string
    message: {
      content: string | null
      tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[]
    }
  }[]
}
/** 本地协议每次回复必调 get_product_skus；与实际工具同批返回时保持两轮生成。 */
const withSku = (response: MockCompletion): MockCompletion => {
  const choice = response.choices[0]!
  return {
    choices: [
      {
        ...choice,
        message: {
          ...choice.message,
          tool_calls: [skuToolCall, ...(choice.message.tool_calls ?? [])],
        },
      },
    ],
  }
}

function fixture() {
  const directory = createKnowledgeTestDirectory('lingtu-product-tool-')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  let now = Date.now()
  const repo = createKnowledgeRepository({ directory, workspaceId: 'product-test', now: () => now })
  cleanup.push(() => repo.dispose())
  const knowledge = createKnowledgeRuntime({
    repository: repo,
    workspaceId: 'product-test',
    assertActive: () => {},
    stores: () => [{ id: 's', storeName: '甲', platform: 'sim-local' }],
    changed: () => {},
  })
  const add = (storeId: string, code: string, size: string, merchantCode = '') => {
    const canonical = repo.saveCanonical({ title: size + ' 螺丝', code: merchantCode })
    const binding = repo.bindProduct({
      storeId,
      canonicalId: canonical.id,
      productId: code,
      title: canonical.title,
    })
    return { canonical, binding }
  }
  const publish = (input: KnowledgeDraftInput) => {
    const draft = repo.saveDraft(input)
    repo.publish({
      entryId: draft.id,
      expectedDraftRevision: draft.revision,
      expectedSourceRevisions: Object.fromEntries(
        draft.sourceRefs.map((ref) => [ref.sourceId, ref.revision]),
      ),
    })
    return draft
  }
  const m4 = add('s', 'p4', 'M4', 'BOLT-4')
  const m6 = add('s', 'p6', 'M6', 'BOLT-6')
  add('other', 'p-other', 'M4', 'BOLT-4')
  const approved = publish({
    scope: { kind: 'binding', bindingId: m4.binding.id },
    question: 'M4 螺丝规格长度',
    answer: 'M4 螺丝长度 12 mm。',
  })
  publish({
    scope: { kind: 'binding', bindingId: m6.binding.id },
    question: 'M6 螺丝规格长度',
    answer: 'M6 螺丝长度 30 mm。',
  })
  repo.saveDraft({
    scope: { kind: 'binding', bindingId: m4.binding.id },
    question: 'M4 螺丝规格长度',
    answer: '未审核，35 mm。',
  })
  const local = vi.fn<ProductReplyInput['local']>()
  const managed = vi.fn<Parameters<typeof createProductReply>[0]['managed']>()
  const trace = vi.fn()
  let modelMode: 'local' | 'managed' = 'local'
  let fingerprint = 'original'
  let stockAvailable = false
  let managedTools = true
  const liveStock = vi.fn(
    async (_input: { storeId: string; productId: string; skuId?: string }) => ({
      productName: 'M4 螺丝',
      options: [
        { skuId: 'sku-single', specification: '包装：单支装' },
        { skuId: 'sku-double', specification: '包装：双支装' },
      ],
      quantity: 0,
      isOnSale: 1,
      checkedAt: Date.now(),
    }),
  )
  const captureStockGuard = vi.fn()
  const captureMaterialGuard = vi.fn()
  const resolveSku = vi.fn((_storeId: string, _productId: string, _question: string) => '')
  const reply = createProductReply({
    repository: repo,
    assertStore: knowledge.assertStore,
    capture: knowledge.captureProductTrace,
    mode: () => modelMode,
    resolveSku,
    fingerprint: () => fingerprint,
    trace,
    managed,
    managedSupported: () => managedTools,
    stockSupported: () => stockAvailable,
    readLiveStock: liveStock,
    captureStockGuard,
    captureMaterialGuard,
    storeLabel: () => '甲',
    bindManagedId: (_messages, id) => id,
    changed: () => {},
  })
  const compress = createContextCompressor(() => undefined)
  const run = (
    question: string,
    purpose: 'reply' | 'training' = 'reply',
    systemPrompt = '客服规则',
    productId?: string,
  ) =>
    reply({
      systemPrompt,
      thread: [{ from: 'buyer', content: question, type: 'text' }],
      settings: {
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        provider: 'openai',
      },
      traceId: 'trace',
      reviewContext: { storeId: 's', uid: 'buyer', purpose, productId },
      prepare: (input) => compress({ ...input, complete: async () => '较早历史摘要' }),
      local,
    })
  return {
    run,
    repo,
    m4,
    add,
    publish,
    approved,
    resolveSku,
    local,
    managed,
    knowledge,
    trace,
    liveStock,
    captureStockGuard,
    captureMaterialGuard,
    enableStock: () => {
      stockAvailable = true
    },
    disableStock: () => {
      stockAvailable = false
    },
    now: () => now,
    advance: (ms: number) => {
      now += ms
    },
    switchMode: () => {
      modelMode = 'managed'
    },
    disableManagedTools: () => {
      managedTools = false
    },
    newMessage: () => {
      fingerprint = 'new'
    },
  }
}

function bindStockVariants(f: ReturnType<typeof fixture>) {
  const variants = [
    { skuId: 'sku-single', spec: '单支装' },
    { skuId: 'sku-double', spec: '双支装' },
  ]
  for (const { skuId } of variants)
    f.repo.bindProduct({
      storeId: 's',
      canonicalId: f.m4.canonical.id,
      productId: 'p4',
      skuId,
      title: 'M4 螺丝',
    })
  f.repo.saveSource({
    storeId: 's',
    bindingId: f.m4.binding.id,
    kind: 'platform',
    label: '平台静态资料',
    text: JSON.stringify({
      productId: 'p4',
      skus: variants.map(({ skuId, spec }) => ({
        skuId,
        merchantCode: 'DUPLICATED-CODE',
        specs: [{ name: '包装', value: spec }],
      })),
    }),
  })
}

it.each([false, true])(
  'answers an exact model from the selected product only when unique (duplicate=%s)',
  async (duplicate) => {
    const f = fixture()
    const variants = [
      '小米全自动 E10/E20/E30 锁芯',
      duplicate ? 'E30 加长锁芯' : 'E300 加长锁芯',
      '全自动/全自动Pro',
    ]
    f.repo.saveSource({
      kind: 'platform',
      storeId: 's',
      bindingId: f.m4.binding.id,
      label: '平台商品详情',
      text: JSON.stringify({
        ...pddSample.expected,
        title: '小米门锁锁芯',
        merchantCode: '',
        images: [],
        capturedAt: f.now(),
        sourceUrl: 'https://example.com/item',
        productId: 'p4',
        detailStatus: 'complete',
        skus: variants.map((value, index) => ({
          skuId: String(index + 10),
          merchantCode: '',
          barcode: '',
          price: '',
          stock: null,
          specs: [{ name: '型号', value }],
        })),
      }),
    })
    expect(await f.run('e30买哪个', 'reply', '客服规则', 'p4')).toMatchObject(
      duplicate
        ? { handoff: true }
        : { reply: '亲，您这款是小米 E30，下单时选「小米全自动 E10/E20/E30 锁芯」就可以。' },
    )
    if (!duplicate) expect(f.knowledge.citationsCurrent('trace')).toBe(true)
    expect((await f.run('小米全自动智能门锁', 'reply', '客服规则', 'p4'))?.reply).toContain(
      '选「全自动/全自动Pro」',
    )
    expect(
      (await f.run('小米全自动门锁买哪一款？', 'training', '客服规则', 'p4'))?.reply,
    ).toContain('选「全自动/全自动Pro」')
    expect((await f.run('小米全自动智能门锁', 'reply', '客服规则', ''))?.reply).toContain(
      '商品链接',
    )
    expect(f.local).not.toHaveBeenCalled()
  },
)

describe('reviewed product reply tools', () => {
  it.each([
    ['deepseek-flash', 'https://api.deepseek.com/v1', true],
    ['deepseek-v4.1-flash', 'http://127.0.0.1:5132/v1', true],
    ['deepseek-v4.1-flash', 'https://proxy.example/v1/chat/completions', true],
    ['deepseek-v4-flash', 'http://[::1]:5132/v1', true],
    ['another-model', 'http://127.0.0.1:5132/v1', false],
    ['deepseek-v4.1-flash', 'http://proxy.example/v1', false],
    ['deepseek-v4.1-flash', 'https://user@proxy.example/v1', false],
    ['deepseek-v4.1-flash', 'https://proxy.example/v1?route=other', false],
  ])(
    'admits only a supported Flash model on the configured safe endpoint',
    (model, baseUrl, expected) => {
      expect(localProductTools({ provider: 'openai', model, baseUrl })).toBe(expected)
    },
  )
  it('accepts late archival of a captured buyer message and rejects a new message with identical text', () => {
    const known = { from: 'buyer', type: 'text', content: 'M4 多长？', msgId: 'known', ts: 100 }
    expect(unobservedConversationMessages([known], [known])).toEqual([])
    expect(unobservedConversationMessages([known, { ...known, msgId: 'new' }], [known])).toEqual([
      ['buyer', 'text', known.content],
    ])
  })
  it('answers greetings once and reads matched M4 facts only in the tool round', async () => {
    const f = fixture()
    f.local.mockResolvedValueOnce(skuCall()).mockResolvedValueOnce(answer('您好！'))
    expect(await f.run('您好')).toMatchObject({ reply: '您好！' })
    expect(f.local).toHaveBeenCalledTimes(2)
    expect(f.local.mock.calls[0]?.[0].tools?.map((tool) => tool.function.name)).toEqual([
      'get_product_skus',
      'query_products',
    ])
    f.local
      .mockResolvedValueOnce(withSku(call('p4')))
      .mockResolvedValueOnce(answer('M4 螺丝长度 12 mm。', [f.approved.id]))
    expect(await f.run('请问 M4 螺丝规格长度？')).toMatchObject({ reply: 'M4 螺丝长度 12 mm。' })
    const first = f.local.mock.calls[2]?.[0]
    const second = f.local.mock.calls[3]?.[0]
    expect(first?.tool_choice).toBe('auto')
    expect(JSON.stringify(first)).not.toMatch(/p-other|35 mm/)
    expect(second?.tool_choice).toBe('none')
    expect(second?.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'read_product' })
    expect(JSON.stringify(second?.messages.at(-1))).toContain(f.approved.id)
    expect(JSON.stringify(second?.messages.at(-1))).not.toMatch(/M6|未审核|p-other/)
    expect(f.knowledge.citationsCurrent('trace')).toBe(true)
    f.repo.withdraw(f.approved.id, f.approved.revision)
    expect(f.knowledge.citationsCurrent('trace')).toBe(false)
  })

  it('searches the product list by keyword and returns the untruncated full name', async () => {
    const f = fixture()
    const longTitle = '小米智能门锁NFC卡全球版老人儿童出入便携加密安全手机控制'
    const canonical = f.repo.saveCanonical({ title: longTitle, code: '' })
    f.repo.bindProduct({
      storeId: 's',
      canonicalId: canonical.id,
      productId: '994052849469',
      title: longTitle,
    })
    f.local
      .mockResolvedValueOnce(withSku(queryCall({ keyword: '门锁' })))
      .mockResolvedValueOnce(answer('有这款商品。'))
    expect(await f.run('有没有门锁')).toMatchObject({ reply: '有这款商品。', handoff: false })
    const result = JSON.parse(String(f.local.mock.calls[1]?.[0].messages.at(-1)?.content))
    expect(result).toMatchObject({ total: 1, page: 1, page_size: 10, total_pages: 1 })
    expect(result.products).toEqual([
      { product_code: '994052849469', full_name: longTitle, merchant_code: '' },
    ])
    expect(f.local.mock.calls[0]?.[0].messages[0]?.content).toContain('先调用 query_products')
  })

  it('pages through products 10 at a time', async () => {
    const f = fixture()
    for (let index = 1; index <= 11; index++) f.add('s', `page-${index}`, `PAGE${index}`)
    f.local
      .mockResolvedValueOnce(withSku(queryCall({ page: 1 }, 'query_page_1')))
      .mockResolvedValueOnce(queryCall({ page: 2 }, 'query_page_2'))
      .mockResolvedValueOnce(answer('共13件商品。'))
    expect(await f.run('你们店铺卖什么')).toMatchObject({ reply: '共13件商品。' })
    expect(f.local).toHaveBeenCalledTimes(3)
    const first = JSON.parse(String(f.local.mock.calls[1]?.[0].messages.at(-1)?.content))
    expect(first).toMatchObject({ total: 13, page: 1, page_size: 10, total_pages: 2 })
    expect(first.products).toHaveLength(10)
    const second = JSON.parse(String(f.local.mock.calls[2]?.[0].messages.at(-1)?.content))
    expect(second).toMatchObject({ total: 13, page: 2, page_size: 10, total_pages: 2 })
    expect(second.products).toHaveLength(3)
    expect(f.local.mock.calls[2]?.[0].tool_choice).toBe('auto')
  })

  it.each(['local', 'managed'] as const)('保留发货咨询的澄清正文（%s）', async (mode) => {
    const f = fixture()
    if (mode === 'managed') f.switchMode()
    const model = mode === 'managed' ? f.managed : f.local
    const reply = '您是想了解下单后多久发货，还是想查询已下单的发货进度？'
    if (mode === 'managed') model.mockResolvedValueOnce(answer(reply, [], 'clarify'))
    else model.mockResolvedValueOnce(skuCall()).mockResolvedValueOnce(answer(reply, [], 'clarify'))

    expect(await f.run('什么时候发货', 'training')).toMatchObject({ reply, handoff: false })
    expect(model).toHaveBeenCalledTimes(mode === 'managed' ? 1 : 2)
    const request = model.mock.calls[0]?.[0]
    if (!request || !('messages' in request)) throw Error('缺少首轮模型请求')
    expect(request.messages[0]?.content).toContain('查询已下单的发货进度')
    expect(f.repo.listMisses({ storeId: 's' }).total).toBe(0)
  })

  it.each(['按默认数量拍会发几颗？', '如果要16颗，商品说明也列了吗？'])(
    '已确定商品的包装数量必须有商品依据：%s',
    async (question) => {
      const f = fixture()
      f.switchMode()
      f.managed.mockResolvedValueOnce(answer('商品说明没有这一档。'))
      const result = await f.run(question, 'reply', '客服规则', 'p4')
      expect(f.managed.mock.calls[0]?.[0]).toMatchObject({ requires_details: true })
      expect(result).toMatchObject({ handoff: true, reply: '这项商品信息需要人工核实。' })
    },
  )

  it('uses quantities printed on SKU options for selection while keeping default quantity unverified', async () => {
    const f = fixture()
    f.switchMode()
    f.disableManagedTools()
    const { binding } = f.add('s', 'bundle', '螺丝')
    f.repo.saveSource({
      kind: 'platform',
      storeId: 's',
      bindingId: binding.id,
      label: '螺丝',
      text: JSON.stringify({
        ...pddSample.expected,
        productId: 'bundle',
        title: '螺丝',
        detailStatus: 'complete',
        capturedAt: Date.now(),
        sourceUrl: 'https://example.com/bundle',
        merchantCode: '',
        images: [],
        skus: [
          {
            skuId: '1',
            price: '2.00',
            stock: 3,
            merchantCode: '',
            barcode: '',
            specs: [{ name: '规格', value: '全部型号各一颗' }],
          },
        ],
      }),
    })
    expect(
      await f.run('我需要所有型号各一颗，页面有这样的套装吗？', 'training', '规则', 'bundle'),
    ).toBeUndefined()
    expect(await f.run('这个商品默认发几颗？', 'training', '规则', 'bundle')).toMatchObject({
      reply: '这项商品信息需要人工核实。',
    })
  })
  it('旧托管通道的包装数量问答只在有本商品依据时交给原有回复流程', async () => {
    const f = fixture()
    f.switchMode()
    f.disableManagedTools()
    const { binding } = f.add('s', 'package', '硬盘架')
    const question = '这款螺丝默认发几颗？'
    f.publish({
      scope: { kind: 'binding', bindingId: binding.id },
      question: '这款螺丝的材质是什么？',
      answer: '不锈钢。',
    })
    for (const text of ['好的，就要8颗，谢谢', '少了两颗，申请售后']) {
      expect(await f.run(text, 'reply', '客服规则', 'package')).toBeUndefined()
    }
    expect(await f.run(question, 'reply', '客服规则', 'package')).toMatchObject({
      handoff: true,
      reply: '这项商品信息需要人工核实。',
    })
    expect(f.repo.listMisses({ storeId: 's' }).total).toBe(1)
    const variant = f.repo.bindProduct({
      storeId: 's',
      canonicalId: binding.canonicalId,
      productId: 'package',
      skuId: 'red',
      title: '红色款',
    })
    const skuQuestion = '红色款每包几颗？'
    f.publish({
      scope: { kind: 'binding', bindingId: variant.id },
      question: skuQuestion,
      answer: '红色款每包8颗。',
    })
    f.resolveSku.mockImplementation((_store, _product, text) =>
      text.includes('红色款') ? 'red' : '',
    )
    expect(await f.run(skuQuestion, 'reply', '客服规则', 'package')).toBeUndefined()
    f.publish({
      scope: { kind: 'binding', bindingId: binding.id },
      question,
      answer: '默认发4颗。',
    })
    expect(await f.run(question, 'reply', '客服规则', 'package')).toBeUndefined()
    expect(f.managed).not.toHaveBeenCalled()
  })

  it.each(['local', 'managed'] as const)(
    '工具续轮返回本店结构化商品和实际审核状态（%s）',
    async (mode) => {
      const f = fixture()
      if (mode === 'managed') f.switchMode()
      const capturedAt = Date.parse('2026-11-25T00:16:09+08:00')
      const saved = {
        ...pddSample.expected,
        productId: 'p4',
        merchantCode: '',
        images: ['https://img.example/原始图片.jpg'],
        skus: [
          {
            skuId: '1953879926783',
            specs: [{ name: '颜色', value: '单支装' }],
            merchantCode: 'XM-NFCMKQQT',
            barcode: '',
            price: '33.00',
            stock: 678,
          },
          {
            skuId: '1953879926784',
            specs: [{ name: '颜色', value: '两支装' }],
            merchantCode: 'XM-NFCMKQQT2',
            barcode: '',
            price: '60.00',
            stock: 8,
          },
          {
            skuId: '1953880667361',
            specs: [{ name: '颜色', value: '支持所有小米智能门锁型号' }],
            merchantCode: 'XM-NFCMKQQT',
            barcode: '',
            price: '40.00',
            stock: 3,
          },
        ],
        capturedAt,
        sourceUrl: 'https://shop.example/item?private=raw-source-location',
        detailStatus: 'complete',
        detailNote: '本店平台采集说明',
      }
      for (const sku of saved.skus)
        f.repo.bindProduct({
          storeId: 's',
          canonicalId: f.m4.canonical.id,
          productId: 'p4',
          skuId: sku.skuId,
        })
      const other = f.add('other', 'p4', 'M4')
      f.repo.saveSource({
        kind: 'platform',
        storeId: 's',
        bindingId: f.m4.binding.id,
        label: saved.title,
        text: JSON.stringify(saved),
      })
      f.repo.saveSource({
        kind: 'platform',
        storeId: 'other',
        bindingId: other.binding.id,
        label: '他店同编号',
        text: JSON.stringify({ ...saved, title: '他店同编号' }),
      })
      const model = mode === 'managed' ? f.managed : f.local
      model
        .mockResolvedValueOnce(mode === 'managed' ? call('p4') : withSku(call('p4')))
        .mockResolvedValueOnce(answer('12 mm。', [f.approved.id]))
      await f.run('M4 螺丝规格长度？', 'training')

      const request = model.mock.calls[1]?.[0]
      if (!request || !('messages' in request)) throw Error('缺少续轮请求')
      const tool = 'results' in request ? request.results[0] : request.messages.at(-1)
      if (!tool || !('content' in tool) || typeof tool.content !== 'string')
        throw Error('缺少工具结果')
      const structured = JSON.parse(tool.content)
      expect(structured).toMatchObject({
        reference_id: 'prod_p4',
        productId: 'p4',
        title: saved.title,
        category: '基础建材 > 智能门锁/电子锁',
        attributes: { 开锁方式: '感应锁、IC卡锁、感应卡、指纹锁、密码锁' },
        serviceCommitments: { 承诺发货时间: '24小时发货及揽收', 售后承诺: '7天无理由退货' },
        shipping: { defaultFree: true, excludedRegions: ['香港', '澳门', '台湾'] },
        capturedAt: '2026-11-25 00:16',
        isAudited: false,
      })
      expect(structured.skus).toHaveLength(3)
      expect(structured.skus[0]).toEqual({
        skuId: '1953879926783',
        spec: '颜色: 单支装',
        merchantCode: 'XM-NFCMKQQT',
        price: '33.00',
      })
      expect(JSON.stringify(structured)).not.toMatch(
        /他店同编号|raw-source-location|stock|isOnSale|原始图片/,
      )
      const trace = f.trace.mock.calls.find(([event]) => event.round === 2)?.[0]
      expect(trace?.productMaterials).toEqual([
        {
          callId: 'read_product',
          productId: 'p4',
          snapshot: {
            title: saved.title,
            revision: 1,
            body: expect.stringContaining('采集时间：2026/11/25 00:16:09'),
          },
        },
      ])
      const text = JSON.stringify(trace?.productMaterials)
      expect(text).toContain('开锁方式：感应锁、IC卡锁、感应卡、指纹锁、密码锁')
      expect(text).toContain('承诺：7天无理由退货')
      expect(text).toContain('西藏：付费规则：1件内28.00元，每增加1件，加25.00元')
      expect(text).toContain('不配送区域：香港、澳门、台湾')
      expect(text).not.toMatch(/他店同编号|原始图片\.jpg|raw-source-location|345\.67|raw-sku/)
    },
  )

  it('返回平台原始资料并允许静态属性引用，来源变更后阻止发送', async () => {
    const f = fixture()
    const capturedAt = Date.parse('2026-11-27T03:07:47+08:00')
    const saved = {
      ...pddSample.expected,
      productId: 'p4',
      merchantCode: '',
      images: ['https://img.example/原始图片.jpg'],
      skus: [],
      capturedAt,
      sourceUrl: 'https://shop.example/item?private=raw-source-location',
      detailStatus: 'complete',
      detailNote: '',
    }
    f.repo.saveSource({
      kind: 'platform',
      storeId: 's',
      bindingId: f.m4.binding.id,
      label: saved.title,
      text: JSON.stringify(saved),
    })
    f.local
      .mockResolvedValueOnce(withSku(materialCall('p4')))
      .mockResolvedValueOnce(answer('这不是二手商品。', ['mat_p4']))
    expect(await f.run('M4 螺丝是二手吗', 'training')).toMatchObject({
      reply: '这不是二手商品。',
      handoff: false,
    })
    expect(f.local.mock.calls[0]?.[0].tools?.map((tool) => tool.function.name)).toEqual([
      'get_product_skus',
      'query_products',
      'get_product_detail',
      'get_product_material',
    ])
    const tool = f.local.mock.calls[1]?.[0].messages.at(-1)
    if (tool?.role !== 'tool') throw Error('缺少工具结果')
    const structured = JSON.parse(tool.content)
    expect(structured).toMatchObject({
      productId: 'p4',
      reference_id: 'mat_p4',
      isAudited: false,
      status: 'ok',
      采集信息: {
        平台采集: true,
        采集时间: '2026/11/27 03:07:47',
        保存状态: '已保存原始文件',
        来源店铺: '甲（本店）',
      },
      基本信息: {
        商品编号: 'p4',
        商品标题: saved.title,
        商品分类: '基础建材 > 智能门锁/电子锁',
      },
      商品属性: { 开锁方式: ['感应锁', 'IC卡锁', '感应卡', '指纹锁', '密码锁'] },
      商品描述: saved.description,
      服务与承诺: { 是否二手: '非二手', 承诺: '7天无理由退货' },
      配送规则: {
        运费模板: '新疆西藏收费默认模板',
        买家付运费区域: [
          { 区域: '西藏', 付费规则: '1件内28.00元，每增加1件，加25.00元' },
          { 区域: '新疆', 付费规则: '1件内28.00元，每增加1件，加25.00元' },
        ],
        不配送区域: ['香港', '澳门', '台湾'],
      },
    })
    expect(structured.配送规则.包邮配送区域).toContain('北京')
    expect(JSON.stringify(structured)).not.toMatch(/raw-source-location|原始图片|img\.example/)

    const guard = f.captureMaterialGuard.mock.calls[0]?.[1]
    if (!guard) throw Error('缺少原始资料发送复核')
    expect(guard()).toBe('')
    f.repo.saveSource({
      kind: 'platform',
      storeId: 's',
      bindingId: f.m4.binding.id,
      label: saved.title,
      text: JSON.stringify({
        ...saved,
        title: saved.title + ' 新版本',
        capturedAt: capturedAt + 1000,
      }),
    })
    expect(guard()).toBe('商品原始资料已更新，请重新生成回复')
  })

  it('整件返回资料有当前来源审核覆盖时接受商品 reference_id，来源撤回后禁止发送', async () => {
    const f = fixture()
    const raw = f.repo.saveSource({
      kind: 'platform',
      storeId: 's',
      bindingId: f.m4.binding.id,
      label: 'M4 螺丝',
      text: JSON.stringify({
        productId: 'p4',
        title: 'M4 螺丝',
        merchantCode: '',
        description: '',
        attributes: [],
        images: [],
        skus: [],
        capturedAt: f.now(),
        sourceUrl: 'https://shop.example/p4',
        detailStatus: 'complete',
      }),
    })
    const reviewed = f.publish({
      scope: { kind: 'binding', bindingId: f.m4.binding.id },
      question: 'M4 螺丝规格',
      answer: 'M4 螺丝',
      sourceRefs: [{ sourceId: raw.id, revision: raw.revision }],
    })
    f.local
      .mockResolvedValueOnce(withSku(call('p4')))
      .mockResolvedValueOnce(answer('M4 螺丝。', ['prod_p4']))
    expect(await f.run('M4 螺丝规格')).toMatchObject({ reply: 'M4 螺丝。', handoff: false })
    const tool = f.local.mock.calls[1]?.[0].messages.at(-1)
    if (tool?.role !== 'tool') throw Error('缺少工具结果')
    expect(JSON.parse(tool.content)).toMatchObject({ reference_id: 'prod_p4', isAudited: true })
    expect(f.knowledge.citationsCurrent('trace')).toBe(true)
    f.repo.withdraw(reviewed.id, reviewed.revision)
    expect(f.knowledge.citationsCurrent('trace')).toBe(false)
  })

  it('未经整件审核的商品引用不能替代审核证据，商品服务承诺仍需查询', async () => {
    const f = fixture()
    f.local
      .mockResolvedValueOnce(withSku(call('p4')))
      .mockResolvedValueOnce(answer('M4 螺丝长12mm。', ['prod_p4']))
    expect(await f.run('M4 螺丝规格', 'training')).toMatchObject({ handoff: true })
    f.local.mockResolvedValueOnce(skuCall()).mockResolvedValueOnce(answer('24小时发货。'))
    expect(await f.run('BOLT-4什么时候发货', 'training')).toMatchObject({ handoff: true })
  })

  it('keeps approved specifications available when the model over-requests price and stock', async () => {
    const f = fixture()
    f.repo.bindProduct({
      storeId: 's',
      canonicalId: f.m4.canonical.id,
      productId: 'p4',
      skuId: 'M4-12',
    })
    f.local
      .mockResolvedValueOnce(withSku(call('p4', ['fact', 'price', 'stock'])))
      .mockResolvedValueOnce(answer('M4 螺丝长度 12 mm。', [f.approved.id]))
    expect(await f.run('M4 螺丝规格长度')).toMatchObject({
      reply: 'M4 螺丝长度 12 mm。',
      handoff: false,
    })
    const result = f.local.mock.calls[1]?.[0].messages.at(-1)
    if (result?.role !== 'tool') throw new Error('Expected the product tool result')
    expect(JSON.parse(result.content)).toMatchObject({
      productId: 'p4',
      reference_id: 'prod_p4',
      evidence: [{ id: f.approved.id, field: 'fact' }],
    })
    expect(f.repo.listMisses({ storeId: 's' }).total).toBe(0)
  })

  it('requires a SKU for a price question even when the model only requests specifications', async () => {
    const f = fixture()
    f.repo.bindProduct({
      storeId: 's',
      canonicalId: f.m4.canonical.id,
      productId: 'p4',
      skuId: 'M4-12',
    })
    f.local
      .mockResolvedValueOnce(withSku(call('p4')))
      .mockResolvedValueOnce(answer('需要人工核实', [], 'manual'))
    expect(await f.run('M4 螺丝多少钱')).toMatchObject({
      reply: expect.stringContaining('所需规格'),
      handoff: false,
    })
    const result = f.local.mock.calls[1]?.[0].messages.at(-1)
    if (result?.role !== 'tool') throw new Error('Expected the product tool result')
    expect(JSON.parse(result.content)).toMatchObject({ status: 'clarify', isAudited: false })
    expect(f.repo.listMisses({ storeId: 's' }).total).toBe(0)
  })

  it('treats missing approved evidence for a matched product as a knowledge gap', async () => {
    const f = fixture()
    f.repo.withdraw(f.approved.id, f.approved.revision)
    f.local
      .mockResolvedValueOnce(withSku(call('p4')))
      .mockResolvedValueOnce(answer('请提供具体商品编号', [], 'clarify'))
    expect(await f.run('M4 螺丝规格长度')).toMatchObject({
      reply: '这项商品信息需要人工核实。',
      handoff: true,
    })
    expect(f.repo.listMisses({ storeId: 's' }).items).toMatchObject([{ productId: 'p4', count: 1 }])
  })

  it('rejects unknown or cross-shop calls and a superseding message before continuation', async () => {
    const f = fixture()
    f.local.mockResolvedValueOnce(withSku(call('p-other')))
    await expect(f.run('M4 螺丝规格长度')).rejects.toMatchObject({
      code: 'ai_product_invalid_tool_call',
    })
    expect(f.local).toHaveBeenCalledTimes(1)
    f.local.mockImplementationOnce(async () => {
      f.newMessage()
      return call('p4')
    })
    await expect(f.run('M4 螺丝规格长度')).rejects.toMatchObject({ code: 'queued_canceled' })
    expect(f.local).toHaveBeenCalledTimes(2)
    expect(f.repo.listMisses({ storeId: 's' }).total).toBe(0)
  })

  it('clarifies duplicate codes and tracks an uncovered buyer question once across both rounds', async () => {
    const f = fixture()
    f.add('s', 'different', 'M8', 'BOLT-4')
    f.local
      .mockResolvedValueOnce(skuCall())
      .mockResolvedValueOnce(answer('请提供具体型号', [], 'clarify'))
    expect(await f.run('BOLT-4 规格是什么')).toMatchObject({
      reply: expect.stringContaining('具体商品'),
      handoff: false,
    })
    expect(f.local.mock.calls[0]?.[0].tools?.map((tool) => tool.function.name)).toEqual([
      'get_product_skus',
      'query_products',
    ])
    f.local
      .mockResolvedValueOnce(withSku(call('p4')))
      .mockResolvedValueOnce(answer('需要人工核实', [], 'manual'))
    expect(await f.run('M4 螺丝适配 SU7 吗？')).toMatchObject({ handoff: true })
    const misses = f.repo.listMisses({ storeId: 's' })
    expect(misses.total).toBe(1)
    expect(misses.items[0]).toMatchObject({ productId: 'p4', count: 1 })
    f.local
      .mockResolvedValueOnce(withSku(call('p4')))
      .mockResolvedValueOnce(answer('需要人工核实', [], 'manual'))
    await f.run('M4 螺丝适配 SU7 吗？', 'training')
    expect(f.repo.listMisses({ storeId: 's' }).items[0]?.count).toBe(1)
  })

  it('uses only an approved same-SKU snapshot and enforces its capture expiry', () => {
    const f = fixture()
    const sku = f.repo.bindProduct({
      storeId: 's',
      productId: 'p4',
      canonicalId: f.m4.canonical.id,
      skuId: 'M4-12',
    })
    const source = f.repo.saveSource({
      kind: 'platform',
      storeId: 's',
      bindingId: sku.id,
      label: '平台动态快照',
      text: JSON.stringify({
        productId: 'p4',
        skuId: sku.skuId,
        capturedAt: f.now(),
        stock: 8,
        price: '3.50',
      }),
    })
    const stock = f.publish({
      scope: { kind: 'binding', bindingId: sku.id },
      question: '库存',
      answer: '库存 8 件',
      field: 'stock',
      sourceRefs: [{ sourceId: source.id, revision: source.revision }],
      expiresAt: f.now() + 3_600_000,
    })
    const retrieval = createProductRetrieval(f.repo, f.now)
    const query = {
      storeId: 's',
      productId: 'p4',
      skuId: sku.skuId,
      fields: ['stock'] as 'stock'[],
      question: '还有库存吗',
      tokenBudget: 500,
    }
    expect(retrieval.detail({ ...query, skuId: '' }).out.status).toBe('clarify')
    expect(retrieval.detail(query).out.evidence[0]).toMatchObject({
      id: stock.id,
      answer: expect.stringContaining('8 件'),
    })
    expect(retrieval.detail({ ...query, fields: ['price'] }).out.evidence).toEqual([])
    f.advance(3_600_000)
    expect(retrieval.detail(query).out.status).toBe('expired')
  })

  it('rejects oversized protected conversation without charging or recording a miss', async () => {
    const f = fixture()
    await expect(f.run('M4 规格', 'reply', ' x'.repeat(17_000))).rejects.toMatchObject({
      code: 'context_compression_failed',
    })
    expect(f.local).not.toHaveBeenCalled()
    expect(f.repo.listMisses({ storeId: 's' }).total).toBe(0)
  })

  it('uses the same managed request ID and cancels a rejected continuation', async () => {
    const f = fixture()
    f.switchMode()
    f.managed
      .mockResolvedValueOnce(call('p4'))
      .mockResolvedValueOnce(answer('M4 螺丝长度 12 mm。', [f.approved.id]))
    await f.run('M4 螺丝规格长度')
    const first = f.managed.mock.calls[0]?.[0]
    const finish = f.managed.mock.calls[1]?.[0]
    expect(first?.stage).toBe('start')
    expect(finish).toMatchObject({ stage: 'finish', client_request_id: first?.client_request_id })
    expect(f.local).not.toHaveBeenCalled()
    f.managed.mockResolvedValueOnce(call('p-other')).mockResolvedValueOnce({ status: 'closed' })
    await expect(f.run('M4 螺丝规格长度')).rejects.toMatchObject({
      code: 'ai_product_invalid_tool_call',
    })
    expect(f.managed.mock.calls.at(-1)?.[0].stage).toBe('cancel')
  })

  it('uses a live, cited SKU stock result and ignores duplicate merchant codes', async () => {
    const f = fixture()
    bindStockVariants(f)
    f.enableStock()
    f.local
      .mockResolvedValueOnce(withSku(stockCall('p4', { sku_id: 'sku-single' })))
      .mockImplementationOnce(async (wire) => {
        const result = wire.messages.at(-1)
        expect(result?.role).toBe('tool')
        const live = JSON.parse(String(result?.content)) as { reference_id: string }
        return answer('暂时没货', [live.reference_id])
      })
    const result = await f.run('M4 螺丝单支装有库存吗')
    expect(f.liveStock).toHaveBeenCalledWith({
      storeId: 's',
      productId: 'p4',
      skuId: 'sku-single',
    })
    expect(result).toMatchObject({ handoff: false, productReply: true })
    expect(result?.reply).toMatch(/单支装.*缺货/u)
    expect(result?.reply).not.toContain('0 件')
    expect(f.captureStockGuard).toHaveBeenCalledOnce()
    expect(f.local.mock.calls[1]?.[0].messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'tool', tool_call_id: 'read_stock' }),
      ]),
    )
  })

  it.each(['M4 螺丝现在有库存吗', '这件还有吗？测试732', '你好，请问这件还在吗？'])(
    '没有库存接口时，%s 要求人工核实',
    async (question) => {
      const f = fixture()
      f.disableStock()
      const result = await f.run(question)
      expect(result).toMatchObject({
        reply: expect.stringContaining('人工核实'),
        handoff: true,
        productReply: true,
      })
      expect(f.local).not.toHaveBeenCalled()
      expect(f.repo.listMisses({ storeId: 's' }).items).toEqual(
        expect.arrayContaining([expect.objectContaining({ reason: 'live-stock-unavailable' })]),
      )
    },
  )

  it('lists exact SKU options instead of guessing when the buyer does not name a variant', async () => {
    const f = fixture()
    bindStockVariants(f)
    f.enableStock()
    f.local
      .mockResolvedValueOnce(withSku(stockCall('p4')))
      .mockResolvedValueOnce(answer('请选择规格', [], 'clarify'))
    const result = await f.run('M4 螺丝有货吗')
    expect(result).toMatchObject({ handoff: false })
    expect(result?.reply).toContain('包装：单支装')
    expect(result?.reply).toContain('包装：双支装')
    expect(f.liveStock).toHaveBeenCalledWith({ storeId: 's', productId: 'p4' })
  })

  it('lets the managed continue stage finish with a clarification and does not call finish again', async () => {
    const f = fixture()
    bindStockVariants(f)
    f.switchMode()
    f.enableStock()
    f.managed
      .mockResolvedValueOnce(stockCall('p4'))
      .mockResolvedValueOnce(answer('请确认单支装还是双支装。', [], 'clarify'))

    const result = await f.run('M4 螺丝有货吗')
    expect(result).toMatchObject({ handoff: false })
    expect(result?.reply).toContain('包装：单支装')
    expect(f.managed.mock.calls.map(([payload]) => payload.stage)).toEqual(['start', 'continue'])
    const continuation = f.managed.mock.calls[1]?.[0]
    if (continuation?.stage !== 'continue') throw new Error('Expected a managed continue stage')
    expect(continuation.results[0]?.tool_call_id).toBe('read_stock')
  })

  it('uses a third model round to select one live SKU before querying its stock', async () => {
    const f = fixture()
    bindStockVariants(f)
    f.enableStock()
    f.local
      .mockResolvedValueOnce(withSku(stockCall('p4')))
      .mockResolvedValueOnce(stockCall('p4', { sku_id: 'sku-single' }, 'select_single'))
      .mockImplementationOnce(async (wire) => {
        const result = wire.messages.at(-1)
        if (result?.role !== 'tool') throw new Error('Expected live stock tool result')
        const parsed = JSON.parse(result.content) as { reference_id?: string }
        return answer('单支装缺货。', parsed.reference_id ? [parsed.reference_id] : [])
      })

    expect(await f.run('M4 螺丝单支装有货吗')).toMatchObject({
      reply: expect.stringContaining('缺货'),
      handoff: false,
    })
    expect(f.local).toHaveBeenCalledTimes(3)
    expect(f.liveStock.mock.calls.map(([input]) => input.skuId ?? '')).toEqual(['', 'sku-single'])
    expect(f.local.mock.calls[1]?.[0].tool_choice).toBe('auto')
    expect(f.local.mock.calls[1]?.[0].messages.slice(-1)).toEqual([
      expect.objectContaining({ role: 'tool', tool_call_id: 'read_stock' }),
    ])
    expect(f.local.mock.calls[2]?.[0].tool_choice).toBe('none')
  })

  it('回推提示后仍不调用SKU规格工具时拒绝正文并转人工', async () => {
    const f = fixture()
    f.local
      .mockResolvedValueOnce(answer('M4 螺丝长度 12 mm。', [f.approved.id]))
      .mockResolvedValueOnce(answer('M4 螺丝长度 12 mm。', [f.approved.id]))
    expect(await f.run('M4 螺丝规格长度')).toMatchObject({
      reply: '这项商品信息需要人工核实。',
      handoff: true,
    })
    expect(f.local).toHaveBeenCalledTimes(2)
    const retry = f.local.mock.calls[1]?.[0]
    expect(retry?.messages.at(-1)).toMatchObject({
      role: 'user',
      content: expect.stringContaining('get_product_skus'),
    })
    const errors = f.trace.mock.calls.map(([event]) => event).filter((event) => event.error)
    expect(errors.at(-1)?.error).toBe('ai_product_invalid_answer（sku_tool_missing）')
  })
})

it('acknowledges an explicit human request without claiming a completed transfer in training', async () => {
  const f = fixture()
  expect(await f.run('人工', 'training', '客服规则', 'p4')).toMatchObject({
    reply: '收到，您需要人工客服。',
    handoff: false,
  })
  expect(await f.run('转人工客服', 'reply', '客服规则', 'p4')).toMatchObject({ handoff: true })
})
