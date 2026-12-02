import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { SIM_PLATFORM_ID } from '../../src/shared/contracts/simulation'
import type { KnowledgeJob } from '../../src/shared/contracts/knowledge'
import type { KnowledgeRepository } from '../knowledge'
import { createKnowledgeImporter } from '../knowledge/imports'
import { exportKnowledge } from '../knowledge/export'

/**
 * 源码 GM 的“模拟新店”验收夹具。
 *
 * 边界：
 * - 创建出来的店铺实际平台始终是 `sim-local`，这里的 pdd/xianyu 等只是验收元数据，
 *   不写入登录态、不伪造认证、不改变真实店铺；
 * - 知识写入复用现有 importer/仓库事务与导出函数，GM 不另建知识存储；
 * - 只有元数据登记的模拟店允许 seed/verify/export，真实店铺明确拒绝；
 * - 元数据只保存在本机 dataDir，读取时过滤未知字段，不记录凭据或买家正文。
 */

export const DEVELOPER_ONBOARDING_PLATFORMS = [
  { id: 'pdd-web', label: '拼多多' },
  { id: 'xianyu', label: '闲鱼' },
  { id: 'doudian-web', label: '抖店' },
  { id: 'kuaishou', label: '快手' },
] as const

interface FixtureEntry {
  question: string
  answer: string
  keywords?: string[]
  skuId?: string
  field?: 'fact' | 'price' | 'stock' | 'activity'
  expiresAt?: number | null
}

interface FixtureProduct {
  productId: string
  title: string
  skuId?: string
}

interface DeveloperFixture {
  id: string
  label: string
  fileName: string
  products: FixtureProduct[]
  entries: { productIds: string[]; entries: FixtureEntry[] }[]
}

export const DEVELOPER_ONBOARDING_FIXTURES: DeveloperFixture[] = [
  {
    id: 'normal',
    label: '普通商品',
    fileName: '源码GM-普通商品.json',
    products: [{ productId: 'SIM-CUP-001', title: '陶瓷马克杯' }],
    entries: [
      {
        productIds: ['SIM-CUP-001'],
        entries: [
          {
            question: '这个杯子可以放微波炉吗？',
            answer: '可以，杯身无金属装饰，建议中低火加热并避免骤冷骤热。',
            keywords: ['微波炉', '加热'],
          },
          {
            question: '容量和材质是什么？',
            answer: '容量约 350ml，陶瓷杯身，杯口经过圆润处理。',
            keywords: ['容量', '材质'],
          },
        ],
      },
      {
        productIds: [],
        entries: [
          {
            question: '可以开发票吗？',
            answer: '支持开具电子普通发票，下单后联系客服登记抬头。',
            keywords: ['发票'],
          },
        ],
      },
    ],
  },
  {
    id: 'multi-sku',
    label: '多SKU/问答',
    fileName: '源码GM-多SKU问答.json',
    products: [
      { productId: 'SIM-TSHIRT-001', title: '纯棉短袖T恤' },
      { productId: 'SIM-TSHIRT-001', title: '纯棉短袖T恤', skuId: 'BLACK-M' },
      { productId: 'SIM-TSHIRT-001', title: '纯棉短袖T恤', skuId: 'BLACK-L' },
      { productId: 'SIM-TSHIRT-001', title: '纯棉短袖T恤', skuId: 'WHITE-M' },
    ],
    entries: [
      {
        productIds: ['SIM-TSHIRT-001'],
        entries: [
          {
            question: '面料会缩水吗？',
            answer: '100% 纯棉，首次清洗建议冷水手洗或轻柔机洗，平铺晾干。',
            keywords: ['缩水', '清洗'],
          },
        ],
      },
      {
        productIds: ['SIM-TSHIRT-001'],
        entries: [
          {
            question: '黑色 M 码还有货吗？',
            answer: '黑色 M 码为独立 SKU，库存以商品页实时显示为准。',
            keywords: ['黑色', 'M码', '库存'],
            skuId: 'BLACK-M',
            field: 'stock',
          },
          {
            question: '白色 M 码什么时候补货？',
            answer: '白色 M 码补货时间以页面公告为准，可先收藏商品。',
            keywords: ['白色', '补货'],
            skuId: 'WHITE-M',
            field: 'stock',
          },
          {
            question: '黑色 L 码肩宽多少？',
            answer: '黑色 L 码肩宽约 46cm，手工测量存在 1-2cm 误差。',
            keywords: ['肩宽', 'L码'],
            skuId: 'BLACK-L',
          },
        ],
      },
      {
        productIds: [],
        entries: [
          {
            question: '多件一起买可以合并发货吗？',
            answer: '同一订单内商品默认合并发出；不同订单需分别处理。',
            keywords: ['合并发货'],
          },
        ],
      },
    ],
  },
  {
    id: 'edge',
    label: '特殊字符/无图',
    fileName: '源码GM-特殊字符.json',
    products: [{ productId: 'SIM-EDGE-001', title: '【样品】“引号”/换行 & = 商品' }],
    entries: [
      {
        productIds: ['SIM-EDGE-001'],
        entries: [
          {
            question: '=发货时间？',
            answer: '48 小时内发货；\n“节假日”可能顺延，请以订单页为准。',
            keywords: ['=发货', '节假日'],
          },
          {
            question: '+价格包含运费吗？',
            answer: '页面价不含偏远地区运费；具体以结算页显示为准。',
            keywords: ['+价格', '运费'],
          },
        ],
      },
      {
        productIds: [],
        entries: [
          {
            question: '@客服 在吗？特殊符号测试',
            answer: '在的，这是一条包含 & < > “引号”和换行的本机样例回答。',
            keywords: ['特殊符号', '客服'],
          },
        ],
      },
    ],
  },
]

