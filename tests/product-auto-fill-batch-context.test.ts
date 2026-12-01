// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { productKnowledgeHash, productSourceValue } from '../electron/knowledge/product-pack'
import {
  buildProductAutoFillContext,
  buildProductAutoFillContexts,
} from '../electron/knowledge/product-auto-fill'
import { productHumanQuestionSchema } from '../src/shared/contracts/product-human-review'
import type { KnowledgeSource } from '../src/shared/contracts/knowledge'
import type { ProductInputFact } from '../src/shared/contracts/product-knowledge'

const cleanup: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose())
})

/** 临时三库和像素夹具只验证来源门与调用次数；没有模型请求或真实商品语义结论。 */
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'product-auto-fill-batch-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'batch-context-test' })
  cleanup.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '批量上下文隔离商品' })
  const root = repo.bindProduct({ canonicalId: canonical.id, storeId: 'shop', productId: 'p' })
  repo.bindProduct({ canonicalId: canonical.id, storeId: 'shop', productId: 'p', skuId: 'red' })
  const raw = {
    productId: 'p',
    title: '批量上下文隔离商品',
    description: '仅支持M1，安装前断电。',
    price: 20,
    stock: 3,
    skus: [{ skuId: 'red', specs: [{ name: '颜色', value: '红色' }] }],
  }
  const source = repo.saveSource({
    kind: 'platform',
    storeId: 'shop',
    bindingId: root.id,
    label: '平台静态资料',
    text: JSON.stringify(raw),
  })
  const sourceFact = (
    id: string,
    path: (string | number)[],
    skuIds: string[] = [],
  ): ProductInputFact => ({
    id,
    kind: skuIds.length ? 'sku' : 'static',
    skuIds,
    anchors: [],
    protected: false,
    text: id === 'description' ? raw.description : id === 'title' ? raw.title : '颜色=红色',
    evidence: [
      {
        kind: 'source',
        sourceId: source.id,
        revision: source.revision,
        path,
        fingerprint: productKnowledgeHash(productSourceValue(source, path)),
      },
    ],
  })
  const bytes = readFileSync('tests/fixtures/knowledge-ingestion/image.png')
  const asset = repo.addAsset(bytes, { name: 'image.png', mimeType: 'image/png' })
  const pixel = repo.productPacks.imageResults.put({
    schemaVersion: 1,
    id: 'batch-pixel',
    cacheKey: 'batch-pixel-key',
    contentHash: asset.sha256,
    assetId: asset.id,
    promptVersion: 'fixture',
    preprocessingVersion: 'fixture',
    modelFingerprint: 'mock',
    contextFingerprint: '',
    status: 'complete',
    finishReason: 'stop',
    rawResponse: '[]',
    result: {
      facts: [{ text: '安装前断电。', kind: 'visible', anchors: [] }],
      unknowns: ['末位型号不清楚。'],
    },
    createdAt: 1,
  })
  const imageText = (imageAsset = asset) =>
    JSON.stringify({
      productId: 'p',
      image: {
        group: 'detail',
        position: 1,
        image_path: 'images/detail_01.png',
        download_status: 'saved',
        assetId: imageAsset.id,
        sha256: imageAsset.sha256,
      },
    })
  const image = repo.saveSource({
    kind: 'platform',
    storeId: 'shop',
    bindingId: root.id,
    label: '平台商品图片学习资料：detail:1:',
    text: imageText(),
    assetIds: [asset.id],
  })
  const imageFact = (id: string, text: string): ProductInputFact => ({
    id,
    text,
    kind: 'image',
    skuIds: [],
    anchors: [],
    protected: false,
    evidence: [
      {
        kind: 'image',
        sourceId: image.id,
        revision: image.revision,
        resultId: pixel.id,
        imageSha256: asset.sha256,
        bindingId: root.id,
      },
    ],
  })
  const actualInputs = [
    sourceFact('title', ['title']),
    sourceFact('description', ['description']),
    sourceFact('red-spec', ['skus', 0, 'specs'], ['red']),
    imageFact('visible', '安装前断电。'),
    imageFact('unknown', '图片待核实限制：末位型号不清楚。'),
  ]
  const questionBatches = Array.from({ length: 15 }, (_, batch) =>
    Array.from({ length: 5 }, (_, index) =>
      productHumanQuestionSchema.parse({
        id: `q-${batch}-${index}`,
        kind: 'unknown',
        text: `核实第${batch + 1}批第${index + 1}题的安装范围。`,
        details: ['不得把型号未知改为肯定能力。'],
        batchIndexes: [batch],
        inputFactIds: ['unknown'],
        skuIds: index % 2 ? ['red'] : [],
        sourceRefs: [{ sourceId: image.id, label: image.label }],
      }),
    ),
  )
  const input = { storeId: 'shop', bindingId: root.id, actualInputs, questionBatches }
  const replace = (
    previous: KnowledgeSource,
    text: string,
    removed = false,
    assetIds = previous.assetIds,
  ) =>
    repo.saveSource({
      id: previous.id,
      expectedRevision: previous.revision,
      kind: previous.kind,
      storeId: previous.storeId,
      bindingId: previous.bindingId,
      label: previous.label,
      locator: previous.locator,
      assetIds,
      text,
      removed,
    })
  return { repo, root, source, raw, image, imageText, bytes, input, replace }
}

