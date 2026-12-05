import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
  storedKnowledgePackageIds,
} from './helpers/knowledge-harness'
import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { createKnowledgeRepository, KnowledgeRepository } from '../electron/knowledge/repository'
import { inspectKnowledgeBackup, restoreKnowledgeBackup } from '../electron/knowledge/backup'
import {
  productKnowledgeHash,
  productSourceValue,
  productProtectedFactFingerprint,
} from '../electron/knowledge/product-pack'
import {
  productKnowledgePackageSchema,
  type ProductKnowledgePackage,
} from '../src/shared/contracts/product-knowledge'
import type { KnowledgeSource } from '../src/shared/contracts/knowledge'
import type { KnowledgeModelPort } from '../electron/knowledge-runtime'
import {
  createKnowledgeProductLearning,
  PRODUCT_FUSION_PROMPT,
} from '../electron/knowledge/product-learning'
import { PRODUCT_FUSION_LITERAL_GROUPS_VERSION } from '../electron/knowledge/product-fusion-groups'
import { knowledgeRequire } from '../electron/knowledge/node-loader'
const { DatabaseSync } = knowledgeRequire('node:sqlite') as typeof import('node:sqlite')

const cleanup: (() => void)[] = []
afterEach(() => {
  disposeKnowledgeResources(cleanup)
})
function updateSource(
  repo: ReturnType<typeof createKnowledgeRepository>,
  source: KnowledgeSource,
  text: string,
) {
  return repo.saveSource({
    id: source.id,
    expectedRevision: source.revision,
    kind: source.kind,
    storeId: source.storeId,
    bindingId: source.bindingId,
    label: source.label,
    removed: source.removed,
    locator: source.locator,
    assetIds: source.assetIds,
    text,
  })
}
function fixture() {
  const directory = createKnowledgeTestDirectory('product-package-')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  let time = 1000
  const repo = createKnowledgeRepository({ directory, workspaceId: 'test', now: () => time })
  cleanup.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '测试商品' })
  const root = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 'a',
    productId: 'p',
    title: '测试商品',
  })
  const source = repo.saveSource({
    kind: 'platform',
    storeId: 'a',
    bindingId: root.id,
    label: '平台静态资料',
    text: JSON.stringify({ title: '测试商品', weight: '20克', color: '黑色', skus: [] }),
  })
  const content = productKnowledgePackageSchema.parse({
    schemaVersion: 1,
    title: '测试商品',
    inputs: ['weight', 'color'].map((path, index) => ({
      id: `i${index}`,
      text: String(productSourceValue(source, [path])),
      kind: 'static',
      evidence: [
        {
          kind: 'source',
          sourceId: source.id,
          revision: source.revision,
          path: [path],
          fingerprint: productKnowledgeHash(productSourceValue(source, [path])),
        },
      ],
      anchors: [String(productSourceValue(source, [path]))],
    })),
    sections: [
      {
        id: 's',
        title: '商品特点',
        facts: [
          { id: 'f0', text: '重量20克', inputFactIds: ['i0'] },
          { id: 'f1', text: '颜色黑色', inputFactIds: ['i1'] },
        ],
      },
    ],
    coverage: [
      { inputFactId: 'i0', disposition: 'used', factIds: ['f0'] },
      { inputFactId: 'i1', disposition: 'used', factIds: ['f1'] },
    ],
  })
  const save = (value: ProductKnowledgePackage = content) =>
    repo.productPacks.saveDraft({
      bindingId: root.id,
      expectedRevision: repo.productPacks.getState(root.id).revision,
      inputFingerprint: productKnowledgeHash(value.inputs),
      content: value,
      validation: {
        status: 'passed',
        strategy: 'quick',
        errors: [],
        independentChecks: 0,
        repairs: 0,
        imageRevisits: 0,
        checkedContentHash: productKnowledgeHash(value),
        checkedInputFingerprint: productKnowledgeHash(value.inputs),
      },
    })
  const publish = () => {
    const draft = save()
    return repo.productPacks.publish(
      root.id,
      draft.id,
      repo.productPacks.getState(root.id).revision,
    )
  }
  return {
    directory,
    repo,
    root,
    source,
    content,
    save,
    publish,
    setTime: (value: number) => {
      time = value
    },
  }
}

it('正式快照不可变，来源某字段变更仅停对应事实，草稿保存不打断正式租约', () => {
  const f = fixture(),
    published = f.publish(),
    before = JSON.stringify(published)
  const first = f.repo.productPacks.project(f.root.id)
  expect(first.status).toBe('valid')
  expect(first.compactText).toContain('重量20克')
  f.save()
  expect(f.repo.productPacks.validateLease(first.lease!).valid).toBe(true)
  updateSource(
    f.repo,
    f.source,
    JSON.stringify({ title: '测试商品', weight: '21克', color: '黑色', skus: [] }),
  )
  const next = f.repo.productPacks.project(f.root.id)
  expect(next.status).toBe('limited')
  expect(next.invalidFacts.map((item) => item.factId)).toEqual(['f0'])
  expect(next.compactText).not.toContain('重量20克')
  expect(next.compactText).toContain('颜色黑色')
  expect(f.repo.productPacks.validateLease(first.lease!).valid).toBe(false)
  expect(JSON.stringify(f.repo.productPacks.read(f.root.id).published)).toBe(before)
})

it('审核使用当前草稿，撤回正式包后禁止重新发布旧版', () => {
  const f = fixture(),
    draft = f.save()
  expect(() => f.repo.productPacks.publish(f.root.id, draft.id, 0)).toThrow(/revision/)
  const released = f.repo.productPacks.publish(f.root.id, draft.id, 1)
  expect(released.review?.mode).toBe('manual')
  f.repo.productPacks.withdraw(f.root.id, 2)
  expect(f.repo.productPacks.project(f.root.id)).toMatchObject({
    authoritative: true,
    status: 'withdrawn',
    compactText: '',
  })
  expect(() => f.repo.productPacks.publish(f.root.id, released.id, 3)).toThrow(/审核草稿已变化/)
  expect(f.repo.productPacks.project(f.root.id).status).toBe('withdrawn')
})

it('重大身份变更保守阻断，不能用未知或删除SKU越过适用范围', () => {
  const f = fixture()
  f.publish()
  expect(f.repo.productPacks.project(f.root.id, 'unknown').status).toBe('blocked')
  updateSource(
    f.repo,
    f.source,
    JSON.stringify({ title: '另一个型号', weight: '20克', color: '黑色', skus: [] }),
  )
  expect(f.repo.productPacks.project(f.root.id).status).toBe('blocked')
})

