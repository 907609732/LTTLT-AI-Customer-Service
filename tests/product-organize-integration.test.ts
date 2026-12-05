// @vitest-environment node
import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
  storedKnowledgePackageIds,
  waitForKnowledgeJob,
  deferredKnowledgeResult as deferred,
} from './helpers/knowledge-harness'
import { readFileSync, rmSync } from 'node:fs'

import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { createKnowledgeSourcePipeline } from '../electron/knowledge/source-pipeline'
import {
  createKnowledgeProductLearning,
  PRODUCT_CHECK_PROMPT,
} from '../electron/knowledge/product-learning'
import { productLearningJobView } from '../electron/knowledge/product-learning-view'
import { IMAGE_UNDERSTANDING_PROMPT } from '../electron/knowledge/image-understanding'
import { PRODUCT_FUSION_LITERAL_GROUPS_VERSION } from '../electron/knowledge/product-fusion-groups'
import {
  buildProductOrganizeInput,
  PRODUCT_ORGANIZE_PROMPT,
  PRODUCT_ORGANIZE_SECURITY_NOTE,
} from '../electron/knowledge/product-organize'
import { PRODUCT_AUTO_FILL_PROMPT } from '../electron/knowledge/product-auto-fill'
import type { KnowledgeRepository } from '../electron/knowledge/repository'
import type { KnowledgeJob } from '../src/shared/contracts/knowledge'
import type { KnowledgeModelPort } from '../electron/knowledge-runtime'
import { createKnowledgeRuntime } from '../electron/knowledge-runtime'
import { PRODUCT_TRAINING_PROMPT } from '../src/shared/knowledge/product-training-input'
import type { ProductHumanReviewView } from '../src/shared/contracts/product-human-review'
import type { ProductInputFact } from '../src/shared/contracts/product-knowledge'
import type { ProductOrganizeThinking } from '../src/shared/contracts/knowledge-pipeline'

const cleanup: (() => void)[] = []
afterEach(() => disposeKnowledgeResources(cleanup))
const ORGANIZE_TEXT =
  '# 商品知识库\n\n## 商品基本信息\n\n| 店铺 | 隔离店铺 |\n\n⚠️ 品牌型号原文未提及，待补充。'
