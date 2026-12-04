import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createKnowledgeRepository, restoreKnowledgeBackup } from '../electron/knowledge'
import { createKnowledgeProductProfileService } from '../electron/knowledge/product-profile'
import { createKnowledgeRuntime } from '../electron/knowledge-runtime'
import { inspectKnowledgeBackup } from '../electron/knowledge/backup'
import {
  KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL,
  knowledgeProductProfileStoredSchema,
} from '../src/shared/contracts/knowledge-product-profile'
import { collectorMaterialLabels } from '../electron/knowledge/collector-materials'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAAUSURBVAiZYzRO+/+fgYGBgYkBCgAm3AKbkF7TaAAAAABJRU5ErkJggg==',
  'base64',
)
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABwj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCfgLjDT//Z',
  'base64',
)
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})
function fixture(now = () => Date.now()) {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-product-profile-'))
  const repository = createKnowledgeRepository({ directory, workspaceId: 'w', now })
  const service = createKnowledgeProductProfileService({
    repository,
    assertActive: () => {},
    assertStore: () => {},
  })
  cleanups.push(() =>
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  )
  cleanups.push(() => repository.dispose())
  return { directory, repository, service }
}
function rootProduct(
  repository: ReturnType<typeof createKnowledgeRepository>,
  storeId: string,
  productId = 'same-product',
  title = '平台原标题',
) {
  const canonical = repository.saveCanonical({ title, code: 'SHARED-CODE' })
  const binding = repository.bindProduct({
    canonicalId: canonical.id,
    storeId,
    productId,
    title,
  })
  return { canonical, binding }
}
function staticSource(
  repository: ReturnType<typeof createKnowledgeRepository>,
  binding: ReturnType<typeof rootProduct>['binding'],
  input: { description?: string; price?: string; capturedAt?: number } = {},
) {
  const source = repository.saveSource({
    kind: 'platform',
    storeId: binding.storeId,
    bindingId: binding.id,
    label: collectorMaterialLabels.static,
    text: JSON.stringify({
      productId: binding.productId,
      title: binding.title,
      merchantCode: 'PLATFORM-CODE',
      description: input.description ?? '静态资料描述',
      attributes: [],
      images: [],
      skus: [],
    }),
  })
  if (input.price !== undefined) {
    const price = repository.saveSource({
      kind: 'platform',
      storeId: binding.storeId,
      bindingId: binding.id,
      label: collectorMaterialLabels.dynamic,
      text: JSON.stringify({
        productId: binding.productId,
        skuId: 'red',
        price: input.price,
        stock: 2,
        capturedAt: input.capturedAt ?? Date.now(),
      }),
    })
    return { source, price }
  }
  return { source }
}