it('覆盖引用、关键数字和人工保护不能用伪造覆盖映射绕过', () => {
  const f = fixture(),
    forged = structuredClone(f.content)
  forged.sections[0]!.facts[0]!.text = '重量任意'
  expect(() => f.save(forged)).toThrow(/遗漏/)
  forged.sections[0]!.facts[0]!.inputFactIds = ['i9']
  expect(() => f.save(forged)).toThrow(/未知|不一致/)
  const protectedContent = structuredClone(f.content)
  protectedContent.inputs[0]!.protected = true
  expect(() => f.save(protectedContent)).toThrow(/人工知识/)
})

it('外部编辑不能伪造校验或改变依据，明确人工审校后生成不同证书', () => {
  const f = fixture(),
    initial = f.save(),
    content = structuredClone(f.content)
  content.sections[0]!.facts[0]!.text = '商品的重量为20克'
  const request = {
    action: 'save' as const,
    storeId: 'a',
    draft: {
      bindingId: f.root.id,
      expectedRevision: 1,
      inputFingerprint: initial.inputFingerprint,
      content,
      validation: initial.validation,
    },
  }
  f.repo.productPacks.request(request)
  const draft = f.repo.productPacks.read(f.root.id).draft!
  expect(draft.validation.status).toBe('pending')
  expect(() => f.repo.productPacks.publish(f.root.id, draft.id, 2)).toThrow(/校验/)
  const view = f.repo.productPacks.request({
    action: 'publish',
    storeId: 'a',
    bindingId: f.root.id,
    draftId: draft.id,
    expectedRevision: 2,
    manualReviewEdits: true,
  })
  expect(view).toHaveProperty('published.review.manualEdits', true)
  expect(view).toHaveProperty('published.validation.status', 'pending')
  const malicious = structuredClone(request)
  malicious.draft.expectedRevision = 3
  malicious.draft.content.inputs[0]!.text = '篡改依据'
  expect(() => f.repo.productPacks.request(malicious)).toThrow(/先通过学习|不可改变/)
})

it('像素缓存保留重学依据，图片查看仅显示最新结果并排除私有缓存', () => {
  const f = fixture(),
    asset = f.repo.addAsset(Buffer.from('pixels'), { name: 'a.png', mimeType: 'image/png' })
  const imageSource = f.repo.saveSource({
    storeId: 'a',
    bindingId: f.root.id,
    kind: 'platform',
    label: '平台商品图片学习资料：carousel:1:',
    text: JSON.stringify({
      image: { sha256: asset.sha256, assetId: asset.id, download_status: 'saved' },
    }),
    assetIds: [asset.id],
  })
  const image = {
    schemaVersion: 1 as const,
    id: 'r1',
    cacheKey: 'k',
    contentHash: asset.sha256,
    assetId: asset.id,
    promptVersion: '1',
    preprocessingVersion: '1',
    modelFingerprint: 'model',
    contextFingerprint: '',
    status: 'complete' as const,
    rawResponse: 'raw',
    result: { facts: [{ text: '可见文字', kind: 'visible' as const, anchors: [] }], unknowns: [] },
    createdAt: 1000,
    finishReason: 'stop',
  }
  f.repo.productPacks.imageResults.put(image)
  expect(f.repo.productPacks.imageResults.put({ ...image, id: 'r2' }).id).toBe('r1')
  f.repo.productPacks.imageResults.put({ ...image, id: 'r2' }, { replace: true })
  f.repo.productPacks.imageResults.put({
    ...image,
    id: 'private',
    cacheKey: 'private',
    contextFingerprint: 'other-context',
  })
  expect(f.repo.productPacks.imageResults.get('k')?.id).toBe('r2')
  expect(f.repo.productPacks.images(f.root.id).map((row) => row.id)).toEqual(['r2'])
  expect(
    f.repo.productPacks.inputCurrent(
      {
        id: 'i',
        kind: 'image',
        text: '可见文字',
        skuIds: [],
        protected: false,
        anchors: [],
        evidence: [
          {
            kind: 'image',
            resultId: 'r1',
            sourceId: imageSource.id,
            revision: imageSource.revision,
            imageSha256: asset.sha256,
            bindingId: f.root.id,
          },
        ],
      },
      f.root.id,
    ),
  ).toBe(true)
  const replaced = f.repo.addAsset(Buffer.from('different-image'), {
    name: 'other.png',
    mimeType: 'image/png',
  })
  const body = JSON.parse(imageSource.text) as { image: { assetId: string } }
  body.image.assetId = replaced.id
  f.repo.saveSource({
    id: imageSource.id,
    expectedRevision: imageSource.revision,
    kind: 'platform',
    storeId: 'a',
    bindingId: f.root.id,
    label: imageSource.label,
    text: JSON.stringify(body),
    assetIds: [replaced.id],
  })
  expect(
    f.repo.productPacks.inputCurrent(
      {
        id: 'bad',
        kind: 'image',
        text: '旧图',
        skuIds: [],
        protected: false,
        anchors: [],
        evidence: [
          {
            kind: 'image',
            resultId: 'r1',
            sourceId: imageSource.id,
            revision: imageSource.revision,
            imageSha256: asset.sha256,
            bindingId: f.root.id,
          },
        ],
      },
      f.root.id,
    ),
  ).toBe(false)
})

it('全库与本店备份包含包历史/审核和指针，恢复后可以重新验证租约', () => {
  const f = fixture()
  f.publish()
  const backup = f.repo.createBackup(f.directory, { storeId: 'a' })
  expect(inspectKnowledgeBackup(backup.directory).scope?.kind).toBe('store')
  const target = createKnowledgeTestDirectory('product-package-restore-')
  cleanup.push(() => rmSync(target, { recursive: true, force: true }))
  const destination = createKnowledgeRepository({ directory: target, workspaceId: 'restored' })
  const targetRoot = destination.bindProduct({
    canonicalId: destination.saveCanonical({ title: '测试商品' }).id,
    storeId: 'a',
    productId: 'p',
  })
  destination.dispose()
  restoreKnowledgeBackup({ directory: target, backupDirectory: backup.directory })
  const restored = createKnowledgeRepository({ directory: target, workspaceId: 'restored' })
  cleanup.push(() => restored.dispose())
  expect(restored.productPacks.project(targetRoot.id).status).toBe('valid')
  expect(storedKnowledgePackageIds(target, targetRoot.id)).toHaveLength(2)
})

