import { z } from 'zod'

/**
 * 整件商品训练的只读资料投影：把已采集的多份平台来源（静态资料、服务与配送、
 * 单图说明、SKU 动态价格）合并成一份可核对的训练输入 JSON。
 * 只读取已有来源文本，不发模型、不落库；缺失字段保持空数组/空串/null，不补造。
 */
const pairSchema = z.object({ name: z.string(), value: z.string() }).passthrough()
const skuSchema = z
  .object({
    skuId: z.string(),
    specs: z.array(pairSchema).optional(),
    merchantCode: z.string().optional(),
    barcode: z.string().optional(),
  })
  .passthrough()
const shippingSchema = z
  .object({
    templateName: z.string().nullable().optional(),
    freeRegions: z.array(z.string()).nullable().optional(),
    paidRules: z
      .array(z.object({ regions: z.array(z.string()), ruleText: z.string() }).passthrough())
      .nullable()
      .optional(),
    excludedRegions: z.array(z.string()).nullable().optional(),
  })
  .passthrough()
const staticSchema = z
  .object({
    productId: z.string(),
    title: z.string(),
    merchantCode: z.string().optional(),
    description: z.string().optional(),
    attributes: z.array(pairSchema).optional(),
    categoryPath: z.array(z.string()).optional(),
    skus: z.array(skuSchema).optional(),
  })
  .passthrough()
const servicesSchema = z
  .object({
    serviceCommitments: z.array(pairSchema).optional(),
    shipping: shippingSchema.nullable().optional(),
  })
  .passthrough()