const QUICK_TRAINING_TEXT = '# 商品知识库\n\n## 商品基本信息\n\n快速训练审核样本'
/** 隔离商品与模拟模型只验证协议、投影和恢复；不能作为真实商品语义或真实供应商用量。 */
async function setup(
  organize: KnowledgeModelPort['complete'] = async () => ORGANIZE_TEXT,
  questionCount = 2,
) {
  const directory = createKnowledgeTestDirectory('product-organize-')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'isolated' })
  cleanup.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '隔离门卡' })
  const binding = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 's',
    productId: 'p',
    title: '隔离门卡',
  })
  repo.saveSource({
    kind: 'platform',
    storeId: 's',
    bindingId: binding.id,
    label: '平台静态资料',
    text: JSON.stringify({
      productId: 'p',
      title: '隔离门卡',
      description: '仅支持M1型号',
      skus: [],
    }),
  })
  const asset = repo.addAsset(readFileSync('tests/fixtures/knowledge-ingestion/image.png'), {
    name: 'image.png',
    mimeType: 'image/png',
  })
  repo.saveSource({
    storeId: 's',
    bindingId: binding.id,
    kind: 'platform',
    label: '平台商品图片学习资料：carousel:1:',
    assetIds: [asset.id],
    locator: { imageAssetId: asset.id, image: 1 },
    text: JSON.stringify({
      productId: 'p',
      image: {
        group: 'carousel',
        position: 1,
        image_path: 'images/carousel_01.png',
        download_status: 'saved',
        assetId: asset.id,
        sha256: asset.sha256,
      },
    }),
  })
  const model = {
    complete: vi.fn<KnowledgeModelPort['complete']>(async (input) => {
      if (String(input.messages[0]?.content).startsWith(PRODUCT_TRAINING_PROMPT + '\n')) {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        return QUICK_TRAINING_TEXT
      }
      if (String(input.messages[0]?.content).startsWith(PRODUCT_ORGANIZE_PROMPT))
        return organize(input)
      if (input.messages[0]?.content === PRODUCT_AUTO_FILL_PROMPT) {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        const data = JSON.parse(String(input.messages[1]?.content)) as {
          questions: { id: string }[]
        }
        return JSON.stringify({
          suggestions: data.questions.map((question) => ({
            questionId: question.id,
            decision: 'keep-unknown',
            text: '现有资料无法确认，保留未知。',
            inputFactIds: [],
          })),
        })
      }
      if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        return JSON.stringify({
          facts: [
            {
              text: '正面印有M1型号，仅支持M1',
              kind: 'visible',
              conditions: ['仅支持M1型号'],
              sequence: null,
            },
          ],
          unknowns: [],
        })
      }
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const payload = JSON.parse(String(input.messages[1]?.content)) as {
        inputFacts: ProductInputFact[]
      }
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
        const fact = payload.inputFacts.find((item) => item.text.includes('仅支持M1'))!
        return JSON.stringify({
          passed: false,
          issues: ['请核实资料'],
          questions: Array.from({ length: questionCount }, (_, index) => ({
            text: `请核对第${index + 1}项安装限制。`,
            inputFactIds: [fact.id],
          })),
        })
      }
      return JSON.stringify({
        title: '隔离门卡',
        sections: [
          {
            id: 's1',
            title: '规格说明',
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
      })
    }),
    identity: () => 'mock-model',
    modelMode: () => 'local' as const,
    receptionBusy: () => false,
    vision: () => ({ supported: true, reason: '', maxImages: 1 }),
  }
  // 容量绑定已核验的模型身份；整理输入必须完整放进该窗口，不截断、不换模型。
  repo.saveSettings({
    verifiedModelWindows: [
      { modelIdentity: 'mock-model', contextWindowTokens: 262144, source: 'user' },
    ],
  })
  const ports = {
    repository: repo,
    model,
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web', storeName: '隔离店铺' }),
  }
  // 冻结既有文字wire，只验证整理协议；生产默认融合协议由主线专项覆盖。
  const learner = createKnowledgeProductLearning({
    ...ports,
    fusionWireVersion: PRODUCT_FUSION_LITERAL_GROUPS_VERSION,
  })
  cleanup.push(() => learner.dispose())
  const pipeline = createKnowledgeSourcePipeline({
    ...ports,
    chooseFiles: async () => [],
    chats: () => [],
  })
  cleanup.push(() => pipeline.dispose())
  const preview = await learner.estimate({
    storeId: 's',
    bindingId: binding.id,
    mode: 'standard',
    collectQuestions: true,
    unlimitedCalls: true,
    autoRetry: true,
  })
  const parentId = (await learner.start('s', binding.id, preview.estimateId)).jobId
  const base = { directory, repo, learner, pipeline, model, binding, parentId }
  await settled(base, parentId)
  const review = learner.humanReview.read('s', parentId)
  expect(review.questions).toHaveLength(questionCount)
  return { ...base, review }
}
async function settled(f: { repo: KnowledgeRepository }, jobId: string) {
  return waitForKnowledgeJob((jobId) => f.repo.getJob(jobId), jobId, {
    attempts: 2000,
    intervalMs: 10,
  })
}
function request(
  f: { parentId: string; review: ProductHumanReviewView },
  requestId = 'organize-once',
  thinking?: ProductOrganizeThinking,
) {
  return {
    action: 'product-review-organize' as const,
    storeId: 's',
    jobId: f.parentId,
    expectedReviewRevision: f.review.reviewRevision,
    sourceFingerprint: f.review.sourceFingerprint,
    requestId,
    ...(thinking ? { thinking } : {}),
  }
}
function autoFillRequest(
  f: { parentId: string; review: ProductHumanReviewView },
  requestId: string,
) {
  return {
    action: 'product-review-auto-fill' as const,
    storeId: 's',
    jobId: f.parentId,
    expectedReviewRevision: f.review.reviewRevision,
    sourceFingerprint: f.review.sourceFingerprint,
    requestId,
  }
}
function organizeChildren(repo: KnowledgeRepository, parentId: string) {
  return repo.rows<KnowledgeJob>('jobs').filter((job) => {
    const owner = job.payload.organize
    return (
      !!owner &&
      typeof owner === 'object' &&
      'parentJobId' in owner &&
      owner.parentJobId === parentId
    )
  })
}

function keysOf(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) keysOf(item, into)
    return into
  }
  if (!value || typeof value !== 'object') return into
  for (const [key, item] of Object.entries(value)) {
    into.add(key)
    keysOf(item, into)
  }
  return into
}

