// @vitest-environment node
import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
} from './helpers/knowledge-harness'
import { rmSync } from 'node:fs'

import { join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { afterEach, expect, it } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { imageParts } from '../electron/knowledge/sources'
import { inspectKnowledgeBackup, restoreKnowledgeBackup } from '../electron/knowledge/backup'
import { validateProductPackageBackup } from '../electron/knowledge/product-pack'
import { knowledgeRequire } from '../electron/knowledge/node-loader'
import {
  IMAGE_PREPROCESSING_VERSION,
  IMAGE_UNDERSTANDING_PROMPT_VERSION,
  imageUnderstandingCacheKey,
  imageUnderstandingContextFingerprint,
} from '../electron/knowledge/image-understanding'
import { imageLearningResultSchema } from '../src/shared/contracts/product-knowledge'

const { DatabaseSync } = knowledgeRequire('node:sqlite') as typeof import('node:sqlite')
const cleanup: (() => void)[] = []
afterEach(() => {
  disposeKnowledgeResources(cleanup)
})

/** 临时素材与模型记录只验证备份证据闭包，不作为真实识字或语义验收结论。 */
async function fixture() {
  const directory = createKnowledgeTestDirectory('product-image-views-')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'views-test' })
  cleanup.push(() => repo.dispose())
  const root = repo.bindProduct({
    canonicalId: repo.saveCanonical({ title: '旋转视图夹具' }).id,
    storeId: 'a',
    productId: 'p',
    title: '旋转视图夹具',
  })
  const canvas = createCanvas(160, 80)
  const context = canvas.getContext('2d')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, 160, 80)
  context.fillStyle = '#e03020'
  context.fillRect(0, 0, 35, 20)
  const original = repo.addAsset(canvas.toBuffer('image/png'), {
    name: 'original.png',
    mimeType: 'image/png',
  })
  repo.saveSource({
    storeId: 'a',
    bindingId: root.id,
    kind: 'platform',
    label: '平台商品图片学习资料：detail:1:',
    assetIds: [original.id],
    text: JSON.stringify({
      image: {
        assetId: original.id,
        sha256: original.sha256,
        download_status: 'saved',
        image_path: 'images/detail_01.png',
      },
    }),
  })
  const [part] = await imageParts(
    repo.readAsset(original.id),
    { image: 1 },
    { upscaleSmallImages: true, rotatedViews: true },
  )
  const base = repo.addAsset(part!.image!.bytes, { name: 'base.png', mimeType: 'image/png' })
  const views = part!.imageViews!.map((view) =>
    repo.addAsset(view.bytes, { name: `rotation-${view.rotation}.png`, mimeType: 'image/png' }),
  )
  const image = imageLearningResultSchema.parse({
    schemaVersion: 1,
    id: 'three-view-result',
    cacheKey: imageUnderstandingCacheKey({
      contentHash: original.sha256,
      modelFingerprint: 'mock',
      contextFingerprint: imageUnderstandingContextFingerprint('angles-0-90-270'),
    }),
    contentHash: original.sha256,
    assetId: original.id,
    promptVersion: IMAGE_UNDERSTANDING_PROMPT_VERSION,
    preprocessingVersion: IMAGE_PREPROCESSING_VERSION,
    modelFingerprint: 'mock',
    contextFingerprint: imageUnderstandingContextFingerprint('angles-0-90-270'),
    viewMode: 'angles-0-90-270',
    tileAssetIds: [base.id],
    tileViewAssetIds: [views.map((asset) => asset.id)],
    status: 'complete',
    rawResponse: '[]',
    result: {
      facts: [{ text: '夹具可见红色色块', kind: 'visible', anchors: [] }],
      unknowns: ['无法据色块确认功能'],
    },
    finishReason: 'stop',
    createdAt: 1,
  })
  repo.productPacks.imageResults.put(image)
  const legacy = imageLearningResultSchema.parse({
    ...image,
    id: 'legacy-image',
    cacheKey: 'legacy-v2-key',
    promptVersion: 'product-image-v2',
    preprocessingVersion: 'png-tiles-1400-upscale-v2',
    contextFingerprint: '',
    viewMode: undefined,
    tileAssetIds: undefined,
    tileViewAssetIds: undefined,
  })
  repo.productPacks.imageResults.put(legacy)
  return { directory, repo, root, original, base, views, image, legacy }
}