export interface DeveloperOnboardingMetadata {
  storeId: string
  storeName: string
  /** 用户选择的模拟平台，只用于验收标签；真实平台仍是 sim-local。 */
  platform: string
  fixture: string
  createdAt: number
  seededAt: number
  lastJobId: string
}

interface MetadataFile {
  version: 1
  stores: Record<string, DeveloperOnboardingMetadata>
}

export interface DeveloperOnboardingList {
  platforms: { id: string; label: string }[]
  fixtures: { id: string; label: string }[]
  stores: DeveloperOnboardingMetadata[]
}

export interface DeveloperOnboardingSeedResult {
  jobId: string
  status: KnowledgeJob['status']
  imported: number
  skipped: number
  message: string
}

export interface DeveloperOnboardingVerifyResult {
  ok: boolean
  count: number
  expected: number
  missing: string[]
  message: string
}

export interface DeveloperOnboardingExportResult {
  file: string
  bytes: number
  count: number
  message: string
}

export interface DeveloperOnboardingOptions {
  directory: string
  repository: KnowledgeRepository
  assertActive(): void
  getStore(storeId: string): { id: string; platform: string; storeName?: string } | undefined
  createStore(storeName: string): Promise<string>
  changed(): void
  /** 测试可指定临时导出目录；生产源码固定在本机数据目录下。 */
  exportDirectory?: string
  now?: () => number
}

const MAX_STORES = 100
const META_FILE = 'developer-onboarding.json'
const EXPORT_DIR = 'developer-onboarding-exports'
const WAIT_TIMEOUT_MS = 10000
const platform = (id: string) => DEVELOPER_ONBOARDING_PLATFORMS.find((row) => row.id === id)
const fixture = (id: string) => DEVELOPER_ONBOARDING_FIXTURES.find((row) => row.id === id)
const cleanName = (value: unknown) =>
  String(value ?? '')
    .replace(/\p{Cc}/gu, '')
    .trim()
    .slice(0, 120)

function parseMetadata(raw: unknown): Record<string, DeveloperOnboardingMetadata> {
  const value = raw as { version?: unknown; stores?: unknown }
  if (value?.version !== 1 || !value.stores || typeof value.stores !== 'object') return {}
  const rows: Record<string, DeveloperOnboardingMetadata> = {}
  for (const [storeId, item] of Object.entries(value.stores).slice(0, MAX_STORES)) {
    const row = item as Partial<DeveloperOnboardingMetadata>
    if (
      !storeId ||
      storeId.length > 64 ||
      typeof row.platform !== 'string' ||
      !platform(row.platform) ||
      typeof row.fixture !== 'string' ||
      !fixture(row.fixture)
    )
      continue
    rows[storeId] = {
      storeId,
      storeName: cleanName(row.storeName) || storeId,
      platform: row.platform,
      fixture: row.fixture,
      createdAt: Number.isSafeInteger(row.createdAt) ? Number(row.createdAt) : 0,
      seededAt: Number.isSafeInteger(row.seededAt) ? Number(row.seededAt) : 0,
      lastJobId: typeof row.lastJobId === 'string' ? row.lastJobId.slice(0, 64) : '',
    }
  }
  return rows
}

function fixtureFile(value: DeveloperFixture) {
  return Buffer.from(JSON.stringify(value.entries), 'utf8')
}