it('整理只创建一个子任务、只调用一次模型并把结果持久化为只读输入框文本', async () => {
  const f = await setup()
  const parentBefore = f.repo.getJob(f.parentId)!
  const started = (await f.pipeline.request(request(f))) as { jobId: string; parentJobId: string }
  expect(started.parentJobId).toBe(f.parentId)
  expect(organizeChildren(f.repo, f.parentId)).toHaveLength(1)
  const child = await settled(f, started.jobId)
  expect(child).toMatchObject({
    status: 'succeeded',
    checkpoint: { stage: 'done', submittedCalls: 1, organizeText: ORGANIZE_TEXT },
  })
  expect(child.error).toContain('未保存回答、未改变或发布知识')
  expect(child.payload).toMatchObject({ maxCalls: 2, unlimitedCalls: false, autoRetry: false })
  // 父任务仍是待人工补充：不保存回答、不改变人工问题、不发布知识。
  const parentAfter = f.repo.getJob(f.parentId)!
  expect(parentAfter.status).toBe('paused')
  expect(parentAfter.checkpoint.humanReview).toEqual(parentBefore.checkpoint.humanReview)
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
  const read = await f.pipeline.request({
    action: 'product-review-organize-read',
    storeId: 's',
    jobId: f.parentId,
  })
  expect(read).toMatchObject({
    jobId: started.jobId,
    status: 'succeeded',
    text: ORGANIZE_TEXT,
    // error字段原样返回任务说明；succeeded时它不是失败，界面不按告警显示。
    error: '知识库整理结果已生成；未保存回答、未改变或发布知识。',
  })
  // 常驻任务列表只给父任务关联；正文只经 organize-read 按需读取。
  expect(productLearningJobView(f.repo, parentAfter).checkpoint.organizeText).toBeUndefined()
  const childView = productLearningJobView(f.repo, f.repo.getJob(started.jobId)!)
  expect(childView.payload.organize).toEqual({ parentJobId: f.parentId })
  expect(childView.checkpoint.organizeText).toBeUndefined()
  // 同一请求ID幂等，不重复计费。
  const calls = f.model.complete.mock.calls.length
  expect(await f.pipeline.request(request(f))).toEqual(started)
  expect(f.model.complete.mock.calls.length).toBe(calls)
  expect(organizeChildren(f.repo, f.parentId)).toHaveLength(1)
}, 30000)

it('人工修改另存为独立字段，通过审核按修改稿发布，已审核时拒绝直接改正文', async () => {
  const f = await setup()
  const started = (await f.pipeline.request(request(f))) as { jobId: string }
  const child = await settled(f, started.jobId)
  const edited = ORGANIZE_TEXT.replace('隔离店铺', '人工改写店铺')
  const saved = (await f.pipeline.request({
    action: 'product-review-organize-save',
    storeId: 's',
    jobId: f.parentId,
    expectedJobRevision: child.revision,
    text: edited,
  })) as { jobId: string; revision: number }
  expect(saved).toEqual({ jobId: started.jobId, revision: child.revision + 1 })
  // AI原稿保留；读取优先返回人工修改。
  const stored = f.repo.getJob(started.jobId)!
  expect(stored.checkpoint.organizeText).toBe(ORGANIZE_TEXT)
  expect(stored.checkpoint.organizeEditedText).toBe(edited)
  // 常驻任务视图同样剥离人工修改正文。
  expect(productLearningJobView(f.repo, stored).checkpoint.organizeEditedText).toBeUndefined()
  expect(
    await f.pipeline.request({
      action: 'product-review-organize-read',
      storeId: 's',
      jobId: f.parentId,
    }),
  ).toMatchObject({ text: edited, revision: saved.revision })
  // 旧版本保存被CAS拒绝，不覆盖已经保存的修改。
  await expect(
    f.pipeline.request({
      action: 'product-review-organize-save',
      storeId: 's',
      jobId: f.parentId,
      expectedJobRevision: child.revision,
      text: '# 覆盖稿',
    }),
  ).rejects.toThrow('revision conflict')
  expect(f.repo.getJob(started.jobId)!.checkpoint.organizeEditedText).toBe(edited)
  // 人工审核发布的是修改稿，不是AI原稿。
  await f.pipeline.request({
    action: 'product-review-organize-approve',
    storeId: 's',
    jobId: f.parentId,
  })
  const published = f.repo.productPacks.read(f.binding.id).published!
  expect(
    published.content.sections.flatMap((section) => section.facts.map((fact) => fact.text)),
  ).toContain('| 店铺 | 人工改写店铺 |')
  // 已通过审核时正文与正式包必须一致；先撤回再改。
  await expect(
    f.pipeline.request({
      action: 'product-review-organize-save',
      storeId: 's',
      jobId: f.parentId,
      expectedJobRevision: f.repo.getJob(started.jobId)!.revision,
      text: '# 审核后改写',
    }),
  ).rejects.toThrow('请先撤回审核')
}, 30000)

it('整理任务把用户选择的思考档位冻结并传给模型', async () => {
  const f = await setup()
  const started = (await f.pipeline.request(request(f, 'organize-thinking', 'high'))) as {
    jobId: string
  }
  expect(f.repo.getJob(started.jobId)!.payload.organizeThinking).toBe('high')
  expect((await settled(f, started.jobId)).status).toBe('succeeded')
  const call = f.model.complete.mock.calls.find(([input]) =>
    String(input.messages[0]?.content).startsWith(PRODUCT_ORGANIZE_PROMPT),
  )
  expect(call?.[0].reasoningEffort).toBe('high')
}, 30000)