it('isolates the same canonical product id between two shops and uses fixed platform titles and projects only a few images', () => {
  const f = fixture()
  const canonical = f.repository.saveCanonical({
    title: '共享名称',
    code: 'SHARED-CODE',
  })
  const a = {
    canonical,
    binding: f.repository.bindProduct({
      canonicalId: canonical.id,
      storeId: 'a',
      productId: 'same-product',
      title: '平台原标题',
    }),
  }
  const b = {
    canonical,
    binding: f.repository.bindProduct({
      canonicalId: canonical.id,
      storeId: 'b',
      productId: 'same-product',
      title: '平台原标题',
    }),
  }
  const imageA = f.repository.addAsset(png, { name: 'a.png', mimeType: 'image/png' })
  const imageB = f.repository.addAsset(jpeg, { name: 'b.jpg', mimeType: 'image/jpeg' })
  f.repository.saveDraft({
    scope: { kind: 'binding', bindingId: a.binding.id },
    question: '甲店问题',
    answer: '甲店答案',
  })
  const aProfile = f.service.read('a', a.binding.id)
  const bProfile = f.service.read('b', b.binding.id)
  expect(aProfile.binding.canonicalId).toBe(canonical.id)
  expect(bProfile.binding.canonicalId).toBe(canonical.id)
  expect(aProfile.binding.productId).toBe('same-product')
  expect(bProfile.binding.productId).toBe('same-product')
  expect(aProfile.knowledgePoints).toMatchObject([{ question: '甲店问题', answer: '甲店答案' }])
  expect(bProfile.knowledgePoints).toEqual([])
  expect(aProfile.manualPrice).toBe('')
  expect(bProfile.manualPrice).toBe('')
  expect(aProfile.knowledge).toEqual({ approved: 0, drafts: 1 })
  expect(bProfile.knowledge).toEqual({ approved: 0, drafts: 0 })
  f.repository.saveSource({
    kind: 'manual',
    storeId: 'a',
    bindingId: a.binding.id,
    label: KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL,
    text: JSON.stringify({
      version: 1,
      title: '甲店手工标题',
      price: '甲店手工价',
      notes: '甲店备注',
      copy: '甲店手工文案'.repeat(30),
      imageAssetIds: [imageA.id],
    }),
    assetIds: [imageA.id],
  })
  f.repository.saveSource({
    kind: 'manual',
    storeId: 'b',
    bindingId: b.binding.id,
    label: KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL,
    text: JSON.stringify({
      version: 1,
      title: '乙店手工标题',
      price: '乙店手工价',
      notes: '乙店备注',
      copy: '乙店手工文案',
      imageAssetIds: [imageB.id],
    }),
    assetIds: [imageB.id],
  })
  const listA = f.repository.listProducts({ storeId: 'a' }).items[0]!
  const listB = f.repository.listProducts({ storeId: 'b' }).items[0]!
  expect(listA.displayTitle).toBe('平台原标题')
  expect(listB.displayTitle).toBe('平台原标题')
  expect(listA.binding.title).toBe('平台原标题')
  expect(listB.binding.title).toBe('平台原标题')
  expect(listA.canonical.title).toBe('共享名称')
  expect(f.repository.listProducts({ storeId: 'a', search: '甲店手工标题' }).total).toBe(0)
  expect(f.repository.listProducts({ storeId: 'a', search: '乙店手工标题' }).total).toBe(0)
  expect(f.service.read('a', a.binding.id).title).toBe('平台原标题')
  expect(listA.summary).toContain('甲店手工文案')
  expect(listB.summary).toContain('乙店手工文案')
  expect(listA.summary).not.toContain('乙店')
  expect(listA.imageAssetIds).toEqual([])
  expect(listB.imageAssetIds).toEqual([])
  expect(listA.copyLength).toBe(Array.from(f.service.read('a', a.binding.id).copy).length)
  expect(listB.copyLength).toBe(Array.from(f.service.read('b', b.binding.id).copy).length)
})

it('lists six distinct images from one source and counts the complete Unicode copy', () => {
  const { repository, service } = fixture()
  const { binding } = rootProduct(repository, 'a')
  const description = '📷'.repeat(200) + '\n实拍'
  staticSource(repository, binding, { description })
  const file = repository.addAsset(Buffer.from('规格表'), {
    name: '规格.txt',
    mimeType: 'text/plain',
  })
  const images = Array.from({ length: 7 }, (_, i) => {
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
    gif[13] = i
    return repository.addAsset(gif, { name: `photo-${i}.gif`, mimeType: 'image/gif' }).id
  })
  repository.saveSource({
    kind: 'platform',
    storeId: binding.storeId,
    bindingId: binding.id,
    label: collectorMaterialLabels.images,
    text: '',
    assetIds: [file.id, images[0]!, ...images],
  })
  const card = repository.listProducts({ storeId: 'a' }).items[0]!
  expect(service.read('a', binding.id).images.map((image) => image.assetId)).toEqual(images)
  expect(card.imageAssetIds).toEqual(images.slice(0, 6))
  expect(card.summary).toBe('📷'.repeat(200))
  expect(card.copyLength).toBe(203)
})

it('requires binding and manual-source CAS for first and concurrent writes while retaining editable values', async () => {
  const f = fixture()
  const { binding } = rootProduct(f.repository, 'a')
  const opened = f.service.read('a', binding.id)
  expect(opened.manualSourceRevision).toBeNull()
  const input = {
    storeId: 'a',
    bindingId: binding.id,
    expectedBindingRevision: opened.binding.revision,
    expectedManualSourceId: null,
    expectedManualSourceRevision: null,
    title: '本店新标题',
    specifications: 'M：胸围 96 cm',
    manualPrice: '  ',
    notes: '备注',
    copy: '文案',
    imageTokens: [],
  }
  const results = await Promise.allSettled([f.service.save(input), f.service.save(input)])
  expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter((row) => row.status === 'rejected')).toHaveLength(1)
  const saved = (
    results.find((row) => row.status === 'fulfilled') as PromiseFulfilledResult<
      Awaited<ReturnType<typeof f.service.save>>
    >
  ).value
  expect(saved.manualPrice).toBe('')
  expect(saved.title).toBe(opened.title)
  expect(f.service.read('a', binding.id).specifications).toBe('M：胸围 96 cm')
  expect(saved.binding).toEqual(opened.binding)
  expect(f.repository.getBinding(binding.id)).toEqual(binding)
  expect(
    knowledgeProductProfileStoredSchema.parse(
      JSON.parse(f.repository.getSource(saved.manualSourceId!)!.text),
    ).title,
  ).toBeUndefined()
  await expect(f.service.save(input)).rejects.toThrow(/变更|冲突|刷新/)
  await expect(
    f.service.save({
      ...input,
      expectedBindingRevision: saved.binding.revision,
      expectedManualSourceId: saved.manualSourceId,
      expectedManualSourceRevision: saved.manualSourceRevision,
      title: '并发旧稿',
    }),
  ).resolves.toMatchObject({ title: opened.title })
  await expect(
    f.service.save({
      ...input,
      expectedBindingRevision: saved.binding.revision,
      expectedManualSourceId: saved.manualSourceId,
      expectedManualSourceRevision: saved.manualSourceRevision,
      title: '',
    }),
  ).rejects.toThrow(/标题/)
})