const imageSchema = z
  .object({
    image: z
      .object({
        group: z.string().optional(),
        position: z.number().optional(),
        skuId: z.string().optional(),
        image_path: z.string().nullable().optional(),
        description: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough()
const dynamicSchema = z.object({ skuId: z.string(), price: z.string().optional() }).passthrough()
const captureSchema = z.object({ detailNote: z.string().optional() }).passthrough()

const PLACEHOLDER = '暂未进行AI训练'

/**
 * 整件商品训练的固定提示词。界面预览与主进程请求共用同一份文本，
 * 保证展示给用户的内容与实际发给模型的内容一致。
 */
export const PRODUCT_TRAINING_PROMPT = `你是一名资深电商 AI 客服知识库架构师。请根据我提供的【商品 JSON 数据】（含基础属性、服务承诺、运费模板、SKU 列表、轮播图/详情图/SKU图文字说明及补充说明），将其提炼并编写为一份可直接用于 AI 客服检索与回复的《商品客服知识库（实战版）》。

### 核心编写原则
1. **100% 忠于原始数据**：所有型号、尺寸、材质、价格、发货时效、运费规则、标配清单必须严格提取自 JSON，严禁凭空编造未提及的参数、兼容型号或安装步骤。
2. **结构化便于检索**：规格选型区必须逐条列出全部 SKU，明确 SKU ID、适配范围与核心结构特征，方便 AI 客服精准匹配、防止发错货。
3. **实战化客服话术**：FAQ 回复需自然、简洁、口语化（如称呼“亲”），直击买家最常问的选型、通用性、配件、尺寸、发货与退换问题。
4. **主动排雷与风控意识**：
   - 自动排查数据中的风险点或矛盾点（例如：属性写“无品牌”但图片宣称“原装/品牌”、涉及切割/改装/专业安装但缺少教程、部分 SKU 名称高度相似容易拍错等）。
   - 将高风险场景写入【客服红线与转人工触发条件】，明确“严禁行为”和“安全转人工话术”。
   - 将缺失、模糊或存在口径冲突的信息，汇总到【商家待补充核实清单】。

### 严格按以下格式与六个板块输出（保留分隔线，不要输出多余开场白或解释）：

==================================================
{商品简称} 客服知识库（实战版）
==================================================

【一、商品核心档案】
- 商品名称：{提炼清晰的商品全称及包含的主要类型}
- 商品 ID：{productId}
- {核心属性1}：{提炼自 attributes / 图文}
- {核心属性2}：{材质、工艺、等级等}
- 标配清单：{提炼自图文/说明，如无明确标注则写“以实际规格为准”并在第六部分提醒核实}
- 发货与售后：{提炼自 serviceCommitments}
- 运费规则：{精简汇总 shipping 中的包邮区、收费区规则、不发货区}

--------------------------------------------------

【二、规格与选型对照表（核心检索区）】
选型总原则：{一句话总结防拍错核心原则}

1. 规格：{spec}
  - SKU ID：{skuId}
  - 参考价格：{price}元
  - 适配范围/对象：{提取适配型号或适用场景}
  - 结构特征/要点：{提取尺寸、接口、版本差异等关键识别点}
（按此格式完整列出全部 SKU，不可遗漏）

--------------------------------------------------

【三、核心卖点与实用参数】
- {卖点/参数标题}：{提炼自 attributes、carousel、detail 的客观事实与实用参数，去掉空洞营销词}
（列出 3~6 条）

--------------------------------------------------

【四、高频问答（FAQ 实战话术）】
（结合商品特性，编写 5~8 组买家最高频的 Q&A，覆盖选型指导、是否通用、配件清单、尺寸/使用注意、发货售后等）

Q：{买家常见提问}
A：{可直接发送给买家的标准客服话术}

--------------------------------------------------

【五、客服红线与转人工触发条件】
（列出 3~5 个易引发客诉、违规或 AI 易产生幻觉的高危场景）

1. 触发场景：{如：品牌/正品口径、复杂安装指导、改装后退换纠纷等}
  - 严禁行为：{明确禁止 AI 做的事}
  - 安全话术：{温和且合规的转人工话术}（转人工）

--------------------------------------------------

【六、商家待补充核实清单（内部专用，不对外回复）】
（列出 3~5 条发现的数据缺口、口径矛盾或建议商家补充的资料，如品牌话术、质保期、易混 SKU 区分、安装视频等）
1. {问题分类}：{具体问题描述与建议}

### 待处理的商品 JSON 如下：
`

/** 调用方从原始资料视图投影出的最小来源；removed/updatedAt 只用于挑选当前版本。 */
export interface ProductTrainingSource {
  json: string
  removed: boolean
  updatedAt: number
}

/**
 * 已审核的图片训练说明：imagePath → 描述。
 * 说明单独存在知识条目（entries）里，不写回原始图片来源，因此训练输入需要显式合并。
 */
export type ProductTrainingDescriptions = Record<string, string>

export interface ProductTrainingInput {
  productId: string
  title: string
  merchantCode: string
  description: string
  attributes: { name: string; value: string }[]
  categoryPath: string[]
  serviceCommitments: { name: string; value: string }[]
  shipping: {
    templateName: string | null
    freeRegions: string[] | null
    paidRules: { regions: string[]; ruleText: string }[] | null
    excludedRegions: string[] | null
  } | null
  carousel: { image: string; text: string }[]
  detail: { image: string; text: string }[]
  sku: { skuId: string; image: string; spec: string; price: string; text: string }[]
  notes: string
}

type ParsedSource = ProductTrainingSource & { obj: Record<string, unknown> }
type Shipping = z.infer<typeof shippingSchema>

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** 占位或空描述不进入训练文本，避免把「暂未进行AI训练」当成图片说明。 */
function descriptionText(value: string | undefined): string {
  const text = value?.trim() ?? ''
  return text && text !== PLACEHOLDER ? text : ''
}

function normalizeShipping(shipping: Shipping | null | undefined) {
  if (!shipping) return null
  return {
    templateName: shipping.templateName ?? null,
    freeRegions: shipping.freeRegions ?? null,
    paidRules: shipping.paidRules ?? null,
    excludedRegions: shipping.excludedRegions ?? null,
  }
}

/**
 * 从多份平台来源构建训练输入 JSON 字符串；没有可用的静态资料时返回 null，
 * 由界面明确提示「暂无可用原始资料」，而不是显示空壳 JSON。
 */
export function buildProductTrainingInput(
  sources: ProductTrainingSource[],
  descriptions: ProductTrainingDescriptions = {},
): string | null {
  // 当前版本优先（未移除在前），同一资料按更新时间取最新，历史版本仅在缺少当前版本时兜底。
  const parsed: ParsedSource[] = sources
    .flatMap((source) => {
      const obj = parseObject(source.json)
      return obj ? [{ ...source, obj }] : []
    })
    .sort((a, b) => Number(a.removed) - Number(b.removed) || b.updatedAt - a.updatedAt)

  let staticData: z.infer<typeof staticSchema> | null = null
  let services: z.infer<typeof servicesSchema> | null = null
  let notes = ''
  const imageMap = new Map<string, NonNullable<z.infer<typeof imageSchema>['image']>>()
  const prices = new Map<string, string>()

  for (const item of parsed) {
    if ('image' in item.obj) {
      const parsedImage = imageSchema.safeParse(item.obj)
      if (parsedImage.success) {
        const image = parsedImage.data.image
        const key = `${image.group ?? ''}:${image.skuId ?? ''}:${image.position ?? 0}`
        if (!imageMap.has(key)) imageMap.set(key, image)
      }
      continue
    }
    if ('serviceCommitments' in item.obj || 'shipping' in item.obj) {
      if (!services) {
        const parsedServices = servicesSchema.safeParse(item.obj)
        if (parsedServices.success) services = parsedServices.data
      }
      continue
    }
    if ('skuId' in item.obj && 'price' in item.obj) {
      const parsedDynamic = dynamicSchema.safeParse(item.obj)
      if (parsedDynamic.success && !prices.has(parsedDynamic.data.skuId))
        prices.set(parsedDynamic.data.skuId, parsedDynamic.data.price ?? '')
      continue
    }
    if ('title' in item.obj && 'productId' in item.obj) {
      if (!staticData) {
        const parsedStatic = staticSchema.safeParse(item.obj)
        if (parsedStatic.success) staticData = parsedStatic.data
      }
      continue
    }
    if ('detailNote' in item.obj) {
      const parsedCapture = captureSchema.safeParse(item.obj)
      if (parsedCapture.success && !notes) notes = parsedCapture.data.detailNote ?? ''
    }
  }

  if (!staticData) return null

  const images = [...imageMap.values()]
  // 优先用数据库里已审核的图片说明补全 text；来源自带的 description 作为兜底。
  const textFor = (imagePath: string | null | undefined, fallback: string | undefined) =>
    descriptionText(imagePath ? descriptions[imagePath] : undefined) || descriptionText(fallback)
  const groupImages = (group: string) =>
    images
      .flatMap((image) =>
        image.group === group && image.image_path
          ? [
              {
                image: image.image_path,
                position: image.position ?? 0,
                skuId: image.skuId ?? '',
                text: textFor(image.image_path, image.description),
              },
            ]
          : [],
      )
      .sort((a, b) => a.position - b.position)

  const carousel = groupImages('carousel').map(({ image, text }) => ({ image, text }))
  const detail = groupImages('detail').map(({ image, text }) => ({ image, text }))

  const skuImages = images.filter((image) => image.group === 'sku' && image.image_path)
  const skuSource = staticData.skus?.length
    ? staticData.skus.map((sku) => ({
        skuId: sku.skuId,
        specs: sku.specs ?? [],
      }))
    : [...new Set(skuImages.flatMap((image) => (image.skuId ? [image.skuId] : [])))].map(
        (skuId) => ({ skuId, specs: [] as { name: string; value: string }[] }),
      )
  const sku = skuSource.map((row) => {
    const match = skuImages.find((image) => image.skuId === row.skuId && image.image_path)
    const spec = row.specs
      .map((item) => item.value.trim())
      .filter(Boolean)
      .join('/')
    return {
      skuId: row.skuId,
      image: match?.image_path ?? '',
      spec,
      price: prices.get(row.skuId) ?? '',
      text: textFor(match?.image_path, match?.description),
    }
  })

  const input: ProductTrainingInput = {
    productId: staticData.productId,
    title: staticData.title,
    merchantCode: staticData.merchantCode ?? '',
    description: staticData.description ?? '',
    attributes: staticData.attributes ?? [],
    categoryPath: staticData.categoryPath ?? [],
    serviceCommitments: services?.serviceCommitments ?? [],
    shipping: normalizeShipping(services?.shipping),
    carousel,
    detail,
    sku,
    notes,
  }
  return JSON.stringify(input, null, 2)
}