export function createDeveloperOnboarding(options: DeveloperOnboardingOptions) {
  const file = path.join(options.directory, META_FILE)
  const now = options.now ?? Date.now
  let stores = new Map<string, DeveloperOnboardingMetadata>()
  try {
    stores = new Map(Object.entries(parseMetadata(JSON.parse(fs.readFileSync(file, 'utf8')))))
  } catch {
    // 首次运行或损坏文件都视为无登记；不据此认定任何真实店铺可被测试。
    stores = new Map()
  }
  function persist() {
    const payload: MetadataFile = {
      version: 1,
      stores: Object.fromEntries([...stores.entries()].slice(-MAX_STORES)),
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const temp = `${file}.${randomUUID()}.tmp`
    fs.writeFileSync(temp, JSON.stringify(payload, null, 2), 'utf8')
    fs.renameSync(temp, file)
  }
  function existing(storeId: string) {
    const store = options.getStore(storeId)
    return store?.platform === SIM_PLATFORM_ID ? store : undefined
  }
  function testStore(storeId: string | undefined): DeveloperOnboardingMetadata {
    options.assertActive()
    if (!storeId) throw new Error('请先选择 GM 创建的模拟店铺')
    const store = existing(storeId)
    if (!store)
      throw new Error('拒绝：onboarding 只接受 GM 创建的 sim-local 模拟店铺，真实店铺不参与测试')
    const meta = stores.get(storeId)
    if (!meta) throw new Error('拒绝：该店铺不是 onboarding 创建的模拟验收店')
    return meta
  }
  function list(): DeveloperOnboardingList {
    options.assertActive()
    for (const storeId of [...stores.keys()]) if (!existing(storeId)) stores.delete(storeId)
    return {
      platforms: DEVELOPER_ONBOARDING_PLATFORMS.map((row) => ({ ...row })),
      fixtures: DEVELOPER_ONBOARDING_FIXTURES.map((row) => ({ id: row.id, label: row.label })),
      stores: [...stores.values()].sort((a, b) => b.createdAt - a.createdAt),
    }
  }
  function bindProducts(storeId: string, value: DeveloperFixture) {
    const canonical = new Map<string, string>()
    for (const product of value.products) {
      const skuId = product.skuId ?? ''
      const current = options.repository
        .listBindings()
        .find(
          (b) => b.storeId === storeId && b.productId === product.productId && b.skuId === skuId,
        )
      if (current) continue
      let canonicalId = canonical.get(product.productId)
      if (!canonicalId) {
        const root = options.repository
          .listBindings()
          .find((b) => b.storeId === storeId && b.productId === product.productId && !b.skuId)
        canonicalId =
          root?.canonicalId ??
          options.repository.saveCanonical({ title: product.title || product.productId }).id
        canonical.set(product.productId, canonicalId)
      }
      options.repository.bindProduct({
        canonicalId,
        storeId,
        productId: product.productId,
        skuId,
        title: product.title,
      })
    }
  }
  function sample(storeId: string) {
    const meta = testStore(storeId)
    const value = fixture(meta.fixture)
    if (!value) throw new Error('样例定义已变化，请重新创建模拟店')
    // 固定商品先按现有仓储绑定，意图 JSON 才能在正常预览里映射到本店商品。
    bindProducts(storeId, value)
    return {
      meta,
      value,
      files: [{ name: value.fileName, bytes: fixtureFile(value) }],
    }
  }
  /** 只返回本店固定样例文件；调用方仍走现有 importer/预览/导入存储，不另建知识库。 */
  function sources(storeId: string) {
    const current = sample(storeId)
    return {
      platform: current.meta.platform,
      fixture: current.meta.fixture,
      label: current.value.label,
      files: current.files,
    }
  }
  async function waitJob(jobId: string) {
    const deadline = now() + WAIT_TIMEOUT_MS
    for (;;) {
      options.assertActive()
      const job = options.repository.getJob(jobId)
      if (!job) throw new Error('导入任务不存在，请重新 seed')
      if (!['queued', 'running'].includes(job.status)) return job
      if (now() > deadline) throw new Error('导入任务仍在执行；请稍后运行 onboarding verify')
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
  }
  async function seed(storeId: string): Promise<DeveloperOnboardingSeedResult> {
    const current = sample(storeId)
    const { meta } = current
    const importer = createKnowledgeImporter({
      repository: options.repository,
      assertActive: options.assertActive,
      assertStore: (id) => {
        const store = existing(id)
        if (!store) throw new Error('拒绝：样例只能写入 sim-local 模拟店铺')
      },
      changed: options.changed,
    })
    try {
      const sourceIds = importer.registerFiles(storeId, current.files)
      const preview = await importer.preview(storeId, sourceIds, [])
      const applied = importer.apply(preview.previewId, storeId)
      const job = await waitJob(applied.jobId)
      if (job.status !== 'succeeded')
        throw new Error(`样例导入未成功：${job.status}${job.error ? `；${job.error}` : ''}`)
      const skipped =
        job.checkpoint && typeof job.checkpoint.skipped === 'number' ? job.checkpoint.skipped : 0
      meta.seededAt = now()
      meta.lastJobId = job.id
      persist()
      return {
        jobId: job.id,
        status: job.status,
        imported: Math.max(0, job.progress.completed - skipped),
        skipped,
        message: skipped ? `${skipped} 条样例已存在并跳过` : '样例已写入未审核草稿',
      }
    } finally {
      importer.dispose()
    }
  }
  function verify(storeId: string): DeveloperOnboardingVerifyResult {
    const meta = testStore(storeId)
    const value = fixture(meta.fixture)
    if (!value) throw new Error('样例定义已变化，请重新创建模拟店')
    const output = exportKnowledge(options.repository, { storeId, format: 'json' })
    const rows = JSON.parse(output.text) as { entries?: { question?: unknown }[] }[]
    const questions = rows.flatMap((row) =>
      (row.entries ?? []).flatMap((entry) =>
        typeof entry.question === 'string' ? [entry.question] : [],
      ),
    )
    const expected = value.entries.flatMap((pack) => pack.entries.map((entry) => entry.question))
    const missing = expected.filter((question) => !questions.includes(question))
    return {
      ok: !missing.length && output.count >= expected.length,
      count: output.count,
      expected: expected.length,
      missing,
      message: missing.length
        ? `缺少 ${missing.length} 条样例问答，请先运行 onboarding seed`
        : '样例问答与店铺导出一致；内容仍是未审核草稿，不代表已发布或已用于接待。',
    }
  }
  function exportStore(storeId: string, format: 'csv' | 'json'): DeveloperOnboardingExportResult {
    const meta = testStore(storeId)
    if (format !== 'csv' && format !== 'json') throw new Error('导出格式只支持 csv 或 json')
    const output = exportKnowledge(options.repository, { storeId, format })
    const directory = options.exportDirectory ?? path.join(options.directory, EXPORT_DIR)
    fs.mkdirSync(directory, { recursive: true })
    const safeFixture = meta.fixture.replace(/[^a-z0-9-]/gi, '')
    const target = path.join(
      directory,
      `knowledge-${safeFixture}-${storeId}-${now()}-${randomUUID().slice(0, 8)}.${format}`,
    )
    fs.writeFileSync(target, output.text, 'utf8')
    const bytes = fs.statSync(target).size
    return {
      file: target,
      bytes,
      count: output.count,
      message: output.message,
    }
  }
  async function create(platformId: string, fixtureId: string) {
    options.assertActive()
    const selected = platform(platformId)
    const sample = fixture(fixtureId)
    if (!selected) throw new Error(`不支持的模拟平台：${platformId}`)
    if (!sample) throw new Error(`不支持的样例：${fixtureId}`)
    const same = [...stores.values()].filter(
      (row) => row.platform === platformId && row.fixture === fixtureId,
    ).length
    const storeName = cleanName(
      `模拟验收·${selected.label}·${sample.label}${same ? ` #${same + 1}` : ''}`,
    )
    const storeId = await options.createStore(storeName)
    options.assertActive()
    const store = existing(storeId)
    if (!store) throw new Error('模拟店铺创建后未出现在工作区，请刷新后重试')
    const meta: DeveloperOnboardingMetadata = {
      storeId,
      storeName,
      platform: platformId,
      fixture: fixtureId,
      createdAt: now(),
      seededAt: 0,
      lastJobId: '',
    }
    stores.set(storeId, meta)
    persist()
    return meta
  }
  function forget(storeId: string) {
    if (!stores.delete(storeId)) return
    try {
      persist()
    } catch {
      // 店铺已被厂商移除；元数据写入失败不能阻断正常移除流程。
    }
  }
  function describe(storeId: string) {
    const meta = stores.get(storeId)
    return meta && existing(storeId)
      ? { platform: meta.platform, fixture: meta.fixture }
      : undefined
  }
  return { list, create, seed, verify, export: exportStore, sources, forget, describe }
}
export type DeveloperOnboarding = ReturnType<typeof createDeveloperOnboarding>