it('preserves legacy local attachments across text edits, backup and restore', async () => {
  const f = fixture()
  const a = rootProduct(f.repository, 'a')
  const assetIds = [
    f.repository.addAsset(png, { name: 'a.png', mimeType: 'image/png' }).id,
    f.repository.addAsset(jpeg, { name: 'b.jpg', mimeType: 'image/jpeg' }).id,
  ]
  f.repository.saveSource({
    kind: 'manual',
    storeId: 'a',
    bindingId: a.binding.id,
    label: KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL,
    assetIds,
    text: JSON.stringify({
      version: 1,
      title: '第一版',
      price: '',
      notes: '',
      copy: '',
      imageAssetIds: assetIds,
    }),
  })
  const first = f.service.read('a', a.binding.id)
  expect(first.images).toEqual([])
  const second = await f.service.save({
    storeId: 'a',
    bindingId: a.binding.id,
    expectedBindingRevision: first.binding.revision,
    expectedManualSourceId: first.manualSourceId,
    expectedManualSourceRevision: first.manualSourceRevision,
    title: '第二版',
    manualPrice: '20.00',
    notes: '第二版备注',
    copy: '第二版文案',
    imageTokens: [],
  })
  const source = f.repository.getSource(second.manualSourceId!)!
  expect(source.assetIds).toHaveLength(2)
  expect(source.revision).toBe(2)
  const [imageA, imageB] = source.assetIds
  const backup = f.repository.createBackup(join(f.directory, 'store-backup'), { storeId: 'a' })
  expect(backup.scope?.kind).toBe('store')
  inspectKnowledgeBackup(backup.directory)
  f.repository.dispose()
  restoreKnowledgeBackup({ directory: f.directory, backupDirectory: backup.directory })
  const restored = createKnowledgeRepository({ directory: f.directory, workspaceId: 'restored' })
  cleanups.push(() => restored.dispose())
  const restoredSource = restored
    .listSources({ storeId: 'a' })
    .find((row) => row.label === KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL)
  expect(restoredSource).toBeDefined()
  expect(restoredSource!.assetIds).toEqual([imageA, imageB])
  expect(restored.getBinding(a.binding.id)?.title).toBe(a.binding.title)
  expect(knowledgeProductProfileStoredSchema.parse(JSON.parse(restoredSource!.text)).title).toBe(
    '第一版',
  )
  expect(restored.sourceVersions(restoredSource!.id).map((row) => row.revision)).toEqual(
    expect.arrayContaining([2, 1]),
  )
  expect(restored.readAsset(imageA!)).toEqual(png)
  expect(restored.readAsset(imageB!)).toEqual(jpeg)
})