it('旧三库首次升级前保存完整可恢复副本，正常重复启动不重复备份', () => {
  const f = fixture()
  f.repo.dispose()
  const old = new DatabaseSync(join(f.directory, 'knowledge.sqlite'))
  old.exec(
    "DROP TABLE product_knowledge_versions; DROP TABLE image_learning_results; DELETE FROM metadata WHERE key='product-pack-storage-v1';",
  )
  old.close()
  const upgraded = createKnowledgeRepository({ directory: f.directory, workspaceId: 'upgrade' })
  const backupRoot = join(f.directory, 'knowledge-migrations', 'before-product-pack')
  const files = readdirSync(backupRoot)
  expect(files).toHaveLength(1)
  expect(
    inspectKnowledgeBackup(join(backupRoot, files[0]!)).files.some(
      (item) => item.path === 'knowledge.sqlite',
    ),
  ).toBe(true)
  expect(upgraded.getSource(f.source.id)?.text).toBe(f.source.text)
  upgraded.dispose()
  const reopened = createKnowledgeRepository({ directory: f.directory, workspaceId: 'reopen' })
  cleanup.push(() => reopened.dispose())
  expect(readdirSync(backupRoot)).toEqual(files)
})

it('本店和同款备份保留像素依据闭包，隔离恢复后不借用旧资产身份', () => {
  const f = fixture()
  const asset = f.repo.addAsset(Buffer.from('image-proof'), {
    name: 'proof.png',
    mimeType: 'image/png',
  })
  const source = f.repo.saveSource({
    kind: 'platform',
    storeId: 'a',
    bindingId: f.root.id,
    label: '平台商品图片学习资料：detail:1:',
    assetIds: [asset.id],
    text: JSON.stringify({
      image: {
        assetId: asset.id,
        sha256: asset.sha256,
        download_status: 'saved',
        image_path: 'images/detail_01.png',
      },
    }),
  })
  f.repo.productPacks.imageResults.put({
    schemaVersion: 1,
    id: 'image-proof',
    cacheKey: 'image-proof-key',
    contentHash: asset.sha256,
    assetId: asset.id,
    promptVersion: '1',
    preprocessingVersion: '1',
    modelFingerprint: 'm',
    contextFingerprint: '',
    status: 'complete',
    rawResponse: '原始识图结果',
    result: { facts: [{ text: '包装含2张', kind: 'visible', anchors: ['2张'] }], unknowns: [] },
    createdAt: 1000,
    finishReason: 'stop',
  })
  const content = structuredClone(f.content)
  content.inputs.push({
    id: 'image-input',
    text: '包装含2张',
    kind: 'image',
    skuIds: [],
    protected: false,
    anchors: ['2张'],
    evidence: [
      {
        kind: 'image',
        sourceId: source.id,
        revision: source.revision,
        resultId: 'image-proof',
        imageSha256: asset.sha256,
        bindingId: f.root.id,
      },
    ],
  })
  content.sections[0]!.facts.push({
    id: 'image-fact',
    text: '包装含2张',
    skuIds: [],
    inputFactIds: ['image-input'],
    risk: 'normal',
    protected: false,
    conditions: [],
    exceptions: [],
    steps: [],
  })
  content.coverage.push({
    inputFactId: 'image-input',
    disposition: 'used',
    factIds: ['image-fact'],
    reason: '',
  })
  const draft = f.save(content)
  f.repo.productPacks.publish(f.root.id, draft.id, 1)
  const family = f.repo.createBackup(f.directory, { canonicalId: f.root.canonicalId })
  expect(
    inspectKnowledgeBackup(family.directory).files.some(
      (file) => file.path === `assets/${asset.sha256}`,
    ),
  ).toBe(true)
  const store = f.repo.createBackup(f.directory, { storeId: 'a' })
  const target = createKnowledgeTestDirectory('package-image-restore-')
  cleanup.push(() => rmSync(target, { recursive: true, force: true }))
  const before = createKnowledgeRepository({ directory: target, workspaceId: 'before' })
  const targetRoot = before.bindProduct({
    canonicalId: before.saveCanonical({ title: '测试商品' }).id,
    storeId: 'a',
    productId: 'p',
  })
  before.dispose()
  restoreKnowledgeBackup({ directory: target, backupDirectory: store.directory })
  const restored = createKnowledgeRepository({ directory: target, workspaceId: 'restored' })
  cleanup.push(() => restored.dispose())
  expect(restored.productPacks.project(targetRoot.id).compactText).toContain('包装含2张')
  expect(restored.productPacks.project(targetRoot.id).status).toBe('valid')
  expect(restored.productPacks.images(targetRoot.id)[0]!.assetId).not.toBe(asset.id)
  expect(
    inspectKnowledgeBackup(restored.createBackup(target, { storeId: 'a' }).directory).scope?.kind,
  ).toBe('store')
})

it('大包不驻留有界缓存，普通包保留有限商品/版本域', () => {
  const f = fixture()
  const value = '完整材料说明。'.repeat(5000)
  const source = f.repo.saveSource({
    kind: 'document',
    storeId: 'a',
    bindingId: f.root.id,
    label: '大包原料',
    text: value,
  })
  const content = productKnowledgePackageSchema.parse({
    schemaVersion: 1,
    title: '测试商品',
    inputs: Array.from({ length: 50 }, (_, index) => ({
      id: `input-${index}`,
      text: value,
      kind: 'static',
      evidence: [
        {
          kind: 'source',
          sourceId: source.id,
          revision: source.revision,
          path: [],
          fingerprint: productKnowledgeHash(value),
        },
      ],
    })),
    sections: [
      {
        id: 'large',
        title: '完整说明',
        facts: Array.from({ length: 50 }, (_, index) => ({
          id: `fact-${index}`,
          text: value,
          inputFactIds: [`input-${index}`],
        })),
      },
    ],
    coverage: Array.from({ length: 50 }, (_, index) => ({
      inputFactId: `input-${index}`,
      disposition: 'used',
      factIds: [`fact-${index}`],
    })),
  })
  const draft = f.save(content)
  f.repo.productPacks.publish(f.root.id, draft.id, 1)
  expect(f.repo.productPacks.project(f.root.id).compactText).toContain('完整材料说明')
  expect(f.repo.productPacks.cacheStats()).toMatchObject({ projections: 0, rendered: 0 })
})

it('启用和撤回新包后旧静态商品知识不能复活，动态价格保持原守卫', () => {
  const f = fixture()
  for (const field of ['fact', 'price'] as const) {
    const entry = f.repo.saveDraft({
      scope: { kind: 'binding', bindingId: f.root.id },
      question: field === 'fact' ? '重量' : '价格',
      answer: field === 'fact' ? '20克' : '20元',
      field,
    })
    f.repo.publish({
      entryId: entry.id,
      expectedDraftRevision: entry.revision,
      expectedSourceRevisions: {},
    })
  }
  expect(
    f.repo
      .resolveKnowledge({ storeId: 'a', productId: 'p', query: '重量' })
      .citations.some((row) => row.field === 'fact'),
  ).toBe(true)
  f.publish()
  expect(
    f.repo
      .resolveKnowledge({ storeId: 'a', productId: 'p', query: '' })
      .citations.map((row) => row.field),
  ).toEqual(['price'])
  f.repo.productPacks.withdraw(f.root.id, 2)
  expect(
    f.repo
      .resolveKnowledge({ storeId: 'a', productId: 'p', query: '' })
      .citations.map((row) => row.field),
  ).toEqual(['price'])
})