it('发送精简投影：不含内部ID、证据、覆盖或指纹，且问题/资料数量与源任务一致', async () => {
  const f = await setup()
  const parent = f.repo.getJob(f.parentId)!
  const started = (await f.pipeline.request(request(f))) as { jobId: string }
  await settled(f, started.jobId)
  const sent = f.model.complete.mock.calls.find(([input]) =>
    String(input.messages[0]?.content).startsWith(PRODUCT_ORGANIZE_PROMPT),
  )
  expect(sent).toBeDefined()
  const messages = sent![0].messages
  expect(String(messages[0]?.content)).toBe(
    `${PRODUCT_ORGANIZE_PROMPT}\n\n${PRODUCT_ORGANIZE_SECURITY_NOTE}`,
  )
  const payload = JSON.parse(String(messages[1]?.content)) as {
    product: { storeName: string | null; platform: string | null; productId: string }
    progress: { questions: number; batches: number }
    sourceInputs: unknown[]
    imageUnderstandings: unknown[]
    knowledgeSections: { title: string; facts: { batchIndex: number }[] }[]
    reviewQuestions: unknown[]
  }
  const plan = parent.payload as { inputs: unknown[]; images: unknown[] }
  expect(payload.product).toMatchObject({
    storeName: '隔离店铺',
    platform: 'pdd-web',
    productId: 'p',
  })
  expect(payload.sourceInputs).toHaveLength(plan.inputs.length)
  expect(payload.imageUnderstandings).toHaveLength(plan.images.length)
  expect(payload.reviewQuestions).toHaveLength(f.review.questions.length)
  expect(payload.progress.questions).toBe(f.review.questions.length)
  expect(payload.progress.batches).toBeGreaterThan(0)
  expect(payload.knowledgeSections.length).toBeGreaterThan(0)
  // 递归检查键名；rawResponse 可包含任意文字，因此不能对JSON字符串做子串判断。
  const keys = keysOf(payload)
  for (const forbidden of ['inputFactIds', 'evidence', 'coverage', 'sourceFingerprint'])
    expect(keys.has(forbidden)).toBe(false)
}, 30000)

it('活动整理任务期间拒绝重复整理与自动补齐，结束后仍可再次明确整理', async () => {
  // 与既有UI测试的deferred同法：用受控闸门证明“任务仍在运行”时的拒绝，不猜等待时长。
  const gate = deferred<string>()
  const f = await setup(async () => gate.promise, 1)
  const started = (await f.pipeline.request(request(f))) as { jobId: string }
  await vi.waitFor(() => expect(f.repo.getJob(started.jobId)!.status).toBe('running'))
  expect(() => f.learner.organizeReview(request(f, 'second'))).toThrow('已有知识库整理任务未结束')
  expect(() => f.learner.autoFillReview(autoFillRequest(f, 'auto-during-organize'))).toThrow(
    '知识库整理任务未结束',
  )
  expect(organizeChildren(f.repo, f.parentId)).toHaveLength(1)
  gate.resolve(ORGANIZE_TEXT)
  expect((await settled(f, started.jobId)).status).toBe('succeeded')
  // 终态任务不阻止新的付费整理；新的请求ID创建新子任务。
  const again = (await f.pipeline.request(request(f, 'organize-second'))) as { jobId: string }
  expect(again.jobId).not.toBe(started.jobId)
  expect((await settled(f, again.jobId)).status).toBe('succeeded')
  expect(organizeChildren(f.repo, f.parentId)).toHaveLength(2)
}, 30000)

it('revision变化或窗口不足时在创建任务前停止，不产生任何模型调用', async () => {
  const f = await setup()
  expect(() =>
    f.learner.organizeReview({
      ...request(f),
      expectedReviewRevision: f.review.reviewRevision + 1,
    }),
  ).toThrow('revision conflict')
  const calls = f.model.complete.mock.calls.length
  f.repo.saveSettings({
    verifiedModelWindows: [
      { modelIdentity: 'mock-model', contextWindowTokens: 16384, source: 'user' },
    ],
  })
  expect(() => f.learner.organizeReview(request(f, 'organize-small-window'))).toThrow(
    '超过当前已核验窗口的安全上限',
  )
  expect(organizeChildren(f.repo, f.parentId)).toHaveLength(0)
  expect(f.model.complete.mock.calls.length).toBe(calls)
  expect(await f.learner.organizeRead('s', f.parentId)).toEqual({
    jobId: null,
    status: 'none',
    text: '',
    error: '',
    approved: false,
    publishedVersionId: null,
    revision: null,
  })
}, 30000)

