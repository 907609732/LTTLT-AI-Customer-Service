import { z } from 'zod'
import { modelMessagesSchema } from './context-compression'

export const productFields = ['fact', 'price', 'stock'] as const
const productDetailFields = ['fact', 'price'] as const
export const productCode = z.string().min(1).max(200)
const callId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
export const productArguments = z
  .object({
    product_code: productCode,
    fields: z.array(z.enum(productFields)).min(1).max(3),
  })
  .strict()
export const productStockArguments = z
  .object({
    product_code: productCode,
    sku_id: productCode.optional(),
    specification: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.sku_id && value.specification)
      context.addIssue({ code: 'custom', message: 'sku_id 与 specification 不能同时传入' })
  })
export const productMaterialArguments = z.object({ product_code: productCode }).strict()
export const productQueryArguments = z
  .object({
    keyword: z.string().trim().max(200).optional(),
    page: z.number().int().min(1).max(10000).optional(),
  })
  .strict()
/** 无参数：每次回复必调一次，取本店商品与SKU规格对照。 */
export const productSkuArguments = z.object({}).strict()
const detailToolCall = z.object({
  id: callId,
  type: z.literal('function'),
  function: z.object({ name: z.literal('get_product_detail'), arguments: z.string().max(2048) }),
})
const stockToolCall = z.object({
  id: callId,
  type: z.literal('function'),
  function: z.object({ name: z.literal('get_product_stock'), arguments: z.string().max(2048) }),
})
const materialToolCall = z.object({
  id: callId,
  type: z.literal('function'),
  function: z.object({ name: z.literal('get_product_material'), arguments: z.string().max(2048) }),
})
const queryToolCall = z.object({
  id: callId,
  type: z.literal('function'),
  function: z.object({ name: z.literal('query_products'), arguments: z.string().max(2048) }),
})
const skuToolCall = z.object({
  id: callId,
  type: z.literal('function'),
  function: z.object({ name: z.literal('get_product_skus'), arguments: z.string().max(2048) }),
})
const toolCall = z.union([
  detailToolCall,
  stockToolCall,
  materialToolCall,
  queryToolCall,
  skuToolCall,
])
export type ProductToolCall = z.infer<typeof toolCall>

/** 商品快照允许旧资料缺字段。null 表示未核对，审核结果由当前有效证据计算。 */
export const productDetailResultSchema = z
  .object({
    reference_id: z.string().min(1).max(205),
    productId: productCode,
    title: z.string().max(500),
    category: z.string().max(4200).nullable(),
    attributes: z.record(z.string(), z.string()),
    serviceCommitments: z.record(z.string(), z.string()),
    shipping: z
      .object({
        templateName: z.string().nullable(),
        defaultFree: z.boolean().nullable(),
        freeRegions: z.array(z.string()).nullable(),
        paidRules: z.array(z.string()).nullable(),
        excludedRegions: z.array(z.string()).nullable(),
      })
      .nullable(),
    skus: z.array(
      z.object({
        skuId: z.string(),
        spec: z.string(),
        merchantCode: z.string(),
        price: z.string().nullable(),
      }),
    ),
    capturedAt: z.string().nullable(),
    isAudited: z.boolean(),
    // 审核问答和图片说明继续携带，供既有商品及缺少平台快照的历史资料使用。
    evidence: z
      .array(
        z.object({
          id: productCode,
          field: z.enum(['fact', 'price', 'stock']),
          question: z.string().optional(),
          answer: z.string(),
        }),
      )
      .max(20)
      .optional(),
    status: z.enum(['clarify', 'missing', 'expired']).optional(),
  })
  .strict()
export type ProductDetailResult = z.infer<typeof productDetailResultSchema>

/**
 * 平台原始资料（未经审核）只读结果。字段名与知识库“原始资料”一致；
 * null 表示该区未采集，不能当成“明确为空”或已核对。
 */