it('人工依据后来改属他店时，本店备份只保留旧审计且不带入他店新正文', () => {
  const f = fixture()
  const entry = f.repo.saveDraft({
    scope: { kind: 'binding', bindingId: f.root.id },
    question: '人工参数',
    answer: '人工核实20克',
    origin: 'manual',
  })
  f.repo.publish({
    entryId: entry.id,
    expectedDraftRevision: entry.revision,
    expectedSourceRevisions: {},
  })
  const content = structuredClone(f.content)
  content.inputs.push({
    id: 'manual',
    text: entry.answer,
    kind: 'manual',
    skuIds: [],
    protected: true,
    anchors: ['20克'],
    evidence: [
      {
        kind: 'manual',
        entryId: entry.id,
        revision: entry.revision,
        fingerprint: productKnowledgeHash({
          question: entry.question,
          answer: entry.answer,
          scope: entry.scope,
        }),
      },
    ],
  })
  content.sections[0]!.facts.push({
    id: 'manual-fact',
    text: entry.answer,
    skuIds: [],
    inputFactIds: ['manual'],
    risk: 'normal',
    protected: true,
    conditions: [],
    exceptions: [],
    steps: [],
  })
  content.coverage.push({
    inputFactId: 'manual',
    disposition: 'used',
    factIds: ['manual-fact'],
    reason: '',
  })
  const draft = f.save(content)
  f.repo.productPacks.publish(f.root.id, draft.id, 1)
  const changed = f.repo.saveDraft({
    id: entry.id,
    expectedRevision: entry.revision,
    scope: { kind: 'store', storeId: 'b' },
    question: '他店私有',
    answer: '不得进入A的私有新正文',
  })
  f.repo.publish({
    entryId: changed.id,
    expectedDraftRevision: changed.revision,
    expectedSourceRevisions: {},
  })
  const backup = f.repo.createBackup(f.directory, { storeId: 'a' })
  expect(inspectKnowledgeBackup(backup.directory).scope?.kind).toBe('store')
  const db = new DatabaseSync(join(backup.directory, 'knowledge.sqlite'), { readOnly: true })
  try {
    const row = db.prepare('SELECT body FROM entries WHERE id=?').get(entry.id) as { body: string }
    expect(row.body).not.toContain('不得进入A的私有新正文')
    expect(JSON.parse(row.body)).toMatchObject({ status: 'withdrawn', approved: null })
  } finally {
    db.close()
  }
})

it('恢复启用包之前的旧备份仍保留禁止旧静态兜底的权威墓碑', () => {
  const f = fixture(),
    old = f.repo.createBackup(f.directory)
  f.publish()
  f.repo.dispose()
  restoreKnowledgeBackup({ directory: f.directory, backupDirectory: old.directory })
  const restored = createKnowledgeRepository({
    directory: f.directory,
    workspaceId: 'restored-old',
  })
  cleanup.push(() => restored.dispose())
  expect(restored.productPacks.project(f.root.id)).toMatchObject({
    authoritative: true,
    status: 'withdrawn',
    compactText: '',
  })
})

it('服务规则到期立即退出缓存，只有同值且完整的新快照能刷新时效证明', () => {
  const f = fixture()
  f.repo.saveSettings({ dynamicTtlMinutes: 1 })
  const commitments = [{ name: '发货规则', value: '48小时内' }]
  const source = f.repo.saveSource({
    kind: 'platform',
    storeId: 'a',
    bindingId: f.root.id,
    label: '平台服务与配送资料',
    text: JSON.stringify({ productId: 'p', capturedAt: 1000, serviceCommitments: commitments }),
  })
  const content = structuredClone(f.content)
  content.inputs.push({
    id: 'service',
    text: '48小时内',
    kind: 'service',
    skuIds: [],
    protected: false,
    anchors: ['48小时'],
    evidence: [
      {
        kind: 'source',
        sourceId: source.id,
        revision: source.revision,
        path: ['serviceCommitments', 0, 'value'],
        fingerprint: productKnowledgeHash('48小时内'),
      },
    ],
  })
  content.sections[0]!.facts.push({
    id: 'service-fact',
    text: '采集规则48小时内',
    skuIds: [],
    inputFactIds: ['service'],
    risk: 'normal',
    protected: false,
    conditions: [],
    exceptions: [],
    steps: [],
  })
  content.coverage.push({
    inputFactId: 'service',
    disposition: 'used',
    factIds: ['service-fact'],
    reason: '',
  })
  const draft = f.save(content)
  f.repo.productPacks.publish(f.root.id, draft.id, 1)
  const valid = f.repo.productPacks.project(f.root.id)
  expect(valid.compactText).toContain('采集规则48小时内')
  f.setTime(61000)
  expect(f.repo.productPacks.project(f.root.id).compactText).not.toContain('48小时内')
  expect(f.repo.productPacks.validateLease(valid.lease!).valid).toBe(false)
  f.setTime(62000)
  const coverage = Object.fromEntries(
    ['basic', 'attributes', 'description', 'services', 'shipping'].map((key) => [
      key,
      { status: 'captured', source: 'test', reason: '' },
    ]),
  )
  f.repo.saveSource({
    kind: 'platform',
    storeId: 'a',
    bindingId: f.root.id,
    label: '完整商品快照',
    text: JSON.stringify({
      productId: 'p',
      title: '测试商品',
      merchantCode: '',
      description: '',
      attributes: [],
      images: [],
      skus: [],
      serviceCommitments: commitments,
      capturedAt: 62000,
      sourceUrl: 'https://example.com/p',
      detailStatus: 'complete',
      collectionCoverage: coverage,
    }),
  })
  expect(f.repo.productPacks.project(f.root.id).compactText).toContain('采集规则48小时内')
  expect(f.repo.getSource(source.id)?.revision).toBe(source.revision)
})

