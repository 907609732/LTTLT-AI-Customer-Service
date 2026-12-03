import MiniSearch from 'minisearch'
import { z } from 'zod'
import { estimateContextTokens } from '../context-compression'
import type { KnowledgeCitation } from '../../src/shared/contracts/knowledge'
import {
  PRODUCT_MATERIAL_TRACE_LIMIT,
  type ProductMaterialTrace,
} from '../../src/shared/contracts/review'
import { productRawView, type RawCoverage } from '../../src/shared/knowledge/product-raw-material'
import type { KnowledgeRepository } from './repository'
import { tokenizeKnowledge } from './resolver'
import { collectorMaterialLabels } from './collector-materials'
import { productArguments } from '../product-reply-protocol'
import { readPlatformProductSnapshot } from '../knowledge-platform-products'

type ProductArgs = z.infer<typeof productArguments>
type CatalogRow = ReturnType<KnowledgeRepository['replyProducts']>[number]
export interface ProductEvidence {
  id: string
  field: 'fact' | 'price' | 'stock'
  question?: string
  answer: string
}
export interface ProductDetails {
  product_code: string
  sku_id?: string
  status: 'found' | 'clarify' | 'missing' | 'expired' | 'budget'
  evidence: ProductEvidence[]
}
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim()
const rawCoverageLabel: Record<Exclude<RawCoverage, null>, string> = {
  captured: '已取得',
  empty: '明确为空',
  unavailable: '未取得',
}
const materialTime = (at: number | null) =>
  at === null
    ? '未采集'
    : new Date(at).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
const numbers = /[a-z]+\d[\da-z.-]*|\d+(?:\.\d+)?\s*(?:mm|cm|kg|毫米|厘米|公斤)|\d{4,}/giu
const tokens = (value: string) =>
  new Set(
    normalize(value)
      .match(numbers)
      ?.map((v) => v.replace(/\s+/g, '')) ?? [],
  )