it.each([1, 2] as const)(
  '协议%d的15批实际消息/指纹逐字等价，当前性检查由15×N降到N且每frame和单批重新检查',
  (protocolVersion) => {
    const f = fixture(),
      input = { ...f.input, protocolVersion }
    const current = vi.spyOn(f.repo.productPacks, 'inputCurrent')
    const previous = input.questionBatches.map((questions) =>
      buildProductAutoFillContext(f.repo, { ...input, questions }),
    )
    expect(current).toHaveBeenCalledTimes(input.actualInputs.length * input.questionBatches.length)
    current.mockClear()
    const batched = buildProductAutoFillContexts(f.repo, input)
    expect(current).toHaveBeenCalledTimes(input.actualInputs.length)
    expect(JSON.stringify(batched)).toBe(JSON.stringify(previous))
    for (const fact of input.actualInputs)
      expect(current.mock.calls.filter(([candidate]) => candidate === fact)).toHaveLength(1)
    const next = buildProductAutoFillContexts(f.repo, input)
    expect(current).toHaveBeenCalledTimes(input.actualInputs.length * 2)
    expect(next).toEqual(batched)
    buildProductAutoFillContext(f.repo, { ...input, questions: input.questionBatches[0]! })
    expect(current).toHaveBeenCalledTimes(input.actualInputs.length * 3)
    expect(f.repo.listJobs({ storeId: 'shop' }).total).toBe(0)
  },
)

it.each(['store', 'foreign-source', 'changed-source', 'deleted-source', 'sku', 'image'])(
  '前frame成功后%s变化仍被真实仓储拒绝，不能复用过期证明',
  (mode) => {
    const f = fixture()
    buildProductAutoFillContexts(f.repo, f.input)
    // 用通用问题让SKU删除首先接受完整原料验证，避免被题目的SKU先行检查遮住。
    const input = { ...f.input, questionBatches: [[f.input.questionBatches[0]![0]!]] }
    if (mode === 'store') {
      expect(() =>
        buildProductAutoFillContexts(f.repo, { ...input, storeId: 'other-shop' }),
      ).toThrow('自动补齐商品不属于当前店铺根绑定')
      return
    }
    if (mode === 'foreign-source') {
      const foreign = f.repo.bindProduct({
        canonicalId: f.root.canonicalId,
        storeId: 'other-shop',
        productId: 'p',
      })
      const source = f.repo.saveSource({
        kind: 'platform',
        storeId: 'other-shop',
        bindingId: foreign.id,
        label: '平台静态资料',
        text: JSON.stringify(f.raw),
      })
      input.actualInputs = structuredClone(input.actualInputs)
      const evidence = input.actualInputs[1]!.evidence[0]!
      if (evidence.kind !== 'source') throw Error('夹具证据类型错误')
      evidence.sourceId = source.id
      evidence.revision = source.revision
    }
    if (mode === 'changed-source')
      f.replace(f.source, JSON.stringify({ ...f.raw, description: '仅支持M2。' }))
    if (mode === 'deleted-source') f.replace(f.source, f.source.text, true)
    if (mode === 'sku') f.replace(f.source, JSON.stringify({ ...f.raw, skus: [] }))
    if (mode === 'image') {
      const other = f.repo.addAsset(Buffer.concat([f.bytes, Buffer.from('changed-pixel')]), {
        name: 'other.png',
        mimeType: 'image/png',
      })
      f.replace(f.image, f.imageText(other), false, [other.id])
    }
    expect(() => buildProductAutoFillContexts(f.repo, input)).toThrow(
      '自动补齐原料来源已变化或不属于当前商品',
    )
  },
)

it('批内重复真实ID仍拒绝，私有验证集合不把重复原料洗成合法输入', () => {
  const f = fixture()
  expect(() =>
    buildProductAutoFillContexts(f.repo, {
      ...f.input,
      actualInputs: [...f.input.actualInputs, f.input.actualInputs[0]!],
    }),
  ).toThrow('自动补齐真实原料ID重复')
})

it('同步frame发生仓储revision变化时结束前拒绝，下一frame重新检查而不保留证明', () => {
  const f = fixture(),
    original = f.repo.imageTrainingMaterial.bind(f.repo)
  let changed = false
  vi.spyOn(f.repo, 'imageTrainingMaterial').mockImplementation((...args) => {
    const result = original(...args)
    if (!changed) {
      changed = true
      // 仅在临时仓储模拟同步读取间发生写入，证明即使资料本身未坏也不能跨revision使用证明。
      f.repo.transaction(() => f.repo.setMetadata('test-frame-changed', '1'))
    }
    return result
  })
  const current = vi.spyOn(f.repo.productPacks, 'inputCurrent')
  const input = { ...f.input, questionBatches: [f.input.questionBatches[0]!] }
  expect(() => buildProductAutoFillContexts(f.repo, input)).toThrow(
    '自动补齐上下文构造期间资料已变化，请重新读取',
  )
  expect(current).toHaveBeenCalledTimes(input.actualInputs.length)
  current.mockClear()
  expect(buildProductAutoFillContexts(f.repo, input)).toHaveLength(1)
  expect(current).toHaveBeenCalledTimes(input.actualInputs.length)
})

it('仅价格库存更新仍重新核来源且实际消息/指纹不变，不创建学习或模型任务', () => {
  const f = fixture(),
    before = buildProductAutoFillContexts(f.repo, f.input)
  f.replace(f.source, JSON.stringify({ ...f.raw, price: 99, stock: 0 }))
  const current = vi.spyOn(f.repo.productPacks, 'inputCurrent')
  const after = buildProductAutoFillContexts(f.repo, f.input)
  expect(current).toHaveBeenCalledTimes(f.input.actualInputs.length)
  expect(after).toEqual(before)
  expect(f.repo.listJobs({ storeId: 'shop' }).total).toBe(0)
})