it('两条训练共用正式指针，旧入口撤回不能影响新版本，按店清理会移除包历史', async () => {
  const f = await setup()
  const { jobId } = f.learner.organizeReview(request(f))
  expect((await settled(f, jobId)).status).toBe('succeeded')
  const organized = f.learner.organizeApprove({
    action: 'product-review-organize-approve',
    storeId: 's',
    jobId: f.parentId,
  })
  const binding = { storeId: 's', bindingId: f.binding.id }
  await f.pipeline.request({ action: 'train-product-knowledge', ...binding })
  expect(f.learner.trainingRead('s', f.binding.id)).toMatchObject({
    text: QUICK_TRAINING_TEXT,
    approved: false,
  })
  expect(f.repo.productPacks.getState(f.binding.id).publishedVersionId).toBe(
    organized.publishedVersionId,
  )

  const trained = f.learner.trainingApprove({ action: 'product-training-approve', ...binding })
  expect(trained.previousPublishedVersionId).toBe(organized.publishedVersionId)
  expect(f.repo.productPacks.getState(f.binding.id).publishedVersionId).toBe(
    trained.publishedVersionId,
  )
  expect(storedKnowledgePackageIds(f.directory, f.binding.id)).toContain(
    organized.publishedVersionId,
  )
  expect(() =>
    f.learner.organizeWithdraw({
      action: 'product-review-organize-withdraw',
      storeId: 's',
      jobId: f.parentId,
    }),
  ).toThrow('当前正式包不是本次整理结果')

  // 试问读取正式投影，记录送入模拟模型的真实消息；撤回后必须阻止再次调用模型。
  const simulate = vi.fn<KnowledgeModelPort['complete']>(async () => '模拟试问结果')
  const runtime = createKnowledgeRuntime({
    repository: f.repo,
    workspaceId: 'isolated',
    assertActive() {},
    changed() {},
    stores: () => [{ id: 's', platform: 'pdd-web', storeName: '隔离店铺' }],
    modelMode: () => 'local',
    packageReceptionEnabled: () => true,
  })
  cleanup.push(() => runtime.dispose())
  runtime.setModel({
    complete: simulate,
    vision: () => ({ supported: false, maxImages: 0, reason: '' }),
  })
  const trial = {
    workspaceId: 'isolated',
    operation: 'trial' as const,
    input: { storeId: 's', productId: 'p', query: '商品 p 的资料是什么？' },
  }
  await expect(runtime.request(trial)).resolves.toMatchObject({ answer: '模拟试问结果' })
  const sent = JSON.stringify(simulate.mock.calls[0]?.[0].messages)
  expect(sent).toContain('快速训练审核样本')
  expect(sent).not.toContain('品牌型号原文未提及')
  expect(f.learner.trainingWithdraw({ action: 'product-training-withdraw', ...binding })).toEqual({
    jobId: trained.jobId,
    withdrawn: true,
  })
  await runtime.request(trial)
  expect(simulate).toHaveBeenCalledTimes(1)

  const other = f.repo.bindProduct({
    storeId: 'other',
    canonicalId: f.binding.canonicalId,
    productId: f.binding.productId,
    title: '他店隔离商品',
  })
  f.learner.saveTraining('other', other.id, QUICK_TRAINING_TEXT)
  const otherVersion = f.learner.trainingApprove({
    action: 'product-training-approve',
    storeId: 'other',
    bindingId: other.id,
  })
  // 临时库中清理本店，同时核对同商品编号的他店正式版本仍然可用。
  expect(f.repo.purgeStore('s').bindings).toBe(1)
  expect(f.repo.getBinding(f.binding.id)).toBeNull()
  expect(f.repo.listSources({ storeId: 's' })).toEqual([])
  expect(storedKnowledgePackageIds(f.directory, f.binding.id)).toEqual([])
  expect(f.repo.productPacks.getState(f.binding.id).publishedVersionId).toBeNull()
  expect(f.repo.productPacks.getState(other.id).publishedVersionId).toBe(
    otherVersion.publishedVersionId,
  )
  expect(f.repo.productPacks.project(other.id).status).toBe('valid')
}, 30000)