it('人工知识到期或删除后立即失效，删除后保留知识包备份所需的历史依据', () => {
  const f = fixture()
  const manual = f.repo.saveDraft({
    scope: { kind: 'binding', bindingId: f.root.id },
    question: '临时人工核实',
    answer: '人工核实20克',
    expiresAt: 2000,
  })
  f.repo.publish({
    entryId: manual.id,
    expectedDraftRevision: manual.revision,
    expectedSourceRevisions: {},
  })
  const content = structuredClone(f.content)
  content.inputs.push({
    id: 'expiring',
    text: manual.answer,
    kind: 'manual',
    skuIds: [],
    protected: true,
    anchors: ['20克'],
    evidence: [
      {
        kind: 'manual',
        entryId: manual.id,
        revision: manual.revision,
        fingerprint: productKnowledgeHash({
          question: manual.question,
          answer: manual.answer,
          scope: manual.scope,
        }),
      },
    ],
  })
  content.sections[0]!.facts.push({
    id: 'expiring-fact',
    text: manual.answer,
    skuIds: [],
    inputFactIds: ['expiring'],
    risk: 'normal',
    protected: true,
    conditions: [],
    exceptions: [],
    steps: [],
  })
  content.coverage.push({
    inputFactId: 'expiring',
    disposition: 'used',
    factIds: ['expiring-fact'],
    reason: '',
  })
  const draft = f.save(content)
  f.repo.productPacks.publish(f.root.id, draft.id, 1)
  const lease = f.repo.productPacks.project(f.root.id).lease!
  expect(
    f.repo.productPacks
      .project(f.root.id)
      .invalidFacts.some((fact) => fact.factId === 'expiring-fact'),
  ).toBe(false)
  const revision = f.repo.revision
  f.setTime(2000)
  expect(f.repo.revision).toBe(revision)
  expect(
    f.repo.productPacks
      .project(f.root.id)
      .invalidFacts.some((fact) => fact.factId === 'expiring-fact'),
  ).toBe(true)
  expect(f.repo.productPacks.validateLease(lease).valid).toBe(false)
  f.repo.execute({ type: 'delete-entry', entryId: manual.id, expectedRevision: manual.revision })
  expect(f.repo.getEntry(manual.id)).toBeNull()
  expect(f.repo.entryVersions(manual.id)).toMatchObject([
    { reviewed: true, version: { id: manual.id } },
  ])
  expect(f.repo.productPacks.project(f.root.id).compactText).not.toContain(manual.answer)
  const family = f.repo.createBackup(f.directory, { canonicalId: f.root.canonicalId })
  expect(inspectKnowledgeBackup(family.directory).scope?.kind).toBe('family')
  const store = f.repo.createBackup(f.directory, { storeId: 'a' })
  expect(inspectKnowledgeBackup(store.directory).scope?.kind).toBe('store')
  const target = createKnowledgeTestDirectory('package-deleted-entry-restore-')
  cleanup.push(() => rmSync(target, { recursive: true, force: true }))
  createKnowledgeRepository({ directory: target, workspaceId: 'before' }).dispose()
  restoreKnowledgeBackup({ directory: target, backupDirectory: store.directory })
  const restored = createKnowledgeRepository({ directory: target, workspaceId: 'restored' })
  cleanup.push(() => restored.dispose())
  const binding = restored.listBindings().find((item) => item.storeId === 'a' && !item.skuId)!
  expect(restored.productKnowledgePoints(binding)).toEqual([])
  expect(restored.productPacks.project(binding.id).compactText).not.toContain(manual.answer)
})

it('SKU按业务ID定位，新增及重排不误停原规格，删除和新增未审核规格保持关闭', () => {
  const f = fixture()
  f.repo.bindProduct({ canonicalId: f.root.canonicalId, storeId: 'a', productId: 'p', skuId: 'B' })
  const specs = [{ name: '尺寸', value: '大号' }]
  const source = updateSource(
    f.repo,
    f.source,
    JSON.stringify({
      title: '测试商品',
      weight: '20克',
      color: '黑色',
      skus: [{ skuId: 'B', specs }],
    }),
  )
  const content = structuredClone(f.content)
  content.coveredSkuIds = ['B']
  content.inputs.push({
    id: 'sku-B',
    text: 'B规格大号',
    kind: 'sku',
    skuIds: ['B'],
    protected: false,
    anchors: ['大号'],
    evidence: [
      {
        kind: 'source',
        sourceId: source.id,
        revision: source.revision,
        path: ['skus', '@skuId=B', 'specs'],
        fingerprint: productKnowledgeHash(specs),
      },
    ],
  })
  content.sections[0]!.facts.push({
    id: 'B',
    text: 'B规格大号',
    skuIds: ['B'],
    inputFactIds: ['sku-B'],
    risk: 'normal',
    protected: false,
    conditions: [],
    exceptions: [],
    steps: [],
  })
  content.coverage.push({ inputFactId: 'sku-B', disposition: 'used', factIds: ['B'], reason: '' })
  const draft = f.save(content)
  f.repo.productPacks.publish(f.root.id, draft.id, 1)
  f.repo.bindProduct({ canonicalId: f.root.canonicalId, storeId: 'a', productId: 'p', skuId: 'A' })
  const changed = updateSource(
    f.repo,
    source,
    JSON.stringify({
      title: '测试商品',
      weight: '20克',
      color: '黑色',
      skus: [
        { skuId: 'A', specs: [] },
        { skuId: 'B', specs },
      ],
    }),
  )
  expect(f.repo.productPacks.project(f.root.id, 'B').status).toBe('valid')
  expect(f.repo.productPacks.project(f.root.id, 'A').status).toBe('blocked')
  updateSource(
    f.repo,
    changed,
    JSON.stringify({
      title: '测试商品',
      weight: '20克',
      color: '黑色',
      skus: [{ skuId: 'A', specs: [] }],
    }),
  )
  expect(f.repo.productPacks.project(f.root.id, 'B').status).toBe('blocked')
})