it('keeps the dedicated manual source in family backups without copying it to the sibling shop', async () => {
  const f = fixture()
  const canonical = f.repository.saveCanonical({ title: '同款共享商品' })
  const a = f.repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'a',
    productId: 'same-product',
    title: '甲店根商品',
  })
  const b = f.repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'b',
    productId: 'same-product',
    title: '乙店根商品',
  })
  const opened = f.service.read('a', a.id)
  await f.service.save({
    storeId: 'a',
    bindingId: a.id,
    expectedBindingRevision: opened.binding.revision,
    expectedManualSourceId: null,
    expectedManualSourceRevision: null,
    title: '甲店独有标题',
    manualPrice: '99.00',
    notes: '甲店独有备注',
    copy: '甲店独有文案',
    imageTokens: [],
  })
  expect(f.service.read('b', b.id).manualSourceId).toBeNull()
  const backup = f.repository.createBackup(join(f.directory, 'family-backup'), {
    canonicalId: canonical.id,
  })
  expect(backup.scope).toMatchObject({ kind: 'family', canonicalId: canonical.id })
  inspectKnowledgeBackup(backup.directory)
  f.repository.dispose()
  restoreKnowledgeBackup({ directory: f.directory, backupDirectory: backup.directory })
  const restored = createKnowledgeRepository({ directory: f.directory, workspaceId: 'restored' })
  cleanups.push(() => restored.dispose())
  const manualA = restored
    .listSources({ storeId: 'a' })
    .filter((row) => row.label === KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL)
  const manualB = restored
    .listSources({ storeId: 'b' })
    .filter((row) => row.label === KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL)
  expect(manualA).toHaveLength(1)
  expect(manualB).toHaveLength(0)
  expect(restored.getBinding(a.id)?.title).toBe('甲店根商品')
  expect(restored.getBinding(b.id)?.title).toBe('乙店根商品')
  expect(
    knowledgeProductProfileStoredSchema.parse(JSON.parse(manualA[0]!.text)).title,
  ).toBeUndefined()
  expect(restored.listProducts({ storeId: 'a' }).items[0]?.displayTitle).toBe('甲店根商品')
  expect(restored.listProducts({ storeId: 'b' }).items[0]?.displayTitle).toBe('乙店根商品')
})

it('projects only real platform prices and expires by the earliest displayed price time', () => {
  const now = 10_000_000
  const f = fixture(() => now)
  const { binding, canonical } = rootProduct(f.repository, 'a')
  const skuNew = f.repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'a',
    productId: binding.productId,
    skuId: 'new',
  })
  const skuMissing = f.repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'a',
    productId: binding.productId,
    skuId: 'missing',
  })
  const dynamic = (target: typeof binding, price: string | undefined, capturedAt: number) =>
    f.repository.saveSource({
      kind: 'platform',
      storeId: 'a',
      bindingId: target.id,
      label: collectorMaterialLabels.dynamic,
      text: JSON.stringify({
        productId: binding.productId,
        skuId: target.skuId,
        ...(price === undefined ? {} : { price }),
        stock: 1,
        capturedAt,
      }),
    })
  dynamic(binding, '10.00', now - 2 * 60 * 60 * 1000)
  dynamic(skuNew, '20.00', now - 5 * 60 * 1000)
  const samePrice = f.repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'a',
    productId: binding.productId,
    skuId: 'same-price',
  })
  dynamic(samePrice, '20.00', now)
  dynamic(skuMissing, undefined, now)
  f.repository.saveSource({
    kind: 'manual',
    storeId: 'a',
    bindingId: binding.id,
    label: collectorMaterialLabels.dynamic,
    text: JSON.stringify({ price: '99.00', capturedAt: now }),
  })
  const cleared = dynamic(binding, '30.00', now)
  f.repository.setMetadata(`cleared-source:${cleared.id}`, '1')
  const result = f.service.read('a', binding.id).platformPrice
  expect(
    result.rows
      ?.filter((row) => row.price === '20.00')
      .map((row) => row.skuId)
      .sort(),
  ).toEqual(['new', 'same-price'])
  expect(result.rows).toContainEqual({ skuId: 'missing', label: '规格编号 missing', price: '' })
  expect(new Set(result.prices)).toEqual(new Set(['10.00', '20.00']))
  expect(result.capturedAt).toBe(now - 2 * 60 * 60 * 1000)
  expect(result.expired).toBe(true)
  expect(f.repository.listProducts({ storeId: 'a' }).items[0]?.productSummary).toMatchObject({
    price: '10.00',
    priceMax: '20.00',
    priceExpired: true,
  })
})