function containsCode(question: string, code: string) {
  const escaped = normalize(code).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    !!escaped &&
    new RegExp(`(?<![a-z0-9_-])${escaped}(?![a-z0-9_-])`, 'iu').test(normalize(question))
  )
}
const snapshot = z.object({
  productId: z.string(),
  skuId: z.string(),
  price: z.string().optional(),
  stock: z.number().int().nonnegative().nullable().optional(),
  capturedAt: z.number().int().positive(),
})
const safeSnapshot = (value: string) => {
  try {
    return snapshot.safeParse(JSON.parse(value)).data
  } catch {
    return undefined
  }
}
/** 审核文本中的金额或数量必须独立成值，避免把 33 当成 133 的依据。 */
export function hasReviewedNumber(answer: string, value: string, field: 'price' | 'stock') {
  const unit = field === 'price' ? '(元|块|人民币)' : '(件|个|把|套|盒|支|只|库存|$)'
  const label = field === 'price' ? '(价格|拼单价|¥|￥)' : '(库存|余量|剩余)'
  const escaped = value.replace('.', '\\.')
  return new RegExp(
    `(?<![\\d.])${escaped}(?![\\d.])\\s*${unit}|${label}\\s*[:：为是]?\\s*${escaped}(?![\\d.])`,
    'u',
  ).test(answer)
}
export function requestedDynamicFields(question: string) {
  const fields: ('price' | 'stock')[] = []
  if (
    /价格|多少[钱元块]|多少钱|价钱|报价|单价|拼单价|什么价|贵吗|到手价|券后价|活动价|几块钱|便宜|\d+(?:\.\d+)?\s*(?:元|块钱)/i.test(
      question,
    )
  )
    fields.push('price')
  if (
    /库存|有货|缺货|现货|剩几|剩余|多少件|是否在售/i.test(question) ||
    /(?:这|那)(?:一)?(?:件|款|个|套|台|本|条|双|把|张|支|宝贝|商品|东西)(?:商品|宝贝)?[，,、：:\s]*(?:现在)?还(?:有|在)(?:吗|么|没有|不在|[？?])|(?:^|[，,。！？!?\s])(?:现在)?还(?:有|在售)吗(?:$|[，,。！？!?～~\s])/u.test(
      question,
    )
  )
    fields.push('stock')
  return fields
}
/** The cache contains a light per-store catalog only. Replies resolve approved evidence on demand. */
export function createProductRetrieval(repo: KnowledgeRepository, clock = Date.now) {
  const catalogs = new Map<
    string,
    { revision: number; rows: CatalogRow[]; search: MiniSearch<CatalogRow> }
  >()
  function catalog(storeId: string) {
    const cached = catalogs.get(storeId)
    if (cached?.revision === repo.revision) return cached
    const rows = repo.replyProducts(storeId)
    const search = new MiniSearch<CatalogRow>({
      idField: 'id',
      fields: ['title', 'productId', 'code', 'merchantCode'],
      tokenize: tokenizeKnowledge,
    })
    search.addAll(rows)
    const current = { revision: repo.revision, rows, search }
    catalogs.set(storeId, current)
    return current
  }
  return {
    /** 日志使用原始文字区投影，来源仅限实际调用的当前店铺根商品。读取失败不影响工具证据。 */
    material(storeId: string, productId: string): ProductMaterialTrace['snapshot'] {
      try {
        const binding = repo.replyBinding(storeId, productId, '')
        const raw = binding && readPlatformProductSnapshot(repo, storeId, binding.id, productId)
        if (!raw) return null
        const view = productRawView(raw.source, { includeJson: false })
        if (!view) return null
        const groups = view.groups.map(({ title, coverage, reason, fields }) =>
          [
            coverage ? `${title} · ${rawCoverageLabel[coverage]}` : title,
            reason,
            ...fields.map(
              ({ label, value }) => `${label}：${value === null ? '未采集' : value || '明确为空'}`,
            ),
            fields.length ? '' : coverage === 'empty' ? '明确为空' : '未采集',
          ]
            .filter(Boolean)
            .join('\n'),
        )
        const body = [
          `采集时间：${materialTime(view.capturedAt)}`,
          `更新时间：${materialTime(view.updatedAt)}`,
          ...(view.detailStatus === 'partial' ? ['采集状态：部分采集'] : []),
          '原始文件：已保存原始文件',
          ...(view.notes.length ? ['', ...view.notes] : []),
          '',
          groups.join('\n\n'),
        ].join('\n')
        const clipped = '\n[原始资料超出日志上限，已截断]'
        return {
          title: raw.detail.title,
          revision: view.revision,
          body:
            body.length > PRODUCT_MATERIAL_TRACE_LIMIT
              ? body.slice(0, PRODUCT_MATERIAL_TRACE_LIMIT - clipped.length) + clipped
              : body,
        }
      } catch {
        return null
      }
    },
    candidates(storeId: string, question: string, productId = '', goodsTitle = '') {
      const { rows, search } = catalog(storeId)
      const exact = rows.filter((row) => containsCode(question, row.productId))
      const codes = rows.filter((row) => containsCode(question, row.merchantCode || row.code))
      const title = rows.filter(
        (row) => goodsTitle && normalize(row.title) === normalize(goodsTitle),
      )
      const required = tokens(question)
      const hits = new Map(
        search
          .search(question, { combineWith: 'OR', boost: { code: 4, title: 2 } })
          .map((row) => [row.id, row.score]),
      )
      const explicitModels = new Set(rows.flatMap((row) => [...tokens(row.title + ' ' + row.code)]))
      const namedModels = [...required].filter((token) => explicitModels.has(token))
      const eligible = rows.filter(
        (row) =>
          row.productId === productId ||
          exact.includes(row) ||
          codes.includes(row) ||
          title.includes(row) ||
          (hits.has(row.id) &&
            (!namedModels.length ||
              namedModels.some((model) => tokens(row.title + ' ' + row.code).has(model)))),
      )
      const score = (row: CatalogRow) =>
        (row.productId === productId ? 400000 : 0) +
        (exact.includes(row) ? 200000 : 0) +
        (codes.includes(row) ? 100000 : 0) +
        (title.includes(row) ? 50000 : 0) +
        namedModels.filter((model) => tokens(row.title + ' ' + row.code).has(model)).length * 1000 +
        (hits.get(row.id) ?? 0)
      const duplicate =
        !exact.length &&
        !productId &&
        codes.some((row) =>
          rows.some(
            (other) =>
              other.id !== row.id &&
              normalize(other.merchantCode || other.code) ===
                normalize(row.merchantCode || row.code),
          ),
        )
      const selected = eligible
        .sort((a, b) => score(b) - score(a) || a.productId.localeCompare(b.productId))
        .slice(0, 5)
      return {
        ambiguous: duplicate,
        selected: selected.map((row) => {
          const citation = repo
            .resolveKnowledge(
              { storeId, productId: row.productId, query: question, limit: 3, maxCharacters: 1200 },
              { productOnly: true },
            )
            .citations.find(
              (item) =>
                item.field === 'fact' &&
                item.answer.length <= 120 &&
                repo.validateCitations([item]).valid,
            )
          return {
            row,
            card: {
              product_code: row.productId,
              title: row.title.slice(0, 150),
              merchant_code: row.merchantCode,
              ...(citation && { specification: citation.answer }),
            },
            citation,
          }
        }),
      }
    },
    /** 商品列表工具：固定10个一页；full_name 必须保持数据库完整标题，不能在此截断。 */
    query(storeId: string, input: { keyword?: string; page?: number }) {
      const { rows } = catalog(storeId)
      const keyword = normalize(input.keyword ?? '')
      const matched = keyword
        ? rows.filter(
            (row) =>
              normalize(row.title).includes(keyword) ||
              normalize(row.productId).includes(keyword) ||
              normalize(row.code).includes(keyword) ||
              normalize(row.merchantCode).includes(keyword),
          )
        : rows
      const pageSize = 10
      const total = matched.length
      const totalPages = Math.ceil(total / pageSize)
      const page = input.page ?? 1
      const products = matched.slice((page - 1) * pageSize, page * pageSize).map((row) => ({
        product_code: row.productId,
        full_name: row.title.trim() || row.productId,
        merchant_code: row.merchantCode,
      }))
      return {
        total,
        page,
        page_size: pageSize,
        total_pages: totalPages,
        ...(keyword && { keyword: input.keyword?.trim() }),
        products,
      }
    },
    detail(input: {
      storeId: string
      productId: string
      skuId: string
      question: string
      fields: ProductArgs['fields']
      tokenBudget: number
    }) {
      const { storeId, productId, skuId, question, fields, tokenBudget } = input
      const sku =
        skuId && skuId !== '__unresolved__' ? repo.replyBinding(storeId, productId, skuId) : null
      const out: ProductDetails = {
        product_code: productId,
        ...(sku && { sku_id: sku.skuId }),
        status: 'missing',
        evidence: [],
      }
      const references: KnowledgeCitation[] = []
      const dynamic = fields.filter((field) => field !== 'fact')
      if (dynamic.length && !sku) {
        out.status = repo.replyHasSku(storeId, productId) ? 'clarify' : 'missing'
        return { out, references }
      }
      const resolution = repo.resolveKnowledge(
        {
          storeId,
          productId,
          skuId: sku?.skuId ?? '',
          query: question,
          limit: 20,
          maxCharacters: 25000,
        },
        { productOnly: true },
      )
      if (resolution.productStatus !== 'matched') return { out, references }
      let omitted = resolution.omitted > 0
      function append(evidence: ProductEvidence, citation: KnowledgeCitation) {
        const next = { ...out, evidence: [...out.evidence, evidence] }
        if (
          estimateContextTokens([{ role: 'user', content: JSON.stringify(next) }]) > tokenBudget
        ) {
          omitted = true
          return
        }
        out.evidence.push(evidence)
        references.push(citation)
      }
      const valid = (citation: KnowledgeCitation) => repo.validateCitations([citation]).valid
      const explicitSpecs = [...tokens(question)].filter((value) =>
        /^[a-z]+\d|\d(?:mm|cm|kg|毫米|厘米|公斤)$/iu.test(value),
      )
      if (fields.includes('fact'))
        for (const citation of resolution.citations.filter((item) => {
          if (item.field !== 'fact' || !valid(item)) return false
          if (sku && item.scope.kind === 'binding' && item.scope.bindingId === sku.id) return true
          const mentions = tokens(item.question + ' ' + item.answer)
          return explicitSpecs.every((spec) => mentions.has(spec))
        }))
          append(
            {
              id: citation.entryId,
              field: 'fact',
              question: citation.question,
              answer: citation.answer,
            },
            citation,
          )
      let expired = resolution.expiredFields.some(
        (field) => field === 'activity' || dynamic.some((requested) => requested === field),
      )
      if (dynamic.length && sku) {
        // The snapshot is compared locally to the approved SKU answer. Only its approved value is projected.
        const all = repo.resolveKnowledge(
          { storeId, productId, skuId: sku.skuId, query: '', limit: 50, maxCharacters: 60000 },
          { productOnly: true },
        )
        expired ||= all.expiredFields.some(
          (field) => field === 'activity' || dynamic.some((requested) => requested === field),
        )
        omitted ||= all.omitted > 0
        for (const field of dynamic) {
          for (const citation of all.citations) {
            if (
              citation.scope.kind !== 'binding' ||
              citation.scope.bindingId !== sku.id ||
              (citation.field !== field && citation.field !== 'activity') ||
              citation.expiresAt === null ||
              !valid(citation)
            )
              continue
            const source = citation.sourceRefs
              .map((ref) => repo.getSource(ref.sourceId))
              .find(
                (item) =>
                  !!item &&
                  !item.removed &&
                  item.storeId === storeId &&
                  item.bindingId === sku.id &&
                  item.label === collectorMaterialLabels.dynamic &&
                  repo.getMetadata(`cleared-source:${item.id}`) !== '1',
              )
            const data = source && safeSnapshot(source.text)
            if (
              !data ||
              data.productId !== productId ||
              data.skuId !== sku.skuId ||
              data.capturedAt > clock()
            )
              continue
            const currentExpiry = Math.min(
              citation.expiresAt,
              data.capturedAt + repo.getSettings().dynamicTtlMinutes * 60_000,
            )
            if (currentExpiry <= clock()) {
              expired = true
              continue
            }
            const value = data[field]
            if (
              value == null ||
              !/^\d+(?:\.\d+)?$/.test(String(value)) ||
              !hasReviewedNumber(citation.answer, String(value), field)
            )
              continue
            const at = new Intl.DateTimeFormat('zh-CN', {
              timeZone: 'Asia/Shanghai',
              dateStyle: 'short',
              timeStyle: 'short',
            }).format(data.capturedAt)
            append(
              {
                id: citation.entryId,
                field,
                answer: `SKU ${sku.skuId} ${at}（北京时间）快照${field === 'price' ? '拼单价' : '库存'}为 ${value}${field === 'price' ? ' 元' : ' 件'}`,
              },
              { ...citation, expiresAt: currentExpiry },
            )
            break
          }
        }
      }
      out.status =
        (fields.includes('fact') && !out.evidence.some((item) => item.field === 'fact')) ||
        dynamic.some((field) => !out.evidence.some((item) => item.field === field))
          ? omitted
            ? 'budget'
            : expired
              ? 'expired'
              : 'missing'
          : 'found'
      return { out, references }
    },
  }
}