export const productMaterialResultSchema = z
  .object({
    productId: productCode,
    reference_id: z.string().min(1).max(205).optional(),
    sourceRevision: z.number().int().positive().optional(),
    capturedAt: z.number().int().nonnegative().nullable().optional(),
    isAudited: z.literal(false),
    status: z.enum(['ok', 'missing']),
    error: z.string().max(1000).optional(),
    采集信息: z
      .object({
        平台采集: z.boolean(),
        采集时间: z.string().max(40).nullable(),
        保存状态: z.string().max(200),
        来源店铺: z.string().max(300).nullable(),
      })
      .strict()
      .optional(),
    基本信息: z
      .object({
        商品编号: z.string().max(200).nullable(),
        商品标题: z.string().max(500).nullable(),
        商品分类: z.string().max(4200).nullable(),
      })
      .strict()
      .optional(),
    商品属性: z
      .record(z.string(), z.array(z.string().max(1000)))
      .nullable()
      .optional(),
    商品描述: z.string().max(20000).nullable().optional(),
    服务与承诺: z.record(z.string(), z.string().max(2000)).nullable().optional(),
    配送规则: z
      .object({
        运费模板: z.string().max(500).nullable(),
        包邮配送区域: z.array(z.string().max(100)).nullable(),
        买家付运费区域: z
          .array(z.object({ 区域: z.string().max(4000), 付费规则: z.string().max(4000) }).strict())
          .nullable(),
        不配送区域: z.array(z.string().max(100)).nullable(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()
export type ProductMaterialResult = z.infer<typeof productMaterialResultSchema>

export const productTool = {
  type: 'function',
  function: {
    name: 'get_product_detail',
    description:
      '优先读取候选商品当前已审核的商品知识库整理结果knowledge；没有正式知识库时查询商品属性、配送、SKU及采集价格和审核问答。价格须有同SKU审核依据，实时库存使用 get_product_stock',
    parameters: {
      type: 'object',
      properties: {
        product_code: { type: 'string' },
        fields: { type: 'array', items: { type: 'string', enum: productDetailFields } },
      },
      required: ['product_code', 'fields'],
      additionalProperties: false,
    },
  },
}
export const productStockTool = {
  type: 'function',
  function: {
    name: 'get_product_stock',
    description: '实时核对候选商品指定规格的拼多多库存；未知规格时仅返回本商品规格选项',
    parameters: {
      type: 'object',
      properties: {
        product_code: { type: 'string' },
        sku_id: { type: 'string' },
        specification: { type: 'string' },
      },
      required: ['product_code'],
      additionalProperties: false,
    },
  },
}
export const productMaterialTool = {
  type: 'function',
  function: {
    name: 'get_product_material',
    description:
      '读取候选商品在本店平台采集的原始资料（采集信息、基本信息、商品属性、商品描述、服务与承诺、配送规则）；原始资料未经审核，价格和实时库存仍须用 get_product_detail / get_product_stock 核实',
    parameters: {
      type: 'object',
      properties: { product_code: { type: 'string' } },
      required: ['product_code'],
      additionalProperties: false,
    },
  },
}
export const productQueryTool = {
  type: 'function',
  function: {
    name: 'query_products',
    description:
      '查询本店商品列表或按关键词搜索商品。每次固定返回10个商品为一页，并返回商品总数、总页数、当前页码。full_name是商品完整名称，展示时必须原样使用该完整名称，不得截断或编造。',
    parameters: {
      type: 'object',
      properties: {
        keyword: {
          type: 'string',
          description:
            '可选。商品搜索关键词，用于按商品名称搜索；未提供或为空时按页码列出全部商品。',
        },
        page: { type: 'integer', minimum: 1, default: 1, description: '页码，从1开始。' },
      },
      required: [],
      additionalProperties: false,
    },
  },
}
export const productSkuTool = {
  type: 'function',
  function: {
    name: 'get_product_skus',
    description:
      '返回本店全部商品及各自SKU规格对照：[{title, sku:[{skuId, spec}]}]。每次回复必须先调用本工具获取SKU规格信息；只含标题与规格，不含价格、库存或审核事实。',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
}
export const productToolResult = z
  .object({
    tool_call_id: callId,
    content: z.string().min(1).max(16384),
  })
  .strict()
export type ProductToolResult = z.infer<typeof productToolResult>
const requestId = z.string().uuid()
const messages = modelMessagesSchema
  .max(60)
  .refine((rows) => rows.length > 0 && rows.every((row) => typeof row.content === 'string'))
export const productRequestSchema = z.discriminatedUnion('stage', [
  z
    .object({
      stage: z.literal('start'),
      client_request_id: requestId,
      messages,
      product_codes: z.array(productCode).max(5),
      requires_details: z.boolean(),
    })
    .strict(),
  z
    .object({
      stage: z.literal('continue'),
      client_request_id: requestId,
      messages,
      results: z.array(productToolResult).min(1).max(1),
    })
    .strict(),
  z
    .object({
      stage: z.literal('finish'),
      client_request_id: requestId,
      messages,
      results: z.array(productToolResult).min(1).max(2),
    })
    .strict(),
  z.object({ stage: z.literal('cancel'), client_request_id: requestId }).strict(),
])
export type ProductRequest = z.infer<typeof productRequestSchema>
const choice = z.object({
  finish_reason: z.string(),
  message: z.object({
    content: z.string().nullish(),
    tool_calls: z.array(toolCall).max(2).optional(),
  }),
})
export const productCompletion = z.object({ choices: z.tuple([choice]) })
export const productAnswer = z
  .object({
    reply: z.string().trim().min(1).max(2000),
    outcome: z.enum(['reply', 'clarify', 'manual']),
    references: z.array(z.string().max(205)).max(20),
  })
  .strict()

export const productReplyError = (code: string) => Object.assign(new Error(code), { code })
