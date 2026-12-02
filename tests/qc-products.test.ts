import { expect, it, vi } from 'vitest'
import { buildQcProductIndex, qcConversationProduct } from '../src/modules/quality/qc-products'
import { modelTraceSchema } from '../src/shared/contracts/review'

vi.mock('@/modules/shops', () => ({ useProductService: vi.fn() }))
it('按店铺、买家和本段对话时间关联商品，优先保留发送时的商品信息', () => {
  const trace = modelTraceSchema.parse({
    id: 'trace',
    at: 110,
    storeId: 'a',
    storeName: '',
    uid: 'u',
    buyerName: '',
    model: '',
    messages: '',
    thread: '',
    reply: '',
    error: '',
    product: { productId: 'i', title: '当前商品' },
  })
  const index = buildQcProductIndex({
    traces: [
      trace,
      { ...trace, at: 500, product: { productId: 'later', title: '之后的商品' } },
      {
        ...trace,
        at: 115,
        purpose: 'compression',
        product: { productId: 'summary', title: '摘要' },
      },
    ],
    replies: [],
  })
  const turns = [
    { from: 'buyer', content: '咨询商品', ts: 100 },
    { from: 'seller', content: '您好', ts: 120 },
  ]
  expect(qcConversationProduct(index, 'a', 'u', turns)?.productId).toBe('i')
  expect(qcConversationProduct(index, 'a', 'other', turns)).toBeNull()
  expect(qcConversationProduct(index, 'other', 'u', turns)).toBeNull()
  expect(
    qcConversationProduct(index, 'a', 'u', [
      ...turns,
      {
        from: 'seller',
        content: '',
        ts: 130,
        qcEvidence: {
          traceId: 'archived',
          citations: [],
          product: { productId: 'saved', title: '已存' },
        },
      },
    ])?.productId,
  ).toBe('saved')
})