it('excludes imported gallery images, respects removed/cleared sources and never falls back after an empty manual copy', () => {
  const f = fixture()
  const { binding } = rootProduct(f.repository, 'a')
  const imported = f.repository.addAsset(png, { name: 'imported.png', mimeType: 'image/png' })
  const removed = f.repository.addAsset(jpeg, { name: 'removed.jpg', mimeType: 'image/jpeg' })
  const cleared = f.repository.addAsset(png, { name: 'cleared.png', mimeType: 'image/png' })
  f.repository.saveSource({
    kind: 'manual',
    storeId: 'a',
    bindingId: binding.id,
    label: '平台商品图片学习资料：carousel:1:',
    text: JSON.stringify({ image: { group: 'carousel', position: 1, assetId: imported.id } }),
    assetIds: [imported.id],
  })
  f.repository.saveSource({
    kind: 'image',
    storeId: 'a',
    bindingId: binding.id,
    label: '已移除图',
    text: 'old',
    assetIds: [removed.id],
    removed: true,
  })
  const clearedSource = f.repository.saveSource({
    kind: 'image',
    storeId: 'a',
    bindingId: binding.id,
    label: '已清除图',
    text: 'old',
    assetIds: [cleared.id],
  })
  f.repository.setMetadata(`cleared-source:${clearedSource.id}`, '1')
  f.repository.saveSource({
    kind: 'platform',
    storeId: 'a',
    bindingId: binding.id,
    label: collectorMaterialLabels.static,
    text: JSON.stringify({ title: '平台标题', description: '旧平台文案' }),
  })
  f.repository.saveSource({
    kind: 'manual',
    storeId: 'a',
    bindingId: binding.id,
    label: KNOWLEDGE_PRODUCT_PROFILE_SOURCE_LABEL,
    text: JSON.stringify({
      version: 1,
      title: '本店空文案标题',
      price: '',
      notes: '',
      copy: '',
      imageAssetIds: [],
    }),
    assetIds: [],
  })
  const profile = f.service.read('a', binding.id)
  expect(profile.title).toBe(binding.title)
  expect(profile.copy).toBe('')
  expect(profile.images.map((image) => image.assetId)).toEqual([])
  const card = f.repository.listProducts({ storeId: 'a' }).items[0]!
  expect(card.displayTitle).toBe(binding.title)
  expect(card.summary).toBe('')
  expect(card.copyLength).toBe(0)
  expect(card.imageAssetIds).toEqual([])
  expect(card.sourceSummary.imageTraining ?? []).toEqual([])
})

it('prefills existing platform title and static description and reports only a real expired platform price', () => {
  const now = 10_000_000
  const f = fixture(() => now)
  const { binding } = rootProduct(f.repository, 'a', 'p', '平台标题')
  staticSource(f.repository, binding, {
    description: '平台静态描述，仅用于核对',
    price: '39.90',
    capturedAt: now - 2 * 60 * 60 * 1000,
  })
  const profile = f.service.read('a', binding.id)
  expect(profile.title).toBe('平台标题')
  expect(profile.copy).toBe('平台静态描述，仅用于核对')
  expect(profile.copySource).toBe('platform')
  expect(profile.manualPrice).toBe('')
  expect(profile.platformPrice.prices).toEqual(['39.90'])
  const cardPrice = f.repository.listProducts({ storeId: 'a' }).items[0]?.productSummary
  expect(cardPrice).toMatchObject({ price: '39.90', priceExpired: true })
  expect(cardPrice?.priceMax).toBeUndefined()
  expect(profile.platformPrice.expired).toBe(true)
  expect(profile.images).toEqual([])
})

it('connects typed runtime operations and rejects manual profile sources as learning material', async () => {
  const f = fixture()
  const { binding } = rootProduct(f.repository, 'a')
  const runtime = createKnowledgeRuntime({
    repository: f.repository,
    workspaceId: 'w',
    assertActive: () => {},
    stores: () => [{ id: 'a', storeName: 'A', platform: 'sim-local' }],
    changed: () => {},
  })
  cleanups.push(() => runtime.dispose())
  const opened = (await runtime.request({
    workspaceId: 'w',
    operation: 'product-profile',
    storeId: 'a',
    bindingId: binding.id,
  })) as Awaited<ReturnType<typeof f.service.read>>
  await expect(
    runtime.request({
      workspaceId: 'w',
      operation: 'product-image-stage',
      storeId: 'a',
      bindingId: binding.id,
    }),
  ).rejects.toThrow()
  const saved = (await runtime.request({
    workspaceId: 'w',
    operation: 'product-profile-save',
    input: {
      storeId: 'a',
      bindingId: binding.id,
      expectedBindingRevision: opened.binding.revision,
      expectedManualSourceId: null,
      expectedManualSourceRevision: null,
      title: '运行时标题',
      manualPrice: '',
      notes: '',
      copy: '运行时文案',
      imageTokens: [],
    },
  })) as Awaited<ReturnType<typeof f.service.save>>
  expect(saved.manualSourceId).toBeTruthy()
  await expect(
    runtime.request({
      workspaceId: 'w',
      operation: 'pipeline',
      input: {
        action: 'estimate',
        storeId: 'a',
        bindingIds: [binding.id],
        sourceIds: [saved.manualSourceId!],
      },
    }),
  ).rejects.toThrow(/手工资料|学习/)
  await expect(
    runtime.request({
      workspaceId: 'other',
      operation: 'product-profile',
      storeId: 'a',
      bindingId: binding.id,
    }),
  ).rejects.toThrow(/工作区/)
})
