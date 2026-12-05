import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
} from './helpers/knowledge-harness'
import { createRequire } from 'node:module'
import { rmSync, existsSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKnowledgeRepository, restoreKnowledgeBackup } from '../electron/knowledge'
import { createKnowledgeRuntime, type KnowledgePipelinePort } from '../electron/knowledge-runtime'
import { createKnowledgePlatformProducts } from '../electron/knowledge-platform-products'
import { createKnowledgeCompatibilityPorts } from '../electron/knowledge-compatibility'
import { ReviewConsole } from '../electron/review-console'
import {
  knowledgeExportFormatSchema,
  knowledgeReassociateSchema,
} from '../src/shared/contracts/knowledge-client'
import { emptySnapshot } from '../src/shared/contracts/backend'
import { syncShopPolicyAnswers } from '../electron/knowledge/shop-policy-answers'
import { createBlankSetupDraft } from '../src/modules/shops/setup-rules'
import { exportKnowledge } from '../electron/knowledge/export'
import { managedContextPolicySchema } from '../electron/managed-context-policy'
import * as knowledgeBudget from '../electron/knowledge/budget'

const disposals: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  disposeKnowledgeResources(disposals)
})
function fixture(
  options: Pick<
    Parameters<typeof createKnowledgeRuntime>[0],
    'chooseRestore' | 'stores' | 'modelMode' | 'managedContextPolicy'
  > = {
    stores: () => [{ id: 's', storeName: 'Shop', platform: 'sim-local' }],
  },
) {
  const directory = createKnowledgeTestDirectory('knowledge-runtime-')
  disposals.push(() => rmSync(directory, { recursive: true, force: true }))
  const repository = createKnowledgeRepository({ directory, workspaceId: 'workspace' })
  disposals.push(() => repository.dispose())
  let active = true
  const runtime = createKnowledgeRuntime({
    repository,
    workspaceId: 'workspace',
    assertActive: () => {
      if (!active) throw Error('account changed')
    },
    ...options,
    changed: () => {},
  })
  return {
    repository,
    runtime,
    deactivate: () => {
      active = false
    },
  }
}
describe('knowledge runtime boundary and exact request evidence', () => {
  it('rejects retired version history, old package restore, and history export requests', async () => {
    const { runtime } = fixture()
    const workspaceId = 'workspace'
    expect(knowledgeExportFormatSchema.safeParse('source-history-json').success).toBe(false)
    await Promise.all(
      [
        { operation: 'entry-history', entryId: 'knowledge' },
        { operation: 'source-history', sourceId: 'material' },
        {
          operation: 'product-package',
          input: { action: 'history', storeId: 's', bindingId: 'binding' },
        },
        {
          operation: 'product-package',
          input: {
            action: 'rollback',
            storeId: 's',
            bindingId: 'binding',
            versionId: 'release',
            expectedRevision: 1,
          },
        },
      ].map((request) =>
        expect(runtime.request({ workspaceId, ...request })).rejects.toMatchObject({
          name: 'ZodError',
        }),
      ),
    )
  })
  it('deletes a published knowledge point and its unreferenced history while hiding older withdrawals', async () => {
    const { repository, runtime } = fixture()
    const canonical = repository.saveCanonical({ title: '样品' })
    const binding = repository.bindProduct({
      canonicalId: canonical.id,
      storeId: 's',
      productId: 'p',
    })
    const make = (question: string) =>
      repository.saveDraft({
        scope: { kind: 'binding', bindingId: binding.id },
        question,
        answer: '铜',
      })
    const withdrawn = make('旧知识')
    repository.withdraw(withdrawn.id, withdrawn.revision)
    const point = make('材质是什么')
    const other = make('保留的知识')
    repository.publish({
      entryId: point.id,
      expectedDraftRevision: point.revision,
      expectedSourceRevisions: {},
    })
    const deletePoint = (expectedRevision: number) =>
      runtime.request({
        workspaceId: 'workspace',
        operation: 'command',
        command: { type: 'delete-entry', entryId: point.id, expectedRevision },
      })
    expect(repository.productKnowledgePoints(binding).map((entry) => entry.id)).toEqual(
      expect.arrayContaining([point.id, other.id]),
    )
    expect(repository.detail(canonical.id).entries).toHaveLength(2)
    expect(repository.summary('s').entries).toBe(2)
    const citations = repository.resolveKnowledge({
      storeId: 's',
      productId: 'p',
      query: point.question,
    }).citations
    expect(citations.map((citation) => citation.entryId)).toContain(point.id)
    await expect(deletePoint(point.revision + 1)).rejects.toThrow('revision conflict')
    expect(repository.getEntry(point.id)?.approved).toBeTruthy()
    await expect(deletePoint(point.revision)).resolves.toEqual({ id: point.id, deleted: true })
    expect(repository.getEntry(point.id)).toBeNull()
    expect(repository.entryVersions(point.id)).toEqual([])
    expect(repository.validateCitations(citations).valid).toBe(false)
    expect(repository.productKnowledgePoints(binding).map((entry) => entry.id)).toEqual([other.id])
    expect(repository.getEntry(withdrawn.id)?.status).toBe('withdrawn')
    expect(repository.getBinding(binding.id)?.active).toBe(true)
  })
  it('includes collected fields and saved product notes in the actual reply messages for that store only', async () => {
    const { repository: repo, runtime } = fixture({
      stores: () => ['s', 'other'].map((id) => ({ id, storeName: id, platform: 'sim-local' })),
    })
    const canonical = repo.saveCanonical({ title: '锁芯' })
    const binding = repo.bindProduct({ canonicalId: canonical.id, storeId: 's', productId: 'p' })
    repo.bindProduct({ canonicalId: canonical.id, storeId: 'other', productId: 'p' })
    const detail = {
      productId: 'p',
      title: '锁芯',
      merchantCode: '',
      description: '原说明',
      categoryPath: ['基础建材', '家用五金', '锁芯'],
      attributes: [
        { name: '锁芯等级', value: 'C级' },
        { name: '材质', value: '铜' },
        { name: '产地', value: '中国大陆' },
        { name: '表面工艺', value: '拉丝' },
      ],
      images: [],
      skus: [],
      capturedAt: 1,
      sourceUrl: 'https://example.com/product',
    }
    const raw = repo.saveSource({
      storeId: 's',
      bindingId: binding.id,
      kind: 'platform',
      label: '锁芯',
      text: JSON.stringify(detail),
    })
    const profile = (await runtime.request({
      workspaceId: 'workspace',
      operation: 'product-profile',
      storeId: 's',
      bindingId: binding.id,
    })) as { collectedFacts: string[] }
    expect(profile.collectedFacts).toEqual([
      '商品分类：基础建材 > 家用五金 > 锁芯',
      '锁芯等级：C级',
      '材质：铜',
      '产地：中国大陆',
      '表面工艺：拉丝',
    ])
    repo.saveSource({
      storeId: 's',
      bindingId: binding.id,
      kind: 'manual',
      label: '商品手工资料',
      text: JSON.stringify({
        version: 1,
        copy: '适合室内使用',
        notes: '',
        price: '',
        imageAssetIds: [],
      }),
    })
    const thread = [{ from: 'buyer', content: '什么材质？' }]
    const buildMessages = createRequire(import.meta.url)(
      '../vendor/lingtu-runtime/desk-v1/src/main/ai-client.js',
    ).buildMessages
    async function prompt(storeId: string) {
      const knowledge = await runtime.context({
        thread,
        reviewContext: { storeId, productId: 'p', purpose: 'reply' },
      })
      return JSON.stringify(
        buildMessages({ thread, knowledge, completeKnowledge: true, systemPrompt: '客服' }),
      )
    }
    const messages = await prompt('s')
    for (const line of [...profile.collectedFacts, '适合室内使用']) expect(messages).toContain(line)
    expect(messages).not.toContain('原说明')
    expect(await prompt('other')).not.toContain('锁芯等级：C级')
    repo.setMetadata('cleared-source:' + raw.id, '1')
    expect(await prompt('s')).not.toContain('锁芯等级：C级')
  })
  it('本机整件商品训练跳过输入预算计量并完整提交，宿主标记不进入模型请求', async () => {
    const { runtime } = fixture({
      stores: () => [{ id: 's', storeName: 'Shop', platform: 'sim-local' }],
      modelMode: () => 'local',
    })
    const count = vi
      .spyOn(knowledgeBudget, 'estimateKnowledgeTokens')
      .mockRejectedValue(Error('资料预算计算超时，请缩小资料范围；未调用模型'))
    const complete = vi.fn(async (_input: Parameters<typeof runtime.complete>[0]) => '完整训练稿')
    runtime.setModel({
      complete,
      vision: () => ({ supported: false, reason: '', maxImages: 0 }),
    })
    const messages = [{ role: 'user' as const, content: '完整商品资料'.repeat(20000) }]
    try {
      expect(
        await runtime.complete({ messages, localInputBudget: 'unlimited', timeoutMs: 0 }),
      ).toBe('完整训练稿')
      expect(count).not.toHaveBeenCalled()
      expect(complete.mock.calls[0]![0].messages).toEqual(messages)
      expect(complete.mock.calls[0]![0]).not.toHaveProperty('localInputBudget')
      expect(complete.mock.calls[0]![0].timeoutMs).toBe(0)
      // 省略该本机训练选择的请求仍执行原预算检查，不能全局取消计量。
      await expect(runtime.complete({ messages })).rejects.toThrow('资料预算计算超时')
      expect(count).toHaveBeenCalledTimes(1)
      expect(complete).toHaveBeenCalledTimes(1)
    } finally {
      count.mockRestore()
    }
  })
  it('托管模式不能启用本机训练的无上限输入预算', async () => {
    const { runtime } = fixture({
      stores: () => [{ id: 's', storeName: 'Shop', platform: 'sim-local' }],
      modelMode: () => 'managed',
    })
    const complete = vi.fn(async () => '不应调用')
    runtime.setModel({
      complete,
      vision: () => ({ supported: false, reason: '', maxImages: 0 }),
    })
    await expect(
      runtime.complete({
        messages: [{ role: 'user', content: '合成训练资料' }],
        localInputBudget: 'unlimited',
      }),
    ).rejects.toThrow('输入预算无上限仅支持本机 Key 模式')
    expect(complete).not.toHaveBeenCalled()
  })
  it('本机明确配置的256K按完整模型身份用于试问和学习，超窗及换模型均在付费前阻断', async () => {
    const { runtime, repository } = fixture({
      stores: () => [{ id: 's', storeName: 'Shop', platform: 'sim-local' }],
      modelMode: () => 'local',
    })
    let identity = JSON.stringify(['local', 'http://127.0.0.1:12345/v1', 'fixture-model'])
    repository.saveSettings({
      verifiedModelWindows: [
        { modelIdentity: identity, contextWindowTokens: 262144, source: 'user' },
      ],
    })
    const complete = vi.fn(
      async (_input: Parameters<typeof runtime.complete>[0]) => '完整资料已收到',
    )
    runtime.setModel({
      identity: () => identity,
      complete,
      vision: () => ({ supported: true, maxImages: 4, reason: '' }),
    })
    const messages = [{ role: 'user' as const, content: ' value'.repeat(20000) }]
    expect(await runtime.complete({ messages, maxTokens: 4096 })).toBe('完整资料已收到')
    expect(complete.mock.calls[0][0].messages).toEqual(messages)
    await expect(
      runtime.complete({
        messages: [{ role: 'user', content: ' value'.repeat(260000) }],
        maxTokens: 4096,
      }),
    ).rejects.toThrow('超过模型输入预算')
    // 同名模型换端点即失去该记录，不能借用别处的256K能力。
    identity = JSON.stringify(['local', 'http://127.0.0.1:54321/v1', 'fixture-model'])
    await expect(runtime.complete({ messages })).rejects.toThrow('超过模型输入预算')
    expect(complete).toHaveBeenCalledTimes(1)
  })
  it('托管低层端口不借本机用户声明的256K扩容，维持其既有保守预算', async () => {
    const { runtime, repository } = fixture({
      stores: () => [{ id: 's', storeName: 'Shop', platform: 'sim-local' }],
      modelMode: () => 'managed',
    })
    repository.saveSettings({
      verifiedModelWindows: [
        { modelIdentity: 'same-looking-model', contextWindowTokens: 262144, source: 'user' },
      ],
    })
    const complete = vi.fn(async () => '不应调用')
    runtime.setModel({
      identity: () => 'same-looking-model',
      complete,
      vision: () => ({ supported: true, maxImages: 4, reason: '' }),
    })
    await expect(
      runtime.complete({ messages: [{ role: 'user', content: ' value'.repeat(20000) }] }),
    ).rejects.toThrow('超过模型输入预算')
    expect(complete).not.toHaveBeenCalled()
  })
  it('checks managed learning admission and revision while ordinary trial calls keep their old contract', async () => {
    let current = managedContextPolicySchema.parse({
      default_model: 'text',
      models: [{ id: 'text', name: '文字' }],
      max_tokens: 512,
      policy_version: 2,
      runtime_context: {
        enabled: false,
        retrieval_budget: 3000,
        retrieval_order: ['binding', 'store', 'canonical', 'template'],
      },
      learning: {
        enabled: true,
        vision_enabled: true,
        allowed_sources: ['pdd_detail_text', 'pdd_detail_image'],
        max_calls_per_product: 40,
        max_output_tokens: 4096,
        requires_review: true,
        video_mode: 'disabled',
        asr_mode: 'disabled',
      },
    })
    let unavailable = false
    const { runtime } = fixture({
      stores: () => [{ id: 's', storeName: 'Shop', platform: 'sim-local' }],
      modelMode: () => 'managed',
      managedContextPolicy: async () => (unavailable ? null : current),
    })
    const complete = vi.fn(async () => '{"candidates":[]}')
    runtime.setModel({ complete, vision: () => ({ supported: true, maxImages: 4, reason: '' }) })
    expect(await runtime.learningPolicy()).toMatchObject({ version: 2, maxCallsPerProduct: 40 })
    const input = {
      messages: [{ role: 'user' as const, content: '学习资料' }],
      purpose: 'learning' as const,
      policyVersion: 2,
      learningSource: 'pdd_detail_text' as const,
    }
    await runtime.complete(input)
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: 'learning',
        policyVersion: 2,
        learningSource: 'pdd_detail_text',
      }),
    )
    current = { ...current, policy_version: 3 }
    await expect(runtime.complete(input)).rejects.toThrow('策略已变化')
    current = { ...current, learning: { ...current.learning, enabled: false } }
    await expect(runtime.learningPolicy()).rejects.toThrow('尚未开放')
    await runtime.complete({ messages: input.messages })
    expect(complete).toHaveBeenCalledTimes(2)
    unavailable = true
    await expect(runtime.learningPolicy()).rejects.toThrow('策略尚未读取')
    expect(complete).toHaveBeenCalledTimes(2)
  })
  it('checks miss ownership by ID beyond the first page and rejects removed shops', async () => {
    const { runtime, repository } = fixture()
    const foreign = repository.recordMiss({
      storeId: 'removed-shop',
      question: 'oldest unavailable shop',
    })
    for (let index = 0; index < 105; index++)
      repository.recordMiss({ storeId: 's', question: `newer question ${index}` })
    await expect(
      runtime.request({
        workspaceId: 'workspace',
        operation: 'command',
        command: {
          type: 'update-miss',
          missId: foreign.id,
          status: 'resolved',
        },
      }),
    ).rejects.toThrow()
    expect(repository.listMisses({ storeId: 'removed-shop' }).items[0]?.status).toBe('open')
  })

  it('registers the main-only pipeline before account initialization without allowing inactive requests', async () => {
    const { runtime, deactivate } = fixture()
    let disposed = false
    const pipeline: KnowledgePipelinePort = {
      request: async () => {
        throw Error('inactive pipeline must not run')
      },
      removeStore: () => {},
      dispose: () => {
        disposed = true
      },
    }
    deactivate()
    expect(() => runtime.setPipeline(pipeline)).not.toThrow()
    expect(() => runtime.setPipeline(pipeline)).toThrow('已注册')
    await expect(
      runtime.request({ workspaceId: 'workspace', operation: 'query', query: { type: 'summary' } }),
    ).rejects.toThrow('account changed')
    await expect(
      runtime.request({
        workspaceId: 'workspace',
        operation: 'pipeline',
        input: { action: 'capabilities', storeId: 's' },
      }),
    ).rejects.toThrow('account changed')
    runtime.dispose()
    expect(disposed).toBe(true)
    expect(() => runtime.setPipeline(pipeline)).toThrow('已关闭')
  })

  it('allows training to select a collected card without publishing its facts', () => {
    const { repository: repo } = fixture()
    const canonical = repo.saveCanonical({ title: '测试商品' })
    const root = repo.bindProduct({ canonicalId: canonical.id, storeId: 's', productId: 'p' })
    const ports = createKnowledgeCompatibilityPorts(repo)
    expect(ports.products.getTrainingIdentity('s', 'p')).toBeNull()
    const source = repo.saveSource({
      storeId: 's',
      bindingId: root.id,
      kind: 'platform',
      label: '测试商品',
      text: JSON.stringify({
        productId: 'p',
        title: '测试商品',
        merchantCode: '',
        description: '',
        attributes: [],
        images: [],
        skus: [],
        capturedAt: 1,
        sourceUrl: 'https://example.com/product',
      }),
    })
    expect(ports.products.getTrainingIdentity('s', 'p')).toEqual({
      productId: 'p',
      title: '测试商品',
    })
    expect(ports.products.getByProductId('s', 'p')).toBeNull()
    expect(ports.products.getTrainingIdentity('other', 'p')).toBeNull()
    repo.setMetadata('cleared-source:' + source.id, '1')
    expect(ports.products.getTrainingIdentity('s', 'p')).toBeNull()
  })
  it('identifies training products from current reviewed knowledge instead of stale legacy enabled flags', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { repository: repo } = fixture()
    const legacy = repo.products.save({
      storeId: 's',
      productId: 'p',
      title: '门锁',
      description: '仅审核后可用',
    })
    const ports = createKnowledgeCompatibilityPorts(repo)
    const general = repo.saveDraft({
      scope: { kind: 'store', storeId: 's' },
      question: '通用问题',
      answer: '通用资料',
    })
    repo.publish({
      entryId: general.id,
      expectedDraftRevision: general.revision,
      expectedSourceRevisions: {},
    })
    expect(ports.products.getByProductId('s', 'p')).toBe(null)
    const binding = repo.listBindings()[0]!
    const draft = repo.detail(binding.canonicalId).entries[0]!.draft
    repo.publish({
      entryId: draft.id,
      expectedDraftRevision: draft.revision,
      expectedSourceRevisions: {},
    })
    expect(ports.products.getByProductId('s', 'p')).toMatchObject({
      productId: 'p',
      title: '门锁',
      enabled: true,
      description: '',
      price: '',
    })
    expect(repo.products.list('s').items[0]!.enabled).toBe(false)
    expect(ports.products.getByProductId('other', 'p')).toBe(null)
    repo.withdraw(draft.id, draft.revision)
    // A stale old enabled flag must not bypass the current reviewed projection.
    repo.put('legacy_products', { ...legacy, enabled: true })
    expect(ports.products.getByProductId('s', 'p')).toBe(null)
    const canonical = repo.saveCanonical({ title: '新管理商品' })
    const root = repo.bindProduct({ canonicalId: canonical.id, storeId: 's', productId: 'new' })
    const source = repo.saveSource({
      kind: 'manual',
      storeId: 's',
      bindingId: root.id,
      label: '合成来源',
      text: '铜',
    })
    const shared = repo.saveDraft({
      scope: { kind: 'canonical', canonicalId: canonical.id },
      question: '材质',
      answer: '铜',
      expiresAt: Date.now() + 60000,
      sourceRefs: [{ sourceId: source.id, revision: source.revision }],
    })
    const review = {
      entryId: shared.id,
      expectedDraftRevision: shared.revision,
      expectedSourceRevisions: { [source.id]: source.revision },
    }
    repo.publish(review)
    expect(ports.products.getByProductId('s', 'new')?.title).toBe('新管理商品')
    const now = Date.now()
    vi.setSystemTime(now + 120000)
    expect(ports.products.getByProductId('s', 'new')).toBe(null)
    vi.setSystemTime(now)
    repo.saveSource({
      id: source.id,
      expectedRevision: source.revision,
      kind: 'manual',
      storeId: 's',
      bindingId: root.id,
      label: '合成来源',
      text: '来源变化',
    })
    expect(ports.products.getByProductId('s', 'new')).toBe(null)
    repo.unlinkBinding(root.id, root.revision)
    expect(ports.products.getByProductId('s', 'new')).toBe(null)
  })

  it('keeps reviewed shared training identities while a narrower draft remains unpublished', () => {
    const { repository: repo } = fixture()
    const canonical = repo.saveCanonical({ title: '共享门锁' })
    const a = repo.bindProduct({ canonicalId: canonical.id, storeId: 's', productId: 'a' })
    repo.bindProduct({ canonicalId: canonical.id, storeId: 't', productId: 'b' })
    const shared = repo.saveDraft({
      scope: { kind: 'canonical', canonicalId: canonical.id },
      question: '材质',
      answer: '铜',
    })
    repo.publish({
      entryId: shared.id,
      expectedDraftRevision: shared.revision,
      expectedSourceRevisions: {},
    })
    const ports = createKnowledgeCompatibilityPorts(repo)
    expect(ports.products.getByProductId('t', 'b')).not.toBe(null)
    const narrowed = repo.saveDraft({
      id: shared.id,
      expectedRevision: shared.revision,
      scope: { kind: 'binding', bindingId: a.id },
      question: '材质',
      answer: '不锈钢',
    })
    expect(
      repo.resolveKnowledge({ storeId: 't', productId: 'b', query: '材质' }).citations[0]?.answer,
    ).toBe('铜')
    expect(ports.products.getByProductId('t', 'b')).not.toBe(null)
    repo.publish({
      entryId: narrowed.id,
      expectedDraftRevision: narrowed.revision,
      expectedSourceRevisions: {},
    })
    expect(ports.products.getByProductId('t', 'b')).toBe(null)
    expect(ports.products.getByProductId('s', 'a')).not.toBe(null)
  })

  it.each(['family', 'full'] as const)(
    'previews incoming and current-only restore effects for %s and rejects a changed plan',
    async (kind) => {
      let directory = ''
      const { runtime, repository: repo } = fixture({
        chooseRestore: async () => directory,
        stores: () =>
          ['s', 't', 'u'].map((id) => ({
            id,
            storeName: `Shop ${id.toUpperCase()}`,
            platform: 'sim-local',
          })),
      })
      const canonical = repo.saveCanonical({ title: '旧同款' })
      repo.bindProduct({ canonicalId: canonical.id, storeId: 's', productId: 'one' })
      directory = repo.createBackup(
        join(repo.directory, 'backups'),
        kind === 'family' ? { canonicalId: canonical.id } : undefined,
      ).directory
      const current = kind === 'family' ? canonical : repo.saveCanonical({ title: '新同款' })
      const extra = repo.bindProduct({ canonicalId: current.id, storeId: 't', productId: 'two' })
      repo.bindProduct({ canonicalId: current.id, storeId: 't', productId: 'two', skuId: 'red' })
      const general = repo.saveDraft({
        scope: { kind: 'store', storeId: 'u' },
        question: '当前通用问题',
        answer: '当前资料',
      })
      const preview = (await runtime.request({
        workspaceId: 'workspace',
        operation: 'restore-preview',
      })) as import('../src/shared/contracts/knowledge-client').KnowledgeRestorePreview
      expect(preview.stores).toContain('Shop T')
      expect(preview.bindings).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/恢复.*Shop S.*one.*根商品/),
          expect.stringMatching(
            new RegExp(`${kind === 'family' ? '停用' : '移除'}.*Shop T.*two.*red`),
          ),
          expect.stringMatching(
            new RegExp(`${kind === 'family' ? '停用' : '移除'}.*Shop T.*two.*根商品`),
          ),
        ]),
      )
      expect(preview.message).toContain(kind === 'family' ? '停用2个' : '移除2个')
      if (kind === 'full') {
        expect(preview.stores).toContain('Shop U')
        expect(preview.message).toContain('移除1条知识')
      }
      repo.saveCanonical({ title: '预览后的新资料' })
      expect(() => runtime.prepareRestore(preview.token)).toThrow(/预览已过期|资料变化/)
      const fresh = (await runtime.request({
        workspaceId: 'workspace',
        operation: 'restore-preview',
      })) as import('../src/shared/contracts/knowledge-client').KnowledgeRestorePreview
      const plan = runtime.prepareRestore(fresh.token)
      repo.dispose()
      restoreKnowledgeBackup({ directory: plan.directory, backupDirectory: plan.backupDirectory })
      const restored = createKnowledgeRepository({
        directory: plan.directory,
        workspaceId: 'restored',
      })
      disposals.push(() => restored.dispose())
      if (kind === 'family') {
        expect(restored.getBinding(extra.id)?.active).toBe(false)
        expect(restored.getEntry(general.id)?.draft.answer).toBe('当前资料')
        expect(preview.stores).not.toContain('Shop U')
      } else {
        expect(restored.getBinding(extra.id)).toBe(null)
        expect(restored.getEntry(general.id)).toBe(null)
      }
    },
  )

  it('recommends code/title/spec matches but leaves bindings unchanged until explicit human reassociation', async () => {
    const { repository: repo, runtime } = fixture()
    const a = repo.saveCanonical({ title: '纯棉红衬衫', code: 'C01' }),
      b = repo.saveCanonical({ title: '纯棉红衬衫', code: 'C01' }),
      c = repo.saveCanonical({ title: '电池', code: 'Z99' })
    const root = repo.bindProduct({ canonicalId: a.id, storeId: 's', productId: 'a' })
    repo.bindProduct({ canonicalId: b.id, storeId: 's', productId: 'b' })
    repo.bindProduct({ canonicalId: c.id, storeId: 's', productId: 'c' })
    const result = (await runtime.request({
      workspaceId: 'workspace',
      operation: 'recommendations',
      bindingId: root.id,
    })) as { canonical: { id: string }; reasons: string[] }[]
    expect(result[0]!.canonical.id).toBe(b.id)
    expect(result[0]!.reasons).toContain('商品编码相同')
    expect(repo.getBinding(root.id)?.canonicalId).toBe(a.id)
  })
  it('explicit global removal invalidates all family shops while preserving audit history and unrelated goods', async () => {
    const { repository: repo, runtime } = fixture()
    const a = repo.saveCanonical({ title: '删除同款' }),
      b = repo.saveCanonical({ title: '保留' })
    const one = repo.bindProduct({ canonicalId: a.id, storeId: 's', productId: 'one' })
    repo.bindProduct({ canonicalId: b.id, storeId: 's', productId: 'two' })
    const draft = repo.saveDraft({
      scope: { kind: 'canonical', canonicalId: a.id },
      question: '材质',
      answer: '棉',
    })
    repo.publish({ entryId: draft.id, expectedDraftRevision: 1, expectedSourceRevisions: {} })
    await runtime.request({
      workspaceId: 'workspace',
      operation: 'delete-family',
      canonicalId: a.id,
      expectedRevision: a.revision,
      bindings: [{ id: one.id, expectedRevision: one.revision }],
    })
    expect(repo.listBindings(a.id)).toHaveLength(0)
    expect(repo.listCanonicals().items.map((c) => c.id)).toEqual([b.id])
    expect(repo.entryVersions(draft.id).some((v) => v.version.answer === '棉' && v.reviewed)).toBe(
      true,
    )
    expect(repo.getEntry(draft.id)?.status).toBe('withdrawn')
  })
  it('rejects oversized protected trial input before any model call without truncating it', async () => {
    const { runtime } = fixture()
    expect(runtime.modelMinimumIntervalMs()).toBe(0)
    let calls = 0
    runtime.setModel({
      minimumIntervalMs: () => 13000,
      vision: () => ({ supported: false, reason: '', maxImages: 0 }),
      complete: async () => {
        calls++
        return 'answer'
      },
    })
    expect(runtime.modelMinimumIntervalMs()).toBe(13000)
    let responsive = false
    const timer = setTimeout(() => {
      responsive = true
    }, 0)
    const pending = runtime.request({
      workspaceId: 'workspace',
      operation: 'trial',
      input: { storeId: 's', query: '龘靐齉'.repeat(3000) },
    })
    await expect(pending).rejects.toThrow('预算')
    expect(responsive).toBe(true)
    clearTimeout(timer)
    expect(calls).toBe(0)
  }, 60000)
  it('records substantive coverage gaps with bounded source context and excludes courtesy and trials', async () => {
    const { runtime, repository } = fixture()
    for (const question of ['你好', '谢谢！', '好的', '辛苦了'])
      await runtime.context({
        thread: [{ from: 'buyer', content: question }],
        reviewContext: { storeId: 's', uid: 'buyer', purpose: 'reply' },
      })
    expect(repository.listMisses().total).toBe(0)
    await runtime.context({
      thread: [
        { from: 'seller', content: 'x'.repeat(9000) },
        { from: 'buyer', content: '  可以水洗吗？  ' },
      ],
      reviewContext: { storeId: 's', uid: 'buyer', productId: 'unknown', purpose: 'reply' },
    })
    await runtime.context({
      thread: [{ from: 'buyer', content: '可以水洗吗?' }],
      reviewContext: { storeId: 's', uid: 'buyer2', productId: 'unknown', purpose: 'reply' },
    })
    const misses = repository.listMisses()
    expect(misses.total).toBe(1)
    expect(misses.items[0]).toMatchObject({
      count: 2,
      reason: 'unknown-product',
      source: 'reception',
    })
    expect(JSON.stringify(misses.items[0]!.context).length).toBeLessThan(5000)
  })
  it('does not borrow a root price when a product has SKUs but no SKU identity can be verified', async () => {
    const { runtime, repository } = fixture()
    const canonical = repository.saveCanonical({ title: '有规格的商品' })
    const root = repository.bindProduct({
      canonicalId: canonical.id,
      storeId: 's',
      productId: 'sku-product',
    })
    repository.bindProduct({
      canonicalId: canonical.id,
      storeId: 's',
      productId: 'sku-product',
      skuId: 'variant',
    })
    const draft = repository.saveDraft({
      scope: { kind: 'binding', bindingId: root.id },
      question: '价格',
      answer: '12元',
      field: 'price',
    })
    repository.publish({
      entryId: draft.id,
      expectedDraftRevision: draft.revision,
      expectedSourceRevisions: {},
    })
    const context = await runtime.context({
      thread: [{ from: 'buyer', content: '价格' }],
      reviewContext: { storeId: 's', productId: 'sku-product' },
    })
    expect(JSON.stringify(context)).not.toContain('12元')
  })
  it('rejects phantom shop writes and keeps unapplied public templates available without making them effective', async () => {
    const { runtime, repository } = fixture()
    await expect(
      runtime.request({
        workspaceId: 'workspace',
        operation: 'command',
        command: {
          type: 'save-draft',
          draft: { scope: { kind: 'store', storeId: 'removed' }, question: '问题', answer: '答案' },
        },
      }),
    ).rejects.toThrow('店铺')
    const draft = repository.saveDraft({
      scope: { kind: 'template', storeIds: [] },
      question: '公共模板',
      answer: '尚未应用',
    })
    const page = (await runtime.request({
      workspaceId: 'workspace',
      operation: 'general-entries',
      page: { storeId: 's' },
    })) as { items: { id: string }[] }
    expect(page.items.some((entry) => entry.id === draft.id)).toBe(true)
    expect(repository.resolveKnowledge({ storeId: 's', query: '公共模板' }).citations).toHaveLength(
      0,
    )
  })
  it('keeps generated answers and custom knowledge in separate shop-scoped lists', async () => {
    const { runtime, repository } = fixture()
    const logisticsOnly = {
      ...createBlankSetupDraft(),
      exchangeSupported: null,
      returnSupported: null,
      cashbackSupported: null,
      compensationSupported: null,
    }
    syncShopPolicyAnswers(repository, 's', {
      ...logisticsOnly,
      origins: ['本店'],
      carriers: ['圆通'],
    })
    syncShopPolicyAnswers(repository, 'other', { ...logisticsOnly, origins: ['其他店'] })
    const custom = repository.saveDraft({
      scope: { kind: 'store', storeId: 's' },
      question: '独立手写问答',
      answer: '原样保留',
    })
    const template = repository.saveDraft({
      scope: { kind: 'template', storeIds: [] },
      question: '模板',
      answer: '原样保留',
    })
    const list = (kind: 'setup' | 'custom', search = '', offset = 0, limit = 20) =>
      runtime.request({
        workspaceId: 'workspace',
        operation: 'general-entries',
        kind,
        page: { storeId: 's', search, offset, limit },
      })
    expect(await list('setup', '仓库')).toMatchObject({
      total: 1,
      items: [{ approved: { answer: '从本店发货。' } }],
    })
    expect(await list('setup', '', 1, 1)).toMatchObject({ items: [expect.anything()], total: 5 })
    expect(await list('custom')).toMatchObject({
      total: 2,
      items: expect.arrayContaining([
        { ...repository.getEntry(custom.id) },
        { ...repository.getEntry(template.id) },
      ]),
    })
    await expect(
      runtime.request({
        workspaceId: 'workspace',
        operation: 'query',
        query: { type: 'summary', storeId: 's' },
      }),
    ).resolves.toMatchObject({ generalEntries: 5 })
    const policy = repository.listEntries({ storeId: 's', search: '从哪里发货' }).items[0]!
    await expect(
      runtime.request({
        workspaceId: 'workspace',
        operation: 'command',
        command: { type: 'withdraw', entryId: policy.id, expectedRevision: policy.revision },
      }),
    ).rejects.toThrow('基础设置')
    const text = exportKnowledge(repository, { storeId: 's', format: 'json' }).text
    expect(text).toContain('独立手写问答')
    expect(text).not.toContain('从本店发货')
  })
  it('fails actual reply context explicitly on migration failure instead of generating with an empty library', async () => {
    const directory = createKnowledgeTestDirectory('knowledge-runtime-readonly-')
    disposals.push(() => rmSync(directory, { recursive: true, force: true }))
    writeFileSync(join(directory, 'product-knowledge.json'), '{corrupt')
    const repository = createKnowledgeRepository({ directory, workspaceId: 'w' })
    disposals.push(() => repository.dispose())
    const runtime = createKnowledgeRuntime({
      repository,
      workspaceId: 'w',
      assertActive: () => {},
      stores: () => [{ id: 's', storeName: 'Shop', platform: 'sim-local' }],
      changed: () => {},
    })
    expect(repository.readOnly).toBe(true)
    await expect(
      runtime.context({
        thread: [{ from: 'buyer', content: '发货' }],
        reviewContext: { storeId: 's', uid: 'buyer', purpose: 'reply' },
      }),
    ).rejects.toThrow('知识迁移失败')
  })
  it('applies checked cross-store title pairs atomically and refuses a changed target', async () => {
    const { repository, runtime } = fixture({
      stores: () => ['s', 't'].map((id) => ({ id, storeName: id, platform: 'sim-local' })),
    })
    const rows = ['A', 'B'].map((title) => {
      const from = repository.saveCanonical({ title })
      const to = repository.saveCanonical({ title })
      const root = repository.bindProduct({ canonicalId: from.id, storeId: 's', productId: title })
      const sku = repository.bindProduct({
        canonicalId: from.id,
        storeId: 's',
        productId: title,
        skuId: 'sku',
      })
      const target = repository.bindProduct({ canonicalId: to.id, storeId: 't', productId: title })
      return {
        root,
        sku,
        pair: {
          rootBindingId: root.id,
          targetBindingId: target.id,
          targetBindingRevision: target.revision,
          canonicalId: to.id,
          expectedCanonicalRevision: to.revision,
          bindings: [root, sku].map((b) => ({ id: b.id, expectedRevision: b.revision })),
        },
      }
    })
    const request = {
      workspaceId: 'workspace',
      operation: 'associate-title-pairs' as const,
      storeId: 's',
      targetStoreId: 't',
      pairs: rows.map((r) => r.pair),
    }
    await expect(
      runtime.request({
        ...request,
        pairs: [rows[0]!.pair, { ...rows[1]!.pair, targetBindingRevision: 99 }],
      }),
    ).rejects.toThrow()
    expect(repository.getBinding(rows[0]!.root.id)).toEqual(rows[0]!.root)
    await runtime.request(request)
    for (const { root, sku, pair } of rows) {
      expect(repository.getBinding(root.id)?.canonicalId).toBe(pair.canonicalId)
      expect(repository.getBinding(sku.id)?.canonicalId).toBe(pair.canonicalId)
    }
  })
  it('reassociates a complete physical product family atomically while preserving store/SKU facts', async () => {
    const { repository, runtime } = fixture()
    const a = repository.saveCanonical({ title: '旧共享' }),
      b = repository.saveCanonical({ title: '确认的新共享' })
    const root = repository.bindProduct({ canonicalId: a.id, storeId: 's', productId: 'family' })
    const sku = repository.bindProduct({
      canonicalId: a.id,
      storeId: 's',
      productId: 'family',
      skuId: 'one',
    })
    const draft = repository.saveDraft({
      scope: { kind: 'binding', bindingId: sku.id },
      question: '价格',
      answer: '19.9元',
      field: 'price',
    })
    repository.publish({
      entryId: draft.id,
      expectedDraftRevision: draft.revision,
      expectedSourceRevisions: {},
    })
    await runtime.request({
      workspaceId: 'workspace',
      operation: 'reassociate-product',
      input: {
        rootBindingId: root.id,
        canonicalId: b.id,
        expectedCanonicalRevision: b.revision,
        bindings: [root, sku].map((binding) => ({
          id: binding.id,
          expectedRevision: binding.revision,
        })),
      },
    })
    expect(repository.getBinding(root.id)?.canonicalId).toBe(b.id)
    expect(repository.getBinding(sku.id)?.canonicalId).toBe(b.id)
    expect(repository.getEntry(draft.id)?.approved?.answer).toBe('19.9元')
  })
  it('changes nothing when any SKU revision or family membership changed after preview', async () => {
    const { repository, runtime } = fixture()
    const a = repository.saveCanonical({ title: '旧共享' }),
      b = repository.saveCanonical({ title: '确认的新共享' })
    const root = repository.bindProduct({ canonicalId: a.id, storeId: 's', productId: 'family' })
    const sku = repository.bindProduct({
      canonicalId: a.id,
      storeId: 's',
      productId: 'family',
      skuId: 'one',
    })
    repository.bindProduct({
      id: sku.id,
      expectedRevision: sku.revision,
      canonicalId: a.id,
      storeId: 's',
      productId: 'family',
      skuId: 'one',
      title: '更新SKU',
    })
    await expect(
      runtime.request({
        workspaceId: 'workspace',
        operation: 'reassociate-product',
        input: {
          rootBindingId: root.id,
          canonicalId: b.id,
          expectedCanonicalRevision: b.revision,
          bindings: [root, sku].map((binding) => ({
            id: binding.id,
            expectedRevision: binding.revision,
          })),
        },
      }),
    ).rejects.toThrow()
    expect(repository.getBinding(root.id)).toEqual(root)
    expect(repository.getBinding(sku.id)?.canonicalId).toBe(a.id)
  })
  it('blocks the actual approval gate after cited knowledge is withdrawn and preserves its reason', async () => {
    const { repository, runtime } = fixture()
    const draft = repository.saveDraft({
      scope: { kind: 'store', storeId: 's' },
      question: '发货',
      answer: '48小时',
    })
    repository.publish({
      entryId: draft.id,
      expectedDraftRevision: draft.revision,
      expectedSourceRevisions: {},
    })
    const context = await runtime.context({
      thread: [{ from: 'buyer', content: '发货' }],
      reviewContext: { storeId: 's', uid: 'buyer', purpose: 'reply' },
    })
    runtime.captureTrace('exact', context)
    const snapshot = emptySnapshot()
    snapshot.stores = [
      {
        id: 's',
        storeName: 'Shop',
        platform: 'sim-local',
        group: '',
        aiEnabled: true,
        runtime: { open: true, online: true },
      },
    ]
    snapshot.conversations = [
      {
        storeId: 's',
        uid: 'buyer',
        name: 'Buyer',
        status: 'pending',
        messages: [{ from: 'buyer', content: '发货', ts: 1, msgId: '1', type: 'text' }],
      },
    ]
    const review = new ReviewConsole(
      () => snapshot,
      () => {},
    )
    disposals.push(() => review.dispose())
    const pending = review.propose(
      runtime.guardProposal({
        storeId: 's',
        uid: 'buyer',
        text: '48小时',
        traceId: 'exact',
        thread: snapshot.conversations[0]!.messages,
        isCurrent: () => true,
        getHistory: async () => ({ known: true, messages: snapshot.conversations[0]!.messages }),
      }),
    )
    const candidate = review.snapshot().replies[0]!
    repository.withdraw(draft.id, repository.getEntry(draft.id)!.revision)
    await expect(review.decide({ id: candidate.id, approve: true })).rejects.toThrow('引用知识')
    expect(await pending).toBe(false)
    expect(review.snapshot().replies[0]?.reason).toContain('引用知识')
  })
  it('refuses legacy rollback after manager reassociation or a newer manager draft', () => {
    const { repository } = fixture()
    const product = repository.products.save({ storeId: 's', productId: 'p', title: '旧商品' })
    const ports = createKnowledgeCompatibilityPorts(repository)
    const binding = repository.listBindings()[0]!,
      canonical = repository.saveCanonical({ title: '明确共享' })
    repository.bindProduct({
      id: binding.id,
      expectedRevision: binding.revision,
      storeId: binding.storeId,
      productId: binding.productId,
      skuId: binding.skuId,
      title: binding.title,
      canonicalId: canonical.id,
    })
    expect(() => ports.products.save({ ...product, title: '旧入口保存' })).toThrow('知识库')
    expect(repository.getBinding(binding.id)?.canonicalId).toBe(canonical.id)
  })
  it('stores legacy platform refresh in SQLite, invalidates source citations, and never creates JSON', () => {
    const { repository } = fixture()
    const canonical = repository.saveCanonical({ title: '商品' })
    const binding = repository.bindProduct({
      storeId: 's',
      productId: 'p',
      canonicalId: canonical.id,
    })
    const adapter = createKnowledgePlatformProducts({
      repository,
      assertActive: () => {},
      assertStore: () => {},
    })
    const detail = {
      productId: 'p',
      title: '商品',
      merchantCode: 'CODE',
      description: '原始资料',
      attributes: [],
      images: [],
      skus: [],
      capturedAt: 100,
      sourceUrl: 'https://mms.pinduoduo.com/goods/goods_list',
      detailStatus: 'complete',
      detailNote: '',
    }
    adapter.upsert('s', detail)
    const source = repository.listSources({ bindingId: binding.id })[0]!
    const draft = repository.saveDraft({
      scope: { kind: 'binding', bindingId: binding.id },
      question: '材质',
      answer: '棉',
      sourceRefs: [{ sourceId: source.id, revision: source.revision }],
    })
    repository.publish({
      entryId: draft.id,
      expectedDraftRevision: draft.revision,
      expectedSourceRevisions: { [source.id]: source.revision },
    })
    adapter.upsert('s', { ...detail, description: '来源变更', capturedAt: 101 })
    expect(repository.getEntry(draft.id)?.status).toBe('stale')
    expect(adapter.get('s', 'p')?.description).toBe('来源变更')
    expect(existsSync(join(repository.directory, 'platform-products'))).toBe(false)
  })
  it('saves drafts separately from approval and rejects stale workspace/unknown dispatch', async () => {
    const { runtime, repository } = fixture()
    await expect(
      runtime.request({ workspaceId: 'old', operation: 'query', query: { type: 'summary' } }),
    ).rejects.toThrow()
    await expect(
      runtime.request({ workspaceId: 'workspace', operation: 'dispose' }),
    ).rejects.toThrow()
    const draft = repository.saveDraft({
      scope: { kind: 'store', storeId: 's' },
      question: '发货',
      answer: '48小时',
    })
    expect(repository.resolveKnowledge({ storeId: 's', query: '发货' }).citations).toHaveLength(0)
    await runtime.request({
      workspaceId: 'workspace',
      operation: 'command',
      command: {
        type: 'publish',
        review: {
          entryId: draft.id,
          expectedDraftRevision: draft.revision,
          expectedSourceRevisions: {},
        },
      },
    })
    expect(repository.resolveKnowledge({ storeId: 's', query: '发货' }).citations).toHaveLength(1)
  })
  it('binds citations to exact trace, preserves earlier evidence and invalidates after withdraw', async () => {
    const { runtime, repository } = fixture()
    const draft = repository.saveDraft({
      scope: { kind: 'store', storeId: 's' },
      question: '发货',
      answer: '48小时',
    })
    repository.publish({ entryId: draft.id, expectedDraftRevision: 1, expectedSourceRevisions: {} })
    const first = await runtime.context({
      thread: [{ from: 'buyer', content: '发货' }],
      reviewContext: { storeId: 's', uid: 'buyer' },
    })
    runtime.captureTrace('first', first)
    const later = await runtime.context({
      thread: [{ from: 'buyer', content: '不相关' }],
      reviewContext: { storeId: 's', uid: 'buyer' },
    })
    runtime.captureTrace('later', later)
    expect(runtime.citationsCurrent('first')).toBe(true)
    repository.withdraw(draft.id, repository.getEntry(draft.id)!.revision)
    expect(runtime.citationsCurrent('first')).toBe(false)
    expect(runtime.citationsCurrent('later')).toBe(true)
  })
  it('never leaks another product and trials do not record real misses; late completions fail account lease', async () => {
    const { runtime, repository, deactivate } = fixture()
    const c = repository.saveCanonical({ title: 'A' })
    repository.bindProduct({ canonicalId: c.id, storeId: 's', productId: 'a' })
    const v = repository.saveDraft({
      scope: { kind: 'canonical', canonicalId: c.id },
      question: '材质',
      answer: '纯棉',
    })
    repository.publish({
      entryId: v.id,
      expectedDraftRevision: v.revision,
      expectedSourceRevisions: {},
    })
    const rows = await runtime.context({
      thread: [{ from: 'buyer', content: '材质' }],
      reviewContext: { storeId: 's', productId: 'unknown' },
    })
    expect(JSON.stringify(rows)).not.toContain('纯棉')
    expect(repository.listMisses({}).total).toBe(0)
    runtime.setModel({
      vision: () => ({ supported: false, reason: 'no images', maxImages: 0 }),
      complete: async () => {
        deactivate()
        return 'late'
      },
    })
    await expect(
      runtime.complete({ messages: [{ role: 'user', content: 'test' }] }),
    ).rejects.toThrow('account changed')
  })
})