it('有新包数据的备份使用v2并拒绝伪装为旧恢复器可接受的v1', () => {
  const f = fixture()
  expect(f.repo.createBackup(f.directory).version).toBe(1)
  f.publish()
  const backup = f.repo.createBackup(f.directory)
  expect(backup.version).toBe(2)
  expect(inspectKnowledgeBackup(backup.directory).version).toBe(2)
  const path = join(backup.directory, 'manifest.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as { version: number }
  manifest.version = 1
  writeFileSync(path, JSON.stringify(manifest))
  expect(() => inspectKnowledgeBackup(backup.directory)).toThrow(/v2/)
})

it('根商品图片出现未知变化时保守停包，URL和位置变化保持相同像素作用域', () => {
  const f = fixture()
  const asset = f.repo.addAsset(Buffer.from('original-pixels'), {
    name: 'p.png',
    mimeType: 'image/png',
  })
  const source = f.repo.saveSource({
    storeId: 'a',
    bindingId: f.root.id,
    kind: 'platform',
    label: '平台商品图片学习资料：carousel:1:',
    assetIds: [asset.id],
    text: JSON.stringify({
      image: {
        sha256: asset.sha256,
        assetId: asset.id,
        download_status: 'saved',
        position: 1,
        url: 'https://example.com/a',
      },
    }),
  })
  f.publish()
  const moved = updateSource(
    f.repo,
    source,
    JSON.stringify({
      image: {
        sha256: asset.sha256,
        assetId: asset.id,
        download_status: 'saved',
        position: 2,
        url: 'https://example.com/b',
      },
    }),
  )
  expect(f.repo.productPacks.project(f.root.id).status).toBe('valid')
  const replacement = f.repo.addAsset(Buffer.from('new-safety-note'), {
    name: 'new.png',
    mimeType: 'image/png',
  })
  f.repo.saveSource({
    id: moved.id,
    expectedRevision: moved.revision,
    kind: 'platform',
    storeId: 'a',
    bindingId: f.root.id,
    label: moved.label,
    text: JSON.stringify({
      image: { sha256: replacement.sha256, assetId: replacement.id, download_status: 'saved' },
    }),
    assetIds: [replacement.id],
  })
  expect(f.repo.productPacks.project(f.root.id)).toMatchObject({
    status: 'blocked',
    compactText: '',
  })
})

it('只有店铺人工知识的旧库也先完整备份，备份失败不创建新表', () => {
  const directory = createKnowledgeTestDirectory('package-store-only-')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const before = createKnowledgeRepository({ directory, workspaceId: 'before' })
  const draft = before.saveDraft({
    scope: { kind: 'store', storeId: 'a' },
    question: '人工规则',
    answer: '人工原文',
  })
  before.publish({
    entryId: draft.id,
    expectedDraftRevision: draft.revision,
    expectedSourceRevisions: {},
  })
  before.dispose()
  const old = new DatabaseSync(join(directory, 'knowledge.sqlite'))
  old.exec(
    "DROP TABLE product_knowledge_versions; DROP TABLE image_learning_results; DELETE FROM metadata WHERE key='product-pack-storage-v1';",
  )
  old.close()
  const failure = vi.spyOn(KnowledgeRepository.prototype, 'createBackup').mockImplementation(() => {
    throw Error('模拟备份失败')
  })
  try {
    expect(() => createKnowledgeRepository({ directory, workspaceId: 'failed' })).toThrow(
      /备份失败/,
    )
  } finally {
    failure.mockRestore()
  }
  const check = new DatabaseSync(join(directory, 'knowledge.sqlite'), { readOnly: true })
  try {
    expect(
      check
        .prepare(
          "SELECT name FROM sqlite_master WHERE name IN ('image_learning_results','product_knowledge_versions')",
        )
        .all(),
    ).toHaveLength(0)
    expect(check.prepare('SELECT body FROM entries').all()).toHaveLength(1)
  } finally {
    check.close()
  }
  const migrated = createKnowledgeRepository({ directory, workspaceId: 'migrated' })
  cleanup.push(() => migrated.dispose())
  const names = readdirSync(join(directory, 'knowledge-migrations', 'before-product-pack'))
  expect(names).toHaveLength(1)
  expect(
    inspectKnowledgeBackup(
      join(directory, 'knowledge-migrations', 'before-product-pack', names[0]!),
    ).version,
  ).toBe(1)
})

it('SKU图片未知变化只阻断相应规格及未明确规格，不阻断另一已知规格', () => {
  const f = fixture()
  const a = f.repo.bindProduct({
    canonicalId: f.root.canonicalId,
    storeId: 'a',
    productId: 'p',
    skuId: 'A',
  })
  f.repo.bindProduct({ canonicalId: f.root.canonicalId, storeId: 'a', productId: 'p', skuId: 'B' })
  updateSource(
    f.repo,
    f.source,
    JSON.stringify({
      title: '测试商品',
      weight: '20克',
      color: '黑色',
      skus: [{ skuId: 'A' }, { skuId: 'B' }],
    }),
  )
  const asset = f.repo.addAsset(Buffer.from('SKU-A'), { name: 'a.png', mimeType: 'image/png' })
  const source = f.repo.saveSource({
    kind: 'platform',
    storeId: 'a',
    bindingId: a.id,
    label: '平台商品图片学习资料：sku:1:A',
    assetIds: [asset.id],
    text: JSON.stringify({
      image: { sha256: asset.sha256, assetId: asset.id, download_status: 'saved' },
    }),
  })
  const content = structuredClone(f.content)
  content.coveredSkuIds = ['A', 'B']
  const draft = f.save(content)
  f.repo.productPacks.publish(f.root.id, draft.id, 1)
  const other = f.repo.addAsset(Buffer.from('SKU-A changed'), {
    name: 'new.png',
    mimeType: 'image/png',
  })
  f.repo.saveSource({
    id: source.id,
    expectedRevision: source.revision,
    kind: 'platform',
    storeId: 'a',
    bindingId: a.id,
    label: source.label,
    text: JSON.stringify({
      image: { sha256: other.sha256, assetId: other.id, download_status: 'saved' },
    }),
    assetIds: [other.id],
  })
  expect(f.repo.productPacks.project(f.root.id, 'A').status).toBe('blocked')
  expect(f.repo.productPacks.project(f.root.id, 'B').status).toBe('valid')
  expect(f.repo.productPacks.project(f.root.id).status).toBe('blocked')
})

it('当前正式人工保护的正文/条件/步骤变化必须另行明确人工审校，草稿可供审阅', () => {
  const f = fixture(),
    protectedContent = structuredClone(f.content)
  protectedContent.sections[0]!.facts[0]!.protected = true
  const initial = f.save(protectedContent)
  const formal = f.repo.productPacks.publish(f.root.id, initial.id, 1)
  const content = structuredClone(protectedContent)
  content.sections[0]!.facts[0]!.conditions = ['仅适用于已核实的规格']
  const draft = f.save(content)
  expect(() => f.repo.productPacks.publish(f.root.id, draft.id, 3)).toThrow(/人工保护/)
  const view = f.repo.productPacks.request({
    action: 'publish',
    storeId: 'a',
    bindingId: f.root.id,
    draftId: draft.id,
    expectedRevision: 3,
    manualReviewEdits: true,
  })
  expect(view).toHaveProperty('published.review.protectedChangesFromVersionId', formal.id)
})

it('正式保护事实以包证书和原始叶子保存，发布后不自失效且可范围备份', () => {
  const f = fixture(),
    content = structuredClone(f.content)
  const fact = content.sections[0]!.facts[0]!
  fact.protected = true
  const draft = f.save(content),
    first = f.repo.productPacks.publish(f.root.id, draft.id, 1)
  content.inputs.push({
    id: 'protected-prior',
    text: fact.text,
    kind: 'manual',
    skuIds: [],
    anchors: ['20克'],
    protected: true,
    evidence: [
      ...content.inputs[0]!.evidence,
      {
        kind: 'package',
        bindingId: f.root.id,
        versionId: first.id,
        factId: fact.id,
        fingerprint: productProtectedFactFingerprint(fact),
      },
    ],
    conditions: [...fact.conditions],
    exceptions: [...fact.exceptions],
    steps: [...fact.steps],
  })
  fact.inputFactIds.push('protected-prior')
  content.coverage.push({
    inputFactId: 'protected-prior',
    disposition: 'used',
    factIds: [fact.id],
    reason: '',
  })
  const next = f.save(content)
  f.repo.productPacks.publish(f.root.id, next.id, 3)
  expect(f.repo.productPacks.project(f.root.id).status).toBe('valid')
  expect(
    inspectKnowledgeBackup(f.repo.createBackup(f.directory, { storeId: 'a' }).directory).version,
  ).toBe(2)
})

it('实际结构纠正缓存可完整备份恢复，保留安全元数据并按实际请求指纹命中', async () => {
  const f = fixture()
  let attempts = 0
  const complete = vi.fn<KnowledgeModelPort['complete']>(async (input) => {
    expect(input.messages[0]?.content).toBe(PRODUCT_FUSION_PROMPT)
    const payload = JSON.parse(String(input.messages[1]?.content)) as {
      inputFacts: ProductKnowledgePackage['inputs']
    }
    const candidate = {
      title: '测试商品',
      sections: [
        {
          id: 's',
          title: '已取得资料',
          facts: payload.inputFacts.map((fact, index) => ({
            id: `f${index}`,
            text: fact.text,
            skuIds: fact.skuIds,
            inputFactIds: [fact.id],
            protected: fact.protected,
            conditions: fact.conditions ?? [],
            exceptions: fact.exceptions ?? [],
            steps: fact.steps ?? [],
            risk: 'normal',
          })),
        },
      ],
      conflicts: [],
      unknowns: [],
      coverage: payload.inputFacts.map((fact, index) => ({
        inputFactId: fact.id,
        disposition: 'used',
        factIds: [`f${index}`],
        reason: '',
      })),
    }
    attempts++
    // 模拟首个已收到的schema失败；下一请求必须是真实追加约束的唯一纠正，未连接外部服务。
    const response =
      attempts === 1
        ? JSON.stringify({ ...candidate, unknowns: [{ text: '只用于触发字段类型错误' }] })
        : JSON.stringify(candidate)
    input.onCompletionMetadata?.({
      finishReason: 'stop',
      usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30, reasoningTokens: 0 },
      response: { contentChars: response.length, reasoningChars: 0 },
    })
    return response
  })
  const makeLearner = (repo: KnowledgeRepository, modelComplete: KnowledgeModelPort['complete']) =>
    createKnowledgeProductLearning({
      // 此缓存/备份夹具保留原V3引用返回及V12纠正协议，不冒充新coverage图响应。
      fusionWireVersion: PRODUCT_FUSION_LITERAL_GROUPS_VERSION,
      repository: repo,
      model: {
        identity: () => 'cache-backup-model',
        modelMode: () => 'local',
        vision: () => ({ supported: true, reason: '', maxImages: 1 }),
        complete: modelComplete,
      },
      getStore: () => ({ id: 'a', platform: 'pdd-web' }),
      assertActive() {},
      changed() {},
    })
  const learner = makeLearner(f.repo, complete)
  cleanup.push(() => learner.dispose())
  const estimate = await learner.estimate({
    storeId: 'a',
    bindingId: f.root.id,
    mode: 'quick',
    autoRetry: true,
    unlimitedCalls: true,
  })
  const started = await learner.start('a', f.root.id, estimate.estimateId)
  await vi.waitFor(() => expect(f.repo.getJob(started.jobId)?.status).toBe('succeeded'), {
    timeout: 10000,
  })
  expect(complete).toHaveBeenCalledTimes(2)
  const key = `product-stage-cache:${f.root.id}`
  const original = f.repo.getMetadata(key)!
  const entries = JSON.parse(original) as {
    fingerprint: string
    logicalFingerprint: string
    outputTokens: number
    contractFeedback?: string
    contractResponseKey?: string
    contractResponseHash?: string
    metadata: {
      finishReason: string
      usage: {
        inputTokens: number
        outputTokens: number
        totalTokens: number
        reasoningTokens: number
      }
      response: { contentChars: number; reasoningChars: number }
    }
  }[]
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({
    contractFeedback: expect.stringContaining('unknowns'),
    outputTokens: 4096,
    metadata: { usage: { reasoningTokens: 0 }, response: { reasoningChars: 0 } },
  })
  expect(entries[0]!.fingerprint).not.toBe(entries[0]!.logicalFingerprint)
  const responseKey = entries[0]!.contractResponseKey,
    responseHash = entries[0]!.contractResponseHash
  expect(responseKey).toMatch(/^product-learning-rejected:[a-f0-9-]{36}:(?:automatic:\d+|\d+)$/u)
  expect(responseHash).toMatch(/^[a-f0-9]{64}$/u)
  if (!responseKey || !responseHash) throw Error('V12实际纠正缓存未保存原文指针及hash')
  const originalArchive = f.repo.getMetadata(responseKey)
  expect(originalArchive).not.toBeNull()
  if (!originalArchive) throw Error('实际纠正缓存的原响应未归档')
  const rejected = JSON.parse(originalArchive) as { response: string }
  expect(createHash('sha256').update(rejected.response, 'utf8').digest('hex')).toBe(responseHash)
  const actualCorrection = complete.mock.calls[1]![0].messages.filter(
    (message) => message.role === 'user' && typeof message.content === 'string',
  )
    .map((message) => JSON.parse(String(message.content)) as Record<string, unknown>)
    .find((message) => message.purpose === 'json-contract-correction')
  expect(actualCorrection?.rejectedResponse).toBe(rejected.response)
  expect(actualCorrection?.rejectedResponseSha256).toBe(responseHash)
  const backup = f.repo.createBackup(f.directory)
  expect(inspectKnowledgeBackup(backup.directory).version).toBe(2)
  const directory = join(f.directory, 'restored-corrected-cache')
  restoreKnowledgeBackup({ directory, backupDirectory: backup.directory })
  const restored = createKnowledgeRepository({ directory, workspaceId: 'restored-corrected-cache' })
  cleanup.push(() => restored.dispose())
  expect(restored.getMetadata(key)).toBe(original)
  expect(restored.getMetadata(responseKey)).toBe(originalArchive)
  const restoredRaw = (JSON.parse(restored.getMetadata(responseKey)!) as { response: string })
    .response
  expect(Buffer.from(restoredRaw, 'utf8')).toEqual(Buffer.from(rejected.response, 'utf8'))
  expect(createHash('sha256').update(restoredRaw, 'utf8').digest('hex')).toBe(responseHash)
  const neverComplete = vi.fn<KnowledgeModelPort['complete']>(async () => {
    throw Error('只估算缓存，不应请求模型')
  })
  const reader = makeLearner(restored, neverComplete)
  cleanup.push(() => reader.dispose())
  // 改用standard，避免quick包版本的整体复用掩盖阶段缓存是否实际命中。
  expect(
    (await reader.estimate({ storeId: 'a', bindingId: f.root.id, mode: 'standard' })).stages.fusion,
  ).toBe(0)
  const mismatch = structuredClone(entries)
  mismatch[0]!.fingerprint = `${entries[0]!.fingerprint.startsWith('0') ? '1' : '0'}${entries[0]!.fingerprint.slice(1)}`
  restored.setMetadata(key, JSON.stringify(mismatch))
  expect(
    (await reader.estimate({ storeId: 'a', bindingId: f.root.id, mode: 'standard' })).stages.fusion,
  ).toBe(1)
  expect(neverComplete).not.toHaveBeenCalled()
  // 格式坏指纹、越界预算/反馈、用量/字符计数及陌生字段仍在备份预检拒绝，不放宽为passthrough。
  const invalid = [
    { ...entries[0], fingerprint: 'invalid-hash' },
    { ...entries[0], logicalFingerprint: 'invalid-hash' },
    { ...entries[0], outputTokens: 0 },
    { ...entries[0], contractFeedback: '字'.repeat(5001) },
    {
      ...entries[0],
      metadata: {
        ...entries[0]!.metadata,
        usage: { ...entries[0]!.metadata.usage, reasoningTokens: -1 },
      },
    },
    {
      ...entries[0],
      metadata: { ...entries[0]!.metadata, response: { contentChars: -1, reasoningChars: 0 } },
    },
    { ...entries[0], unexpected: true },
    { ...entries[0], contractResponseKey: undefined },
    { ...entries[0], contractResponseHash: undefined },
    { ...entries[0], contractResponseHash: 'invalid-hash' },
    { ...entries[0], contractResponseKey: 'not-a-rejected-response-key' },
    { ...entries[0], contractFeedback: undefined },
  ]
  for (const bad of invalid) {
    restored.setMetadata(key, JSON.stringify([bad]))
    expect(() => inspectKnowledgeBackup(restored.createBackup(directory).directory)).toThrow(
      '阶段缓存格式',
    )
  }
  // 形状合法也不代表来源成立：逐一核真实归档、UTF-8 hash及原job商品归属，不能只放宽schema。
  const inspectCache = (entry: (typeof entries)[number], expectedError: string) => {
    restored.setMetadata(key, JSON.stringify([entry]))
    const badBackup = restored.createBackup(directory)
    expect(() => inspectKnowledgeBackup(badBackup.directory)).toThrow(expectedError)
  }
  const wrongHash = `${responseHash.startsWith('0') ? '1' : '0'}${responseHash.slice(1)}`
  inspectCache({ ...entries[0]!, contractResponseHash: wrongHash }, '纠正原文hash不一致')
  const missingKey = `product-learning-rejected:${started.jobId}:999999`
  expect(restored.getMetadata(missingKey)).toBeNull()
  inspectCache({ ...entries[0]!, contractResponseKey: missingKey }, '纠正原文归档缺失')
  restored.setMetadata(responseKey, '{not-json')
  try {
    inspectCache(entries[0]!, '纠正原文归档不可解析')
  } finally {
    restored.setMetadata(responseKey, originalArchive)
  }
  const orphanJobId = '00000000-0000-4000-8000-000000000001'
  expect(restored.getJob(orphanJobId)).toBeNull()
  const orphanKey = `product-learning-rejected:${orphanJobId}:1`
  restored.setMetadata(orphanKey, originalArchive)
  inspectCache({ ...entries[0]!, contractResponseKey: orphanKey }, '纠正原文不属于当前商品任务')
  const otherRoot = restored.bindProduct({
    canonicalId: f.root.canonicalId,
    storeId: 'a',
    productId: 'another-product',
  })
  const otherJob = restored.createJob({
    kind: 'learn',
    storeId: 'a',
    payload: { bindingId: otherRoot.id },
  })
  const foreignKey = `product-learning-rejected:${otherJob.id}:1`
  restored.setMetadata(foreignKey, originalArchive)
  inspectCache({ ...entries[0]!, contractResponseKey: foreignKey }, '纠正原文不属于当前商品任务')
  // 同一真实归档及同binding仍必须核店铺、用途和SQL行/body身份；逐字段损坏后还原原字节。
  const ownerId = responseKey.split(':')[1]!
  const corruption = new DatabaseSync(join(directory, 'knowledge.sqlite'))
  try {
    const storedOwner = corruption.prepare('SELECT body FROM jobs WHERE id=?').get(ownerId) as
      | { body: string }
      | undefined
    if (!storedOwner) throw Error('纠正归档的真实原任务缺失')
    const owner = restored.getJob(ownerId)!
    expect(owner.payload.bindingId).toBe(f.root.id)
    expect(owner).toMatchObject({ id: ownerId, kind: 'learn', storeId: 'a' })
    expect(owner.payload.productLearning).toBe(true)
    for (const field of ['storeId', 'kind', 'bodyId', 'productLearning']) {
      const changed = structuredClone(owner)
      if (field === 'storeId') changed.storeId = 'another-store'
      if (field === 'kind') changed.kind = 'collect'
      if (field === 'bodyId') changed.id = orphanJobId
      if (field === 'productLearning') changed.payload.productLearning = false
      expect(changed.payload.bindingId).toBe(f.root.id)
      corruption.prepare('UPDATE jobs SET body=? WHERE id=?').run(JSON.stringify(changed), ownerId)
      try {
        inspectCache(entries[0]!, '纠正原文不属于当前商品任务')
      } finally {
        corruption.prepare('UPDATE jobs SET body=? WHERE id=?').run(storedOwner.body, ownerId)
      }
      expect(restored.getJob(ownerId)).toEqual(owner)
    }
  } finally {
    corruption.close()
  }
  restored.setMetadata(key, original)
  expect(restored.getMetadata(responseKey)).toBe(originalArchive)
  expect(neverComplete).not.toHaveBeenCalled()
}, 20000)

it('返回的商品包快照可供界面编辑，但不能通过引用改写持久草稿', () => {
  const f = fixture()
  const draft = f.save()
  const before = f.repo.productPacks.read(f.root.id)
  const view = f.repo.productPacks.read(f.root.id)
  view.draft!.content.sections[0]!.facts[0]!.text = '未保存篡改'
  view.draft!.content.inputs.splice(0)
  expect(f.repo.productPacks.read(f.root.id)).toEqual(before)
  expect(f.repo.productPacks.read(f.root.id).draft?.id).toBe(draft.id)
  expect(f.repo.productPacks.read(f.root.id).published).toBeNull()
})