it.each(['missing-views', 'incomplete-views', 'missing-context'] as const)(
  '三视图缺失 %s 时拒绝新结果但不破坏旧记录',
  async (kind) => {
    const f = await fixture()
    const before = f.repo.productPacks.imageResults.get(f.legacy.cacheKey)
    const invalid = {
      ...f.image,
      ...(kind === 'missing-views'
        ? { tileViewAssetIds: undefined }
        : kind === 'incomplete-views'
          ? { tileViewAssetIds: [[f.views[0]!.id]] }
          : { contextFingerprint: '' }),
    }
    expect(imageLearningResultSchema.safeParse(invalid).success).toBe(false)
    expect(f.repo.productPacks.imageResults.get(f.image.cacheKey)).toEqual(f.image)
    expect(f.repo.productPacks.imageResults.get(f.legacy.cacheKey)).toEqual(before)
    expect(before!.tileAssetIds).toBeUndefined()
  },
)

it('缺失派生资产不能写入结果，备份检查也拒绝丢失视图证据', async () => {
  const f = await fixture()
  expect(() =>
    f.repo.productPacks.imageResults.put({
      ...f.image,
      id: 'missing-view',
      cacheKey: 'missing-view-key',
      tileViewAssetIds: [[f.views[0]!.id, 'missing-asset']],
    }),
  ).toThrow('派生视图资产缺失')
  const backup = f.repo.createBackup(join(f.directory, 'backups'), { storeId: 'a' })
  const db = new DatabaseSync(join(backup.directory, 'knowledge.sqlite'))
  try {
    db.prepare('DELETE FROM assets WHERE id=?').run(f.views[0]!.id)
    expect(() => validateProductPackageBackup(db)).toThrow('派生视图资产缺失')
  } finally {
    db.close()
  }
})

it('尚未融合的三视图纯像素缓存进入店铺备份，全部派生资产恢复映射且不泄漏私有上下文', async () => {
  const f = await fixture()
  f.repo.productPacks.imageResults.put({
    ...f.legacy,
    id: 'private-pixel-context',
    cacheKey: 'private-key',
    contextFingerprint: 'other-shop-private-context',
  })
  const backup = f.repo.createBackup(join(f.directory, 'backups'), { storeId: 'a' })
  const manifest = inspectKnowledgeBackup(backup.directory)
  for (const asset of [f.original, f.base, ...f.views])
    expect(manifest.files.some((file) => file.path === `assets/${asset.sha256}`)).toBe(true)
  const db = new DatabaseSync(join(backup.directory, 'knowledge.sqlite'), { readOnly: true })
  try {
    expect(
      db.prepare('SELECT id FROM image_learning_results WHERE cache_key=?').get('private-key'),
    ).toBeUndefined()
    expect(
      db.prepare('SELECT id FROM image_learning_results WHERE cache_key=?').get(f.image.cacheKey),
    ).toBeDefined()
    expect(
      db.prepare('SELECT id FROM image_learning_results WHERE cache_key=?').get(f.legacy.cacheKey),
    ).toBeDefined()
  } finally {
    db.close()
  }
  const target = join(f.directory, 'restored')
  const before = createKnowledgeRepository({ directory: target, workspaceId: 'before' })
  const targetRoot = before.bindProduct({
    canonicalId: before.saveCanonical({ title: '旋转视图夹具' }).id,
    storeId: 'a',
    productId: 'p',
    title: '旋转视图夹具',
  })
  before.dispose()
  restoreKnowledgeBackup({ directory: target, backupDirectory: backup.directory })
  const restored = createKnowledgeRepository({ directory: target, workspaceId: 'after' })
  cleanup.push(() => restored.dispose())
  const image = restored.productPacks.imageResults.get(f.image.cacheKey)!
  expect(restored.productPacks.images(targetRoot.id).some((result) => result.id === image.id)).toBe(
    true,
  )
  expect(image.assetId).not.toBe(f.original.id)
  expect(image.tileAssetIds![0]).not.toBe(f.base.id)
  expect(restored.readAsset(image.tileAssetIds![0]!)).toEqual(f.repo.readAsset(f.base.id))
  for (const [index, id] of image.tileViewAssetIds![0]!.entries()) {
    expect(id).not.toBe(f.views[index]!.id)
    expect(restored.readAsset(id)).toEqual(f.repo.readAsset(f.views[index]!.id))
  }
  expect(
    inspectKnowledgeBackup(
      restored.createBackup(join(target, 'backups'), { storeId: 'a' }).directory,
    ).version,
  ).toBe(2)
  expect(f.repo.productPacks.imageResults.get(f.legacy.cacheKey)).toEqual(f.legacy)
})