it('accepts one root plus all 1000 verified SKU identities in a family mapping preview', () => {
  const input = {
    rootBindingId: 'root',
    canonicalId: 'family',
    expectedCanonicalRevision: 1,
    bindings: Array.from({ length: 1001 }, (_, index) => ({
      id: index === 0 ? 'root' : `sku-${index}`,
      expectedRevision: 1,
    })),
  }
  expect(knowledgeReassociateSchema.safeParse(input).success).toBe(true)
  input.bindings.push({ id: 'overflow', expectedRevision: 1 })
  expect(knowledgeReassociateSchema.safeParse(input).success).toBe(false)
})

it('素材库列出已有本地附件，同一内容只出现一次，并校验工作区', async () => {
  const { runtime, repository } = fixture()
  const bytes = Buffer.from('existing material')
  const asset = repository.addAsset(bytes, { name: '产品资料.txt', mimeType: 'text/plain' })
  repository.addAsset(bytes, { name: '重复文件.txt', mimeType: 'text/plain' })
  const request = { workspaceId: 'workspace', operation: 'library-list' }
  expect(await runtime.request(request)).toEqual([
    { id: asset.id, name: asset.name, size: bytes.length, mimeType: asset.mimeType, uses: [] },
  ])
  await expect(runtime.request({ ...request, workspaceId: 'other' })).rejects.toThrow()
})

it.each(['old-workspace', '', 'workspace-other'])(
  '拒绝工作区 %s 的查询前不触发状态变更',
  async (workspaceId) => {
    const { repository, runtime } = fixture()
    const saved = repository.saveDraft({
      scope: { kind: 'store', storeId: 's' },
      question: '测试',
      answer: '保留',
    })
    const before = repository.listEntries()
    await expect(
      runtime.request({ workspaceId, operation: 'query', query: { type: 'summary' } }),
    ).rejects.toThrow()
    expect(repository.listEntries()).toEqual(before)
    expect(repository.getEntry(saved.id)?.approved).toBeNull()
  },
)