it('通过审核把整理稿发布为正式知识并可撤回，重复审核不重复发布', async () => {
  const f = await setup()
  const started = (await f.pipeline.request(request(f))) as { jobId: string }
  await settled(f, started.jobId)
  const approved = (await f.pipeline.request({
    action: 'product-review-organize-approve',
    storeId: 's',
    jobId: f.parentId,
  })) as { jobId: string; publishedVersionId: string; previousPublishedVersionId: string | null }
  expect(approved).toMatchObject({ jobId: started.jobId, previousPublishedVersionId: null })
  const view = f.repo.productPacks.read(f.binding.id)
  expect(view.state.publishedVersionId).toBe(approved.publishedVersionId)
  expect(view.state.authoritative).toBe(true)
  const published = view.published!
  // 证书是这次人工点击；没有AI独立校验，策略记录为quick。
  expect(published.review?.mode).toBe('manual')
  expect(published.validation).toMatchObject({ status: 'passed', strategy: 'quick' })
  expect(published.content.sections.map((section) => section.title)).toEqual(['商品基本信息'])
  expect(published.content.sections[0]!.facts.map((fact) => fact.text)).toEqual([
    '| 店铺 | 隔离店铺 |',
    '⚠️ 品牌型号原文未提及，待补充。',
  ])
  // 接待/试问使用的就是该正式包投影。
  expect(view.projection).toMatchObject({ status: 'valid', authoritative: true })
  expect(view.projection!.compactText).toContain('隔离店铺')
  // 读取返回已通过审核状态；重复点击幂等，不新增版本。
  expect(await f.learner.organizeRead('s', f.parentId)).toMatchObject({
    approved: true,
    publishedVersionId: approved.publishedVersionId,
  })
  const versions = storedKnowledgePackageIds(f.directory, f.binding.id).length
  expect(
    await f.learner.organizeApprove({
      action: 'product-review-organize-approve',
      storeId: 's',
      jobId: f.parentId,
    }),
  ).toEqual({
    jobId: started.jobId,
    publishedVersionId: approved.publishedVersionId,
    previousPublishedVersionId: null,
  })
  expect(storedKnowledgePackageIds(f.directory, f.binding.id)).toHaveLength(versions)
  // 整理来源不进入学习静态输入：原冻结计划仍可再次整理（成功完成，不留悬挂任务）。
  const again = f.learner.organizeReview(request(f, 'organize-after-approve'))
  expect((await settled(f, again.jobId)).status).toBe('succeeded')
  // 撤回只撤本次正式包，不恢复旧知识。
  expect(
    await f.pipeline.request({
      action: 'product-review-organize-withdraw',
      storeId: 's',
      jobId: f.parentId,
    }),
  ).toEqual({ jobId: started.jobId, withdrawn: true })
  const withdrawn = f.repo.productPacks.read(f.binding.id)
  expect(withdrawn.state.publishedVersionId).toBeNull()
  expect(withdrawn.state.withdrawn).toBe(true)
  expect(withdrawn.projection!.status).not.toBe('valid')
  expect(await f.learner.organizeRead('s', f.parentId)).toMatchObject({
    approved: false,
    publishedVersionId: null,
  })
  expect(() =>
    f.learner.organizeWithdraw({
      action: 'product-review-organize-withdraw',
      storeId: 's',
      jobId: f.parentId,
    }),
  ).toThrow('当前正式包不是本次整理结果')
  // 撤回后可再次明确通过审核。
  const reapproved = (await f.learner.organizeApprove({
    action: 'product-review-organize-approve',
    storeId: 's',
    jobId: f.parentId,
  })) as { publishedVersionId: string }
  expect(f.repo.productPacks.read(f.binding.id).state.publishedVersionId).toBe(
    reapproved.publishedVersionId,
  )
}, 30000)

it('整理发布后已落盘的自动补齐建议仍按自身上下文显示并被复用', async () => {
  const f = await setup()
  const auto = (await f.pipeline.request(autoFillRequest(f, 'auto-before-approve'))) as {
    jobId: string
  }
  expect((await settled(f, auto.jobId)).status).toBe('succeeded')
  const before = f.learner.humanReview.read('s', f.parentId)
  expect(before.questions.every((question) => !!question.suggestion)).toBe(true)
  const started = (await f.pipeline.request(request(f, 'organize-before-approve'))) as {
    jobId: string
  }
  await settled(f, started.jobId)
  await f.pipeline.request({
    action: 'product-review-organize-approve',
    storeId: 's',
    jobId: f.parentId,
  })
  // 发布推进了商品包版本，但父问题快照和来源未变；已保存建议必须继续显示。
  const after = f.learner.humanReview.read('s', f.parentId)
  expect(after.questions.every((question) => !!question.suggestion)).toBe(true)
  expect(after.questions.map((question) => question.suggestion)).toEqual(
    before.questions.map((question) => question.suggestion),
  )
  // 再次点击沿同一请求Id和上下文复用已完成建议，不重复计费。
  const calls = f.model.complete.mock.calls.length
  expect(f.learner.autoFillReview(autoFillRequest(f, 'auto-after-approve'))).toEqual({
    jobId: auto.jobId,
    parentJobId: f.parentId,
  })
  expect(f.model.complete.mock.calls.length).toBe(calls)
}, 30000)

it('整理发布后未落盘的自动补齐可强制创建并完成', async () => {
  const f = await setup()
  const started = (await f.pipeline.request(request(f, 'organize-before-auto'))) as {
    jobId: string
  }
  await settled(f, started.jobId)
  await f.pipeline.request({
    action: 'product-review-organize-approve',
    storeId: 's',
    jobId: f.parentId,
  })
  const auto = f.learner.autoFillReview(autoFillRequest(f, 'auto-after-approve'))
  expect((await settled(f, auto.jobId)).status).toBe('succeeded')
  expect(f.learner.humanReview.read('s', f.parentId).questions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        suggestion: expect.objectContaining({ decision: 'keep-unknown' }),
      }),
    ]),
  )
}, 30000)

it('投影合并同标题章节、保留批次顺序与真实回答，图片结果缺失时整体停止', async () => {
  const directory = createKnowledgeTestDirectory('product-organize-build-')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const seed = createKnowledgeRepository({ directory, workspaceId: 'isolated' })
  cleanup.push(() => seed.dispose())
  const canonical = seed.saveCanonical({ title: '隔离门卡' })
  const binding = seed.bindProduct({
    canonicalId: canonical.id,
    storeId: 's',
    productId: 'p',
    title: '隔离门卡',
  })
  const inputFact = {
    id: 'input-1',
    text: '仅支持M1型号',
    kind: 'static' as const,
    skuIds: [],
    evidence: [{ kind: 'source' as const, sourceId: 'source-1', revision: 1, fingerprint: 'hash' }],
  }
  const cacheKey = 'a'.repeat(64)
  const contentHash = 'b'.repeat(64)
  const imagePath = 'images/carousel_01.png'
  const result = {
    schemaVersion: 1 as const,
    id: 'result-1',
    cacheKey,
    contentHash,
    assetId: 'asset',
    promptVersion: 'prompt',
    preprocessingVersion: 'tiles',
    modelFingerprint: 'mock-model',
    status: 'complete' as const,
    rawResponse: '完整识别返回',
    result: {
      facts: [{ text: '正面印有M1', kind: 'visible' as const, anchors: ['M1'] }],
      unknowns: ['背面型号末位不清晰'],
    },
    createdAt: 1,
    finishReason: 'stop',
  }
  const parent: KnowledgeJob = {
    id: 'parent',
    kind: 'learn',
    storeId: 's',
    status: 'paused',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    progress: { completed: 0, total: 0 },
    error: '',
    payload: {
      productLearning: true,
      storeId: 's',
      bindingId: binding.id,
      title: '隔离门卡',
      skuIds: [],
      inputs: [inputFact],
      images: [{ imagePath, skuIds: [], cacheKey, contentHash }],
      imageBindings: [
        { imagePath, skuIds: [], cacheKey, contentHash },
        { imagePath: 'images/sku_01.png', skuIds: ['sku-1'], cacheKey, contentHash },
      ],
    },
    checkpoint: {
      independentChecks: 2,
      batchResults: [
        {
          batchIndex: 1,
          passed: false,
          programErrors: [],
          checkIssues: ['请核实'],
          candidate: {
            schemaVersion: 1,
            title: '隔离门卡',
            sections: [
              {
                id: 's1',
                title: '规格说明',
                facts: [
                  {
                    id: 'fact-1',
                    text: '仅支持M1型号',
                    skuIds: [],
                    inputFactIds: [inputFact.id],
                  },
                ],
              },
            ],
            inputs: [inputFact],
          },
        },
        {
          batchIndex: 0,
          passed: true,
          programErrors: [],
          checkIssues: [],
          candidate: {
            schemaVersion: 1,
            title: '隔离门卡',
            sections: [
              {
                id: 's0',
                title: '规格说明',
                facts: [
                  { id: 'fact-0', text: '厚度2mm', skuIds: [], inputFactIds: [inputFact.id] },
                ],
              },
              {
                id: 's2',
                title: '使用方法',
                facts: [
                  {
                    id: 'fact-2',
                    text: '先断电再安装',
                    skuIds: [],
                    inputFactIds: [inputFact.id],
                    steps: ['先断电', '再安装'],
                  },
                ],
              },
            ],
            inputs: [inputFact],
            conflicts: [{ id: 'c1', scope: 'facts', factIds: ['fact-0'], reason: '资料前后矛盾' }],
            unknowns: ['原图型号末位无法辨认'],
          },
        },
      ],
      humanReview: {
        schemaVersion: 1,
        revision: 4,
        sourceFingerprint: 'source',
        phase: 'awaiting-answers',
        round: 1,
        questions: [
          {
            id: 'q1',
            kind: 'unknown',
            text: '请确认实际型号',
            batchIndexes: [0],
            inputFactIds: [inputFact.id],
            skuIds: [],
            sourceRefs: [],
          },
          {
            id: 'q2',
            kind: 'semantic',
            text: '请确认安装方向',
            batchIndexes: [1],
            inputFactIds: [inputFact.id],
            skuIds: [],
            sourceRefs: [],
          },
        ],
        answers: [
          {
            questionId: 'q2',
            decision: 'answer',
            text: '人工确认方向为正面朝上',
            sourceId: 'manual-source',
            savedAt: 2,
          },
        ],
        suggestions: [
          { questionId: 'q1', decision: 'keep-unknown', text: '资料无法确认', inputFactIds: [] },
        ],
        autoFillIssues: [{ questionId: 'q2', reason: '本题已有人工回答', batchIndex: 1 }],
      },
    },
  }
  const results = new Map<string, unknown>([[cacheKey, result]])
  // 只投影整理所需端口；测试不写库、不启动任务。
  const repository = {
    getBinding: (id: string) => (id === binding.id ? { productId: 'p' } : undefined),
    productPacks: { imageResults: { get: (key: string) => results.get(key) ?? null } },
  } as unknown as KnowledgeRepository
  const input = buildProductOrganizeInput({
    repository,
    parent,
    getStore: () => ({ id: 's', platform: 'pdd-web', storeName: '隔离店铺' }),
  })
  expect(input.product.productId).toBe('p')
  expect(input.imageUnderstandings).toHaveLength(1)
  expect(input.imageUnderstandings[0]!.sourcePaths).toEqual([
    { imagePath, skuIds: [] },
    { imagePath: 'images/sku_01.png', skuIds: ['sku-1'] },
  ])
  expect(input.imageUnderstandings[0]!.facts[0]).toEqual({
    text: '正面印有M1',
    kind: 'visible',
    anchors: ['M1'],
  })
  expect(input.imageUnderstandings[0]!.rawResponse).toBe('完整识别返回')
  // 批次按batchIndex升序，同标题章节合并并保留首次出现顺序；事实带来源批次。
  expect(input.batches.map((batch) => batch.batchIndex)).toEqual([0, 1])
  expect(input.knowledgeSections.map((section) => section.title)).toEqual(['规格说明', '使用方法'])
  expect(input.knowledgeSections[0]!.facts.map((fact) => [fact.text, fact.batchIndex])).toEqual([
    ['厚度2mm', 0],
    ['仅支持M1型号', 1],
  ])
  expect(input.knowledgeSections[1]!.facts[0]!.steps).toEqual(['先断电', '再安装'])
  expect(input.progress).toMatchObject({
    imagesCompleted: 1,
    imagesTotal: 1,
    sourcePositions: 2,
    batches: 2,
    passedBatches: 1,
    independentChecks: 2,
    questions: 2,
    answeredQuestions: 1,
  })
  expect(input.conflicts).toEqual([
    { scope: 'facts', skuIds: [], reason: '资料前后矛盾', batchIndex: 0 },
  ])
  expect(input.unknowns).toEqual([{ text: '原图型号末位无法辨认', batchIndex: 0 }])
  expect(input.reviewQuestions[0]).toEqual({
    kind: 'unknown',
    text: '请确认实际型号',
    skuIds: [],
    suggestion: { decision: 'keep-unknown', text: '资料无法确认' },
  })
  expect(input.reviewQuestions[1]!.issue).toEqual({ reason: '本题已有人工回答' })
  expect(input.humanAnswers).toEqual([
    { question: '请确认安装方向', decision: 'answer', text: '人工确认方向为正面朝上' },
  ])
  const keys = keysOf(input)
  for (const forbidden of [
    'inputFactIds',
    'evidence',
    'coverage',
    'sourceFingerprint',
    'id',
    'cacheKey',
  ])
    expect(keys.has(forbidden)).toBe(false)
  // 缺少当前像素结果时整体停止，不发送部分素材。
  results.clear()
  expect(() => buildProductOrganizeInput({ repository, parent })).toThrow(
    '图片理解结果缺失或不完整',
  )
})

it.each(['wrong-store', 'stale-review', 'forged-source'] as const)(
  '整理请求的 %s 在调用模型前闭锁，不创建子任务',
  async (reason) => {
    const f = await setup()
    const before = f.repo.getJob(f.parentId)
    const jobs = f.repo.listJobs().total
    const calls = f.model.complete.mock.calls.length
    const input = request(f)
    if (reason === 'wrong-store') input.storeId = 'other'
    if (reason === 'stale-review') input.expectedReviewRevision += 1
    if (reason === 'forged-source') input.sourceFingerprint = 'forged'
    expect(() => f.learner.organizeReview(input)).toThrow()
    expect(f.repo.getJob(f.parentId)).toEqual(before)
    expect(f.repo.listJobs().total).toBe(jobs)
    expect(f.model.complete).toHaveBeenCalledTimes(calls)
  },
  30000,
)
