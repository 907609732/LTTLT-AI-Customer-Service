// @vitest-environment node
import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
  waitForKnowledgeJob,
} from './helpers/knowledge-harness'
import { readFileSync, rmSync, unlinkSync, writeFileSync, readdirSync } from 'node:fs'

import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createCanvas } from '@napi-rs/canvas'
import { LEARNING_BODY_BYTES } from '../electron/knowledge/learning-image-budget'
import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { inspectKnowledgeBackup } from '../electron/knowledge/backup'
import { createKnowledgeSourcePipeline } from '../electron/knowledge/source-pipeline'
import {
  createKnowledgeProductLearning as createProductionKnowledgeProductLearning,
  PRODUCT_CHECK_PROMPT,
  PRODUCT_FUSION_PROMPT,
  PRODUCT_GLOBAL_CHECK_PROMPT,
  productReceivedRegenerationContext,
} from '../electron/knowledge/product-learning'
import {
  IMAGE_UNDERSTANDING_PROMPT,
  IMAGE_UNDERSTANDING_PROMPT_VERSION,
  IMAGE_PREPROCESSING_VERSION,
  learningSubmissionClock,
  imageUnderstandingCacheKey,
  imageUnderstandingOutputSchema,
} from '../electron/knowledge/image-understanding'
import type { KnowledgeModelPort } from '../electron/knowledge-runtime'
import { productKnowledgePackageSchema } from '../src/shared/contracts/product-knowledge'
import { productHumanReviewViewSchema } from '../src/shared/contracts/product-human-review'
import type {
  ProductInputFact,
  ProductKnowledgePackage,
} from '../src/shared/contracts/product-knowledge'
import { productKnowledgeHash } from '../electron/knowledge/product-pack'
import type { KnowledgeSource } from '../src/shared/contracts/knowledge'
import { estimateContextTokens, type ModelMessages } from '../electron/context-compression'
import * as contextBudget from '../electron/context-compression'
import * as sourceParts from '../electron/knowledge/sources'
import type { ProductKnowledgeDiagnostic } from '../electron/knowledge/product-diagnostics'
import {
  PRODUCT_FUSION_WIRE_VERSION,
  createProductFusionAliases,
  restoreProductFusionInputReferences,
} from '../electron/knowledge/product-fusion-wire'
import {
  PRODUCT_FUSION_GROUPS_VERSION,
  PRODUCT_FUSION_LITERAL_GROUPS_VERSION,
} from '../electron/knowledge/product-fusion-groups'
import { PRODUCT_FUSION_COVERAGE_WIRE_VERSION } from '../electron/knowledge/product-fusion-coverage'
import { PRODUCT_FUSION_SCOPED_WIRE_VERSION } from '../electron/knowledge/product-fusion-scoped'
import { PRODUCT_FUSION_SCOPED_PROMPT } from '../electron/knowledge/product-fusion-scoped-prompt'
import { PRODUCT_FUSION_COVERAGE_PROMPT } from '../electron/knowledge/product-fusion-coverage-prompt'
import { PRODUCT_LITERAL_CITATION_RULE_VERSION } from '../electron/knowledge/product-literal-citations'

/** 历史回归继续测试其真实旧契约；新图协议用例显式选择新wire，不把旧坏响应洗成新结果。 */
const createKnowledgeProductLearning = (
  options: Parameters<typeof createProductionKnowledgeProductLearning>[0],
) =>
  createProductionKnowledgeProductLearning({
    ...options,
    fusionWireVersion: options.fusionWireVersion ?? PRODUCT_FUSION_LITERAL_GROUPS_VERSION,
  })

const cleanup: (() => void)[] = []
const retainedUnknown = (text: string) => /^(?:图片|人工)待核实限制：/u.test(text)
afterEach(() => {
  disposeKnowledgeResources(cleanup)
})

/** 金标准由合成原料固定，模型mock只验证协议和隔离，不能充当真实商品语义验收。 */
function fusion(inputs: ProductInputFact[]) {
  return {
    title: '测试门卡',
    sections: [
      {
        id: 'facts',
        title: '使用与规格',
        facts: inputs
          .map((input, index) => ({
            id: `f${index}`,
            text: input.text,
            skuIds: input.skuIds,
            inputFactIds: [input.id],
            conditions: input.conditions ?? [],
            exceptions: input.exceptions ?? [],
            steps: input.steps ?? [],
            protected: input.protected,
            risk: 'normal',
          }))
          .filter((fact) => !retainedUnknown(fact.text)),
      },
    ],
    conflicts: [],
    unknowns: inputs.filter((input) => retainedUnknown(input.text)).map((input) => input.text),
    coverage: inputs.map((input, index) => ({
      inputFactId: input.id,
      disposition: retainedUnknown(input.text) ? 'unclear' : 'used',
      factIds: retainedUnknown(input.text) ? [] : [`f${index}`],
      reason: retainedUnknown(input.text) ? '原始未知限制保留于unknowns。' : '',
    })),
  }
}
/** 合成新wire正例只生成唯一coverage图；这不是对真实模型旧响应的转换器。 */
function coverageFusion(inputs: ProductInputFact[]) {
  const candidate = fusion(inputs)
  return {
    ...candidate,
    sections: candidate.sections.map((section) => ({
      ...section,
      facts: section.facts.map((fact) => ({
        id: fact.id,
        text: fact.text,
        skuIds: fact.skuIds,
        conditions: fact.conditions,
        exceptions: fact.exceptions,
        steps: fact.steps,
        protected: fact.protected,
        risk: fact.risk,
      })),
    })),
  }
}
interface ScopedFixturePayload {
  inputIdProtocol: string
  scopedInputs: {
    id: string
    skuIds: string[]
    originalScopes: string[][]
    inputFacts: ProductInputFact[]
  }[]
  programRetainedUnknowns?: { inputFactId: string; text: string; skuIds: string[] }[]
  outputSchemaExample?: unknown
  outputContractHints?: { conflictScopeValues: string[]; coverageDispositionValues: string[] }
}
/** 新分区wire合成夹具，不读取或改写任何真实模型响应；最终scope由真实解码器填入。 */
function scopedFusion(payload: ScopedFixturePayload) {
  return {
    title: '测试门卡',
    partitions: payload.scopedInputs.map((partition) => {
      const base = coverageFusion(partition.inputFacts)
      return {
        id: partition.id,
        sections: base.sections.map((section) => ({
          id: section.id,
          title: section.title,
          facts: section.facts.map((fact) => ({
            id: fact.id,
            text: fact.text,
            conditions: fact.conditions,
            exceptions: fact.exceptions,
            steps: fact.steps,
            risk: fact.risk,
            protected: fact.protected,
          })),
        })),
        coverage: base.coverage,
      }
    }),
    conflicts: [],
    unknowns: [],
  }
}
/** 同一真实fixture像素关联通用/单支，另含两支规格，验证程序scope而非模型选SKU。 */
function addScopedSkuFixture(f: ReturnType<typeof setup>, withImage: boolean) {
  const one = f.repo.bindProduct({
    canonicalId: f.binding.canonicalId,
    storeId: 's',
    productId: 'p',
    skuId: 'one',
    title: '单支装',
  })
  f.repo.bindProduct({
    canonicalId: f.binding.canonicalId,
    storeId: 's',
    productId: 'p',
    skuId: 'two',
    title: '两支装',
  })
  const source = revise(
    f,
    f.staticSource,
    JSON.stringify({
      ...JSON.parse(f.staticSource.text),
      skus: [
        { skuId: 'one', specs: [{ name: '规格', value: '单支装' }] },
        { skuId: 'two', specs: [{ name: '规格', value: '两支装' }] },
      ],
    }),
  )
  if (withImage)
    f.repo.saveSource({
      storeId: 's',
      bindingId: one.id,
      kind: 'platform',
      label: '平台商品图片学习资料：sku:1:',
      assetIds: [f.asset.id],
      locator: { imageAssetId: f.asset.id, image: 1 },
      text: JSON.stringify({
        productId: 'p',
        image: {
          group: 'sku',
          position: 1,
          image_path: 'images/sku-one.png',
          download_status: 'saved',
          assetId: f.asset.id,
          sha256: f.asset.sha256,
        },
      }),
    })
  return source
}
/** 字段确实不符合输出契约；不能靠填任意来源ID或删除未知原文伪造修复成功。 */
function invalidProductContract(inputs: ProductInputFact[]) {
  const candidate = fusion(inputs)
  candidate.sections[0]!.facts[0]!.inputFactIds = []
  return JSON.stringify({
    ...candidate,
    unknowns: [{ text: '原图型号末位无法辨认', inputFactIds: [inputs[0]!.id] }],
  })
}
/** 诊断与示例必须作为user数据随真实请求发送，程序system只承载固定纠正规则。 */
function correctionPayload(messages: ModelMessages) {
  const matches: { purpose: string; diagnostics: string; schemaExample: unknown }[] = []
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.content !== 'string') continue
    let value: unknown
    try {
      value = JSON.parse(message.content)
    } catch {
      continue
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const data = value as Record<string, unknown>
    if (data.purpose === 'json-contract-correction' && typeof data.diagnostics === 'string')
      matches.push({
        purpose: data.purpose,
        diagnostics: data.diagnostics,
        schemaExample: data.schemaExample,
      })
  }
  expect(matches).toHaveLength(1)
  const result = matches[0]
  if (!result) throw Error('实际纠正请求未包含user诊断和结构示例')
  expect(
    messages
      .filter((message) => message.role === 'system')
      .some(
        (message) =>
          typeof message.content === 'string' && message.content.includes(result.diagnostics),
      ),
  ).toBe(false)
  return result
}
const normalComplete: KnowledgeModelPort['complete'] = async (input) => {
  input.onCompletionMetadata?.({
    finishReason: 'stop',
    usage: { inputTokens: 50, outputTokens: 30 },
  })
  const prompt = input.messages[0]!.content
  if (prompt === IMAGE_UNDERSTANDING_PROMPT)
    return JSON.stringify({
      facts: [
        {
          text: '仅支持M1型号，厚度2mm',
          kind: 'visible',
          conditions: ['仅支持M1型号'],
          sequence: null,
        },
      ],
      unknowns: [],
    })
  if (prompt === PRODUCT_CHECK_PROMPT || prompt === PRODUCT_GLOBAL_CHECK_PROMPT)
    return '{"passed":true,"issues":[],"revisitSourceIds":[]}'
  const payload = JSON.parse(String(input.messages[1]!.content)) as {
    inputFacts: ProductInputFact[]
  }
  return JSON.stringify(fusion(payload.inputFacts))
}
function setup(
  complete: KnowledgeModelPort['complete'] = normalComplete,
  image: boolean | Buffer = true,
  coverageGraph: boolean | 'scoped' = false,
) {
  const directory = createKnowledgeTestDirectory('product-learning-')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'w' })
  cleanup.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '测试门卡' })
  const binding = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 's',
    productId: 'p',
    title: '测试门卡',
  })
  const staticSource = repo.saveSource({
    storeId: 's',
    bindingId: binding.id,
    kind: 'platform',
    label: '平台静态资料',
    text: JSON.stringify({
      title: '测试门卡',
      description: '仅支持M1型号',
      attributes: [],
      skus: [],
    }),
  })
  const asset = repo.addAsset(
    Buffer.isBuffer(image) ? image : readFileSync('tests/fixtures/knowledge-ingestion/image.png'),
    {
      name: 'image.png',
      mimeType: 'image/png',
    },
  )
  const imageSource = image
    ? repo.saveSource({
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
    : undefined
  const model = {
    complete: vi.fn(complete),
    identity: () => 'local-model',
    modelMode: () => 'local' as const,
    receptionBusy: () => false,
    // 既有夹具明确测试单图能力；批量图片能力与实际提交另有专项用例。
    vision: () => ({ supported: true, reason: '', maxImages: 1 }),
  }
  const learner = createKnowledgeProductLearning({
    repository: repo,
    model,
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web' }),
    // 既有104个引用/历史恢复用例明确保留旧冻结wire；新图协议专项才使用生产新默认。
    fusionWireVersion:
      coverageGraph === 'scoped'
        ? PRODUCT_FUSION_SCOPED_WIRE_VERSION
        : coverageGraph
          ? PRODUCT_FUSION_COVERAGE_WIRE_VERSION
          : PRODUCT_FUSION_LITERAL_GROUPS_VERSION,
  })
  cleanup.push(() => learner.dispose())
  return { directory, repo, learner, binding, staticSource, imageSource, asset, model }
}
// Native workers and SQLite can finish between virtual timer ticks. Wait for their
// durable checkpoint without advancing the retry clock.
async function waitForCheckpoint(ready: () => boolean) {
  const { setTimeout: yieldToWorker } = await import('node:timers/promises')
  for (let attempt = 0; attempt < 500; attempt++) {
    if (ready()) return
    await yieldToWorker(10)
  }
  throw new Error('重试用例未到达预期任务检查点')
}
async function settled(f: ReturnType<typeof setup>, jobId: string) {
  return waitForKnowledgeJob((jobId) => f.repo.getJob(jobId), jobId, {
    attempts: 500,
    intervalMs: 10,
  })
}
function revise(f: ReturnType<typeof setup>, source: KnowledgeSource, text: string) {
  return f.repo.saveSource({
    id: source.id,
    expectedRevision: source.revision,
    storeId: source.storeId,
    bindingId: source.bindingId,
    kind: source.kind,
    label: source.label,
    text,
    assetIds: source.assetIds,
    locator: source.locator,
  })
}
/** 仅历史received/旧分批夹具冻结v8长ID协议；新任务与新wire专项始终保持当前默认协议。 */
function legacyV8FixtureEstimateId(f: ReturnType<typeof setup>, estimateId: string) {
  const plan = JSON.parse(f.repo.getMetadata(`product-learning-estimate:${estimateId}`)!) as Record<
    string,
    unknown
  >
  plan.learningProtocolVersion = 'product-learning-v8-configured-window-output-budget'
  delete plan.fusionWireVersion
  const legacyId = productKnowledgeHash({ plan, force: false })
  f.repo.setMetadata(`product-learning-estimate:${legacyId}`, JSON.stringify(plan))
  return legacyId
}
function pipelineFor(f: ReturnType<typeof setup>) {
  const pipeline = createKnowledgeSourcePipeline({
    repository: f.repo,
    model: f.model,
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web' }),
    chooseFiles: async () => [],
    chats: () => [],
  })
  cleanup.push(() => pipeline.dispose())
  return pipeline
}
it('估算不调用模型，标准学习为图像+一次融合+一次校验，重复输入复用且从不自动发布', async () => {
  const f = setup()
  const estimate = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(f.model.complete).not.toHaveBeenCalled()
  expect(estimate.expectedCalls).toBe(3)
  const { jobId } = await f.learner.start('s', f.binding.id, estimate.estimateId)
  const job = await settled(f, jobId)
  expect(job.error).toContain('待审核草稿')
  expect(job.status).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(3)
  for (const [input] of f.model.complete.mock.calls)
    expect(input).toMatchObject({ timeoutMs: 0, purpose: 'learning' })
  expect(job.checkpoint.usage).toEqual({
    inputTokens: 150,
    outputTokens: 90,
    actualCalls: 3,
    unknownCalls: 0,
  })
  const view = f.repo.productPacks.read(f.binding.id)
  expect(view.published).toBeNull()
  expect(view.draft?.validation).toMatchObject({ status: 'passed', independentChecks: 1 })
  const next = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'standard' })
  expect(next).toMatchObject({ cachedResult: true, expectedCalls: 0, imagesReused: 1 })
  const cached = await f.learner.start('s', f.binding.id, next.estimateId)
  expect((await settled(f, cached.jobId)).status).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(3)
}, 30000)

it('同字节异来源只理解一次，SKU应用不借用其他规格', async () => {
  const f = setup()
  const sku = f.repo.bindProduct({
    canonicalId: f.binding.canonicalId,
    storeId: 's',
    productId: 'p',
    skuId: 'red',
  })
  const source = f.repo.getSource(f.staticSource.id)!
  revise(
    f,
    source,
    JSON.stringify({
      title: '测试门卡',
      attributes: [],
      skus: [{ skuId: 'red', specs: [{ name: '颜色', value: '红色' }] }],
    }),
  )
  const imageSource = f.imageSource!
  f.repo.saveSource({
    kind: 'platform',
    storeId: 's',
    bindingId: sku.id,
    label: '平台商品图片学习资料：sku:1:red',
    text: imageSource.text,
    assetIds: [f.asset.id],
  })
  const estimate = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
  })
  expect(estimate.images).toBe(1)
  const started = await f.learner.start('s', f.binding.id, estimate.estimateId)
  expect((await settled(f, started.jobId)).status).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(2)
  const inputs = f.repo.productPacks
    .read(f.binding.id)
    .draft!.content.inputs.filter((input) => input.kind === 'image')
  expect(inputs).toHaveLength(2)
  expect(inputs.map((input) => input.skuIds)).toContainEqual([])
  expect(inputs.map((input) => input.skuIds)).toContainEqual(['red'])
})

it('图像请求期间原图来源换版，不把旧响应写进新图片或正式包', async () => {
  let finish: (() => void) | undefined
  const wait = new Promise<void>((resolve) => {
    finish = resolve
  })
  const f = setup(async (input) => {
    await wait
    return normalComplete(input)
  })
  const preview = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  const started = await f.learner.start('s', f.binding.id, preview.estimateId)
  await vi.waitFor(() => expect(f.model.complete).toHaveBeenCalledTimes(1))
  const source = f.imageSource!
  revise(f, source, source.text + ' ')
  finish!()
  const job = await settled(f, started.jobId)
  expect(job.status).toBe('failed')
  expect(job.error).toContain('图片来源版本')
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  expect(
    f.repo.productPacks.imageResults.get(
      imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
    ),
  ).toBeNull()
})

it('标准校验失败仅修订一次并再次校验，仍不通过则停止', async () => {
  const f = setup(async (input) =>
    input.messages[0]!.content === PRODUCT_CHECK_PROMPT
      ? '{"passed":false,"issues":["需要核实型号"],"revisitSourceIds":[]}'
      : normalComplete(input),
  )
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const started = await f.learner.start('s', f.binding.id, preview.estimateId)
  const job = await settled(f, started.jobId)
  expect(job.status).toBe('failed')
  expect(job.error).toContain('停止自动修订')
  expect(f.model.complete).toHaveBeenCalledTimes(5)
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})

it.each([true, false])(
  '新wire SKU范围首返错误，修订恢复=%s时保留具体诊断且标准修订只计一次',
  async (corrected) => {
    type SkuWire = {
      inputIdProtocol: string
      inputFacts: ProductInputFact[]
      requiredCorrections?: string[]
      automaticRepairContext?: {
        previousCandidate: Omit<ProductKnowledgePackage, 'inputs'>
        validationDetails: ProductKnowledgeDiagnostic[]
      }
    }
    const returned: string[] = []
    let fusionCalls = 0
    let checkedCandidate: ProductKnowledgePackage | undefined
    const f = setup(async (request) => {
      request.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 50, outputTokens: 30 },
      })
      if (request.messages[0]?.content === PRODUCT_FUSION_PROMPT) {
        fusionCalls++
        const wire = JSON.parse(String(request.messages[1]!.content)) as SkuWire
        expect(wire.inputIdProtocol).toBe(PRODUCT_FUSION_WIRE_VERSION)
        const scoped = wire.inputFacts.find((fact) => fact.skuIds.includes('sku-only'))!
        expect(scoped).toBeDefined()
        expect(scoped.id).toMatch(/^F\d{3,}$/u)
        if (fusionCalls === 2) {
          expect(wire.requiredCorrections!.join('\n')).toContain('SKU专属输入')
          expect(wire.automaticRepairContext!.validationDetails).toContainEqual(
            expect.objectContaining({
              code: 'sku-input-broadened',
              inputFactId: scoped.id,
              inputText: scoped.text,
              inputSkuIds: ['sku-only'],
              factDetails: [expect.objectContaining({ inputFactIds: [scoped.id], skuIds: [] })],
            }),
          )
          expect(
            wire
              .automaticRepairContext!.previousCandidate.sections.flatMap(
                (section) => section.facts,
              )
              .find((fact) => fact.inputFactIds.includes(scoped.id))!.skuIds,
          ).toEqual([])
        }
        const candidate = fusion(wire.inputFacts)
        if (fusionCalls === 1 || !corrected)
          candidate.sections[0]!.facts.find((fact) =>
            fact.inputFactIds.includes(scoped.id),
          )!.skuIds = []
        const raw = JSON.stringify(candidate)
        returned.push(raw)
        return raw
      }
      expect(request.messages[0]?.content).toBe(PRODUCT_CHECK_PROMPT)
      // mock批准必须先确认范围确已恢复；连续错误不允许进入检查器，更不能fake passed。
      expect(corrected).toBe(true)
      const check = JSON.parse(String(request.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
        candidate: ProductKnowledgePackage
      }
      const scoped = check.inputFacts.find((fact) => fact.skuIds.includes('sku-only'))!
      expect(scoped.id).not.toMatch(/^F\d{3,}$/u)
      expect(
        check.candidate.sections
          .flatMap((section) => section.facts)
          .find((fact) => fact.inputFactIds.includes(scoped.id))!.skuIds,
      ).toEqual(['sku-only'])
      checkedCandidate = check.candidate
      return '{"passed":true,"issues":[],"revisitSourceIds":[]}'
    }, false)
    f.repo.bindProduct({
      canonicalId: f.binding.canonicalId,
      storeId: 's',
      productId: 'p',
      skuId: 'sku-only',
      title: '仅本规格',
    })
    revise(
      f,
      f.staticSource,
      JSON.stringify({
        title: '测试门卡',
        description: '仅支持M1型号',
        attributes: [],
        skus: [{ skuId: 'sku-only', specs: [{ name: '颜色', value: '灰色' }] }],
      }),
    )
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      unlimitedCalls: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    const done = await settled(f, started.jobId)
    expect(fusionCalls).toBe(2)
    expect(done.checkpoint.repairs).toBe(1)
    expect(done.checkpoint.totalRetries).toBe(0)
    const firstRejected = JSON.parse(
      f.repo.getMetadata(`product-learning-rejected:${started.jobId}:program:1`)!,
    ) as { response: string; metadata: { finishReason: string } }
    expect(firstRejected).toMatchObject({
      response: returned[0],
      metadata: { finishReason: 'stop' },
    })
    if (corrected) {
      expect(done.status, done.error).toBe('succeeded')
      expect(f.model.complete).toHaveBeenCalledTimes(3)
      expect(done.checkpoint).toMatchObject({ submittedCalls: 3, independentChecks: 1 })
      expect(checkedCandidate).toBeDefined()
      expect(f.repo.productPacks.read(f.binding.id).draft!.validation.status).toBe('passed')
    } else {
      expect(done).toMatchObject({
        status: 'failed',
        checkpoint: {
          stage: 'repair',
          state: 'received',
          repairs: 1,
          submittedCalls: 2,
          response: returned[1],
          responseMetadata: { finishReason: 'stop' },
        },
      })
      expect(done.error).toContain('SKU专属输入')
      expect(checkedCandidate).toBeUndefined()
      expect(f.model.complete).toHaveBeenCalledTimes(2)
      const receipt = done.checkpoint.countedRepairReceipt
      expect(receipt).toEqual(expect.any(String))
      expect(
        JSON.parse(f.repo.getMetadata(`product-learning-rejected:${started.jobId}:program:2`)!)
          .response,
      ).toBe(returned[1])
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      f.learner.resume('s', started.jobId)
      const resumed = await settled(f, started.jobId)
      expect(resumed.status).toBe('failed')
      expect(resumed.checkpoint).toMatchObject({
        state: 'received',
        repairs: 1,
        countedRepairReceipt: receipt,
        submittedCalls: 2,
        totalRetries: 0,
        response: returned[1],
      })
      expect(f.model.complete).toHaveBeenCalledTimes(2)
      expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    }
    expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
  },
)

it.each(['length', 'content_filter', 'tool_calls'] as const)(
  '即使JSON合法，供应商以 %s 结束也不缓存或发布',
  async (finishReason) => {
    const f = setup(async (input) => {
      const response = await normalComplete(input)
      input.onCompletionMetadata?.({ finishReason })
      return response
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'quick',
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    const job = await settled(f, started.jobId)
    expect(job.status).toBe('failed')
    expect(job.checkpoint.state).toBe('received')
    expect(job.error).toContain('未正常结束')
    expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  },
)

it('无本地超时的旧默认任务收到length空正文，保留received证据且不擅自重试', async () => {
  const metadata = {
    finishReason: 'length' as const,
    usage: { inputTokens: 321, outputTokens: 4096, totalTokens: 4417 },
  }
  const f = setup(async (input) => {
    expect(input).toMatchObject({ timeoutMs: 0, purpose: 'learning' })
    input.onCompletionMetadata?.(metadata)
    throw Error('ai_empty_content')
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const started = await f.learner.start('s', f.binding.id, preview.estimateId)
  const job = await settled(f, started.jobId)
  expect(job).toMatchObject({
    status: 'failed',
    checkpoint: {
      state: 'received',
      response: '',
      responseMetadata: metadata,
      submittedCalls: 1,
      usage: { inputTokens: 321, outputTokens: 4096, actualCalls: 1, unknownCalls: 0 },
      estimates: { outputTokens: 0 },
    },
  })
  expect(job.error).toContain('已收到模型响应元数据，但没有有效正文')
  expect(job.error).toContain('length')
  expect(job.error).toContain('输出 4096 token')
  expect(job.error).not.toContain('模型结果未知')
  expect(f.repo.productPacks.read(f.binding.id)).toMatchObject({ draft: null, published: null })
  expect(
    f.repo.productPacks.imageResults.get(
      imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
    ),
  ).toBeNull()
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(() => f.learner.resume('s', started.jobId)).not.toThrow())
  const resumed = await settled(f, started.jobId)
  expect(resumed).toMatchObject({
    status: 'failed',
    checkpoint: { state: 'received', responseMetadata: metadata, usage: job.checkpoint.usage },
  })
  expect(resumed.error).toContain('没有有效正文')
  expect(f.model.complete).toHaveBeenCalledTimes(1)
})

it.each(['empty', 'length', 'json', 'schema', 'http-json'] as const)(
  '明确的%s响应仅重试当前逻辑调用，保存失败原文并复用最终缓存',
  async (kind) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      let calls = 0
      const f = setup(async (input) => {
        if (++calls !== 1) return normalComplete(input)
        if (kind === 'http-json')
          throw Object.assign(Error('ai_bad_json'), { code: 'ai_bad_json', responseReceived: true })
        input.onCompletionMetadata?.({
          finishReason: kind === 'length' ? 'length' : 'stop',
          usage: { inputTokens: 7, outputTokens: kind === 'length' ? 4096 : 11 },
        })
        if (kind === 'empty') throw Error('ai_empty_content')
        if (kind === 'json') return '{"facts":'
        if (kind === 'schema') return '{"facts":"invalid"}'
        return '{"facts":[],"unknowns":[]}'
      })
      const preview = await f.learner.estimate({
        storeId: 's',
        bindingId: f.binding.id,
        mode: 'standard',
        unlimitedCalls: true,
        autoRetry: true,
      })
      const started = await f.learner.start('s', f.binding.id, preview.estimateId)
      await vi.advanceTimersByTimeAsync(0)
      await waitForCheckpoint(() => Boolean(f.repo.getJob(started.jobId)?.checkpoint.pendingRetry))
      expect(f.model.complete).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(999)
      expect(f.model.complete).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      await waitForCheckpoint(
        () => !['queued', 'running'].includes(f.repo.getJob(started.jobId)!.status),
      )
      const job = f.repo.getJob(started.jobId)!
      expect(job).toMatchObject({
        status: 'succeeded',
        progress: { total: null },
        checkpoint: { totalRetries: 1, submittedCalls: 4 },
      })
      expect(job.checkpoint.usage).toMatchObject({
        actualCalls: kind === 'http-json' ? 3 : 4,
        unknownCalls: kind === 'http-json' ? 1 : 0,
      })
      const history = job.checkpoint.retryHistory as { responseKey: string; attempt: number }[]
      expect(history).toHaveLength(1)
      expect(history[0]?.attempt).toBe(1)
      const rejected = JSON.parse(f.repo.getMetadata(history[0]!.responseKey)!) as {
        response: string
        error: string
      }
      expect(rejected.response).toBe(
        kind === 'json'
          ? '{"facts":'
          : kind === 'schema'
            ? '{"facts":"invalid"}'
            : kind === 'length'
              ? '{"facts":[],"unknowns":[]}'
              : '',
      )
      expect(rejected.error).toBeTruthy()
      const next = await f.learner.estimate({
        storeId: 's',
        bindingId: f.binding.id,
        mode: 'standard',
        unlimitedCalls: true,
        autoRetry: true,
      })
      expect(next).toMatchObject({ cachedResult: true, expectedCalls: 0 })
      await f.learner.start('s', f.binding.id, next.estimateId)
      await vi.advanceTimersByTimeAsync(0)
      expect(f.model.complete).toHaveBeenCalledTimes(4)
      f.learner.dispose()
    } finally {
      vi.useRealTimers()
    }
  },
  // 退避时钟由夹具控制，实际 SQLite 和图像预算工作线程仍需要完成。
  20_000,
)

it('融合length增加输出预算并保留完整输入，思考用量可诊断且更大输出的阶段缓存仍复用', async () => {
  vi.useFakeTimers()
  try {
    let truncated = false
    const metadata = {
      finishReason: 'length' as const,
      usage: { inputTokens: 2317, outputTokens: 4096, reasoningTokens: 4096, totalTokens: 6413 },
      response: { contentChars: 0, reasoningChars: 10000 },
    }
    const f = setup(async (input) => {
      if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT && !truncated) {
        truncated = true
        input.onCompletionMetadata?.(metadata)
        throw Error('ai_empty_content')
      }
      return normalComplete(input)
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      unlimitedCalls: true,
      autoRetry: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    const waiting = f.repo.getJob(started.jobId)!
    const history = waiting.checkpoint.retryHistory as { responseKey: string; reason: string }[]
    expect(history[0]?.reason).toContain('输出预算全部用于思考')
    expect(JSON.parse(f.repo.getMetadata(history[0]!.responseKey)!).metadata).toEqual(metadata)
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.repo.getJob(started.jobId)).toMatchObject({
      status: 'succeeded',
      checkpoint: { totalRetries: 1, independentChecks: 1 },
    })
    const fusionCalls = f.model.complete.mock.calls
      .map(([input]) => input)
      .filter((input) => input.messages[0]?.content === PRODUCT_FUSION_PROMPT)
    expect(fusionCalls.map((input) => input.maxTokens)).toEqual([4096, 8192])
    expect(fusionCalls[0]?.messages).toEqual(fusionCalls[1]?.messages)
    expect(
      f.model.complete.mock.calls.filter(
        ([input]) => input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT,
      ),
    ).toHaveLength(1)
    const content = f.repo.productPacks.read(f.binding.id).draft!.content
    expect(content.inputs.some((input) => input.text.includes('厚度2mm'))).toBe(true)
    expect(content.coverage).toHaveLength(content.inputs.length)
    const cached = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'quick',
      unlimitedCalls: true,
      autoRetry: true,
    })
    expect(cached.stages.fusion).toBe(0)
    await f.learner.start('s', f.binding.id, cached.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.model.complete).toHaveBeenCalledTimes(4)
    f.learner.dispose()
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  { window: undefined, budgets: [4096, 8192, 12288] },
  { window: 32768, budgets: [4096, 8192, 12288, 16384] },
])('持续length按$window窗口收紧，绝不原样重复或突破3次重试', async (example) => {
  vi.useFakeTimers()
  try {
    const f = setup(async (input) => {
      const outputTokens = input.maxTokens!
      input.onCompletionMetadata?.({
        finishReason: 'length',
        usage: { inputTokens: 2317, outputTokens, reasoningTokens: outputTokens },
        response: { contentChars: 0, reasoningChars: 10000 },
      })
      throw Error('ai_empty_content')
    })
    if (example.window)
      f.repo.saveSettings({
        verifiedModelWindows: [
          { modelIdentity: 'local-model', contextWindowTokens: example.window },
        ],
      })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      sourceId: f.imageSource!.id,
      imagesOnly: true,
      mode: 'quick',
      unlimitedCalls: true,
      autoRetry: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(7000)
    const job = f.repo.getJob(started.jobId)!
    expect(job).toMatchObject({
      status: 'failed',
      checkpoint: { state: 'received', totalRetries: example.budgets.length - 1 },
    })
    expect(f.model.complete.mock.calls.map(([input]) => input.maxTokens)).toEqual(example.budgets)
    expect(job.error).toContain(example.window ? '已自动重试3次' : '没有更大安全输出空间')
    expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    f.learner.dispose()
  } finally {
    vi.useRealTimers()
  }
})

it('旧length任务已用完3次自动重试，明确重新生成只升级当前融合且不重识或重置次数', async () => {
  vi.useFakeTimers()
  try {
    let truncated = false
    const metadata = {
      finishReason: 'length' as const,
      usage: { inputTokens: 2317, outputTokens: 4096, reasoningTokens: 4096 },
      response: { contentChars: 0, reasoningChars: 10000 },
    }
    const f = setup(async (input) => {
      if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT && !truncated) {
        truncated = true
        input.onCompletionMetadata?.(metadata)
        throw Error('ai_empty_content')
      }
      return normalComplete(input)
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      unlimitedCalls: true,
      autoRetry: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    const key = (f.repo.getJob(started.jobId)!.checkpoint.pendingRetry as { key: string }).key
    f.learner.pause('s', started.jobId)
    await vi.advanceTimersByTimeAsync(1000)
    const paused = f.repo.getJob(started.jobId)!
    const legacy: Record<string, unknown> = {
      ...paused.checkpoint,
      state: 'received',
      response: '',
      responseMetadata: metadata,
      retryAttempts: { [key]: 3 },
      totalRetries: 3,
    }
    delete legacy.outputTokenLimits
    delete legacy.responseOutputTokens
    delete legacy.pendingRetry
    f.repo.updateJob(started.jobId, {
      expectedRevision: paused.revision,
      status: 'failed',
      checkpoint: legacy,
      error: '旧固定4096 length，已自动重试3次',
    })
    f.learner.retryReceived('s', started.jobId)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.repo.getJob(started.jobId)).toMatchObject({
      status: 'succeeded',
      checkpoint: { totalRetries: 3, independentChecks: 1 },
    })
    const fusionCalls = f.model.complete.mock.calls
      .map(([input]) => input)
      .filter((input) => input.messages[0]?.content === PRODUCT_FUSION_PROMPT)
    expect(fusionCalls.map((input) => input.maxTokens)).toEqual([4096, 8192])
    expect(
      f.model.complete.mock.calls.filter(
        ([input]) => input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT,
      ),
    ).toHaveLength(1)
    f.learner.dispose()
  } finally {
    vi.useRealTimers()
  }
})

it('同一JSON契约仅追加一次约束纠正，1秒退避后再错即停且两份原文用量保留', async () => {
  vi.useFakeTimers()
  try {
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 7, outputTokens: 11 },
      })
      return '[]'
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      sourceId: f.imageSource!.id,
      imagesOnly: true,
      mode: 'quick',
      unlimitedCalls: true,
      autoRetry: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.model.complete).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(f.model.complete).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.model.complete).toHaveBeenCalledTimes(2)
    const job = f.repo.getJob(started.jobId)!
    expect(job).toMatchObject({
      status: 'failed',
      progress: { total: null },
      checkpoint: {
        state: 'received',
        submittedCalls: 2,
        totalRetries: 1,
        usage: { inputTokens: 14, outputTokens: 22, actualCalls: 2, unknownCalls: 0 },
      },
    })
    expect(job.error).toMatch(/(?:纠正|修复|重试).*1次|一次/u)
    const original = f.model.complete.mock.calls[0]![0].messages
    const corrected = f.model.complete.mock.calls[1]![0].messages
    expect(corrected).not.toEqual(original)
    for (const message of original) expect(corrected).toContainEqual(message)
    expect(corrected.filter((message) => message.role === 'system').length).toBeGreaterThan(
      original.filter((message) => message.role === 'system').length,
    )
    expect(JSON.stringify(corrected)).toContain('unknowns')
    expect(JSON.stringify(corrected)).toContain('inputFactIds')
    const imageExample = imageUnderstandingOutputSchema.parse(
      correctionPayload(corrected).schemaExample,
    )
    // 程序没有本次真实像素识别结果时，只示范空结构，不编造尺寸、型号或颜色。
    expect(imageExample.facts).toEqual([])
    expect(imageExample.unknowns).toEqual([])
    const corrections = Object.values(
      job.checkpoint.contractCorrections as Record<
        string,
        { feedback: string; submitted: boolean }
      >,
    )
    expect(corrections).toHaveLength(1)
    expect(corrections[0]).toMatchObject({ submitted: true })
    expect(corrections[0]!.feedback).toMatch(/object|对象/u)
    const history = job.checkpoint.retryHistory as { responseKey: string; attempt: number }[]
    expect(history.map((entry) => entry.attempt)).toEqual([1, 2])
    for (const entry of history)
      expect(JSON.parse(f.repo.getMetadata(entry.responseKey)!).response).toBe('[]')
    expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.model.complete).toHaveBeenCalledTimes(2)
    f.learner.dispose()
  } finally {
    vi.useRealTimers()
  }
})

it('契约纠正带真实字段路径和类型约束，成功后保留完整事实与正确请求缓存', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    let failed = false
    let rejectedResponse = ''
    const f = setup(async (input) => {
      if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        return '{"facts":[],"unknowns":["原图型号末位无法辨认"]}'
      }
      if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT && !failed) {
        failed = true
        input.onCompletionMetadata?.({
          finishReason: 'stop',
          usage: { inputTokens: 7, outputTokens: 11 },
        })
        const data = JSON.parse(String(input.messages[1]!.content)) as {
          inputFacts: ProductInputFact[]
        }
        rejectedResponse = invalidProductContract(data.inputFacts)
        return rejectedResponse
      }
      return normalComplete(input)
    })
    f.repo.bindProduct({
      canonicalId: f.binding.canonicalId,
      storeId: 's',
      productId: 'p',
      skuId: 'red',
    })
    revise(
      f,
      f.staticSource,
      JSON.stringify({
        title: '测试门卡',
        skus: [{ skuId: 'red', specs: [{ name: '颜色', value: '红色' }] }],
      }),
    )
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      autoRetry: true,
      unlimitedCalls: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    await waitForCheckpoint(() => Boolean(f.repo.getJob(started.jobId)?.checkpoint.pendingRetry))
    await vi.advanceTimersByTimeAsync(1000)
    await waitForCheckpoint(
      () => !['queued', 'running'].includes(f.repo.getJob(started.jobId)!.status),
    )
    const job = f.repo.getJob(started.jobId)!
    expect(job).toMatchObject({
      status: 'succeeded',
      checkpoint: { submittedCalls: 4, totalRetries: 1 },
    })
    const attempts = f.model.complete.mock.calls
      .filter(([input]) => input.messages[0]?.content === PRODUCT_FUSION_PROMPT)
      .map(([input]) => input)
    expect(attempts).toHaveLength(2)
    const correctionText = JSON.stringify(attempts[1]!.messages)
    expect(correctionText).toContain('inputFactIds')
    expect(correctionText).toContain('unknowns')
    expect(correctionText).toMatch(/array|数组/u)
    expect(correctionText).toMatch(/minimum|至少|非空|>=1/u)
    const actualCorrection = attempts[1]!.messages
      .filter((message) => message.role === 'user')
      .map((message) => JSON.parse(String(message.content)) as Record<string, unknown>)
      .find((data) => data.purpose === 'json-contract-correction')!
    expect(actualCorrection.rejectedResponse).toBe(rejectedResponse)
    const rejectedHash = createHash('sha256').update(rejectedResponse).digest('hex')
    expect(actualCorrection.rejectedResponseSha256).toBe(rejectedHash)
    expect(
      attempts[1]!.messages
        .filter((message) => message.role === 'system')
        .some((message) => String(message.content).includes(rejectedResponse)),
    ).toBe(false)
    for (const message of attempts[0]!.messages)
      expect(attempts[1]!.messages).toContainEqual(message)
    const content = f.repo.productPacks.read(f.binding.id).draft!.content
    const originalInputs = (
      JSON.parse(String(attempts[0]!.messages[1]!.content)) as { inputFacts: ProductInputFact[] }
    ).inputFacts
    const requestData = JSON.parse(String(attempts[0]!.messages[1]!.content)) as {
      productIdentity: { originalTitle: string; originalTitleInputIds: string[] }
      programRetainedUnknowns: { inputFactId: string; text: string; skuIds: string[] }[]
    }
    expect(actualCorrection.referenceConstraints).toEqual({
      allowedFactInputIds: originalInputs.map((input) => input.id),
      programRetainedConstraintIds: requestData.programRetainedUnknowns.map(
        (input) => input.inputFactId,
      ),
    })
    const example = productKnowledgePackageSchema
      .omit({ schemaVersion: true, inputs: true, coveredSkuIds: true })
      .parse(correctionPayload(attempts[1]!.messages).schemaExample)
    expect(example.title).toBe(requestData.productIdentity.originalTitle)
    const exampleFacts = example.sections.flatMap((section) => section.facts)
    expect(exampleFacts.length).toBeGreaterThan(0)
    for (const fact of exampleFacts) {
      expect(fact.inputFactIds.length).toBeGreaterThan(0)
      expect(
        fact.inputFactIds.some((id) =>
          requestData.productIdentity.originalTitleInputIds.includes(id),
        ),
      ).toBe(false)
      const input = originalInputs.find((input) => fact.inputFactIds.includes(input.id))
      expect(input).toBeDefined()
      expect(fact.text).toBe(input!.text)
      expect(fact.skuIds).toEqual(input!.skuIds)
      expect(fact.skuIds).toEqual(['red'])
    }
    expect(example.unknowns.length).toBeGreaterThan(0)
    expect(
      example.unknowns.every((text) =>
        requestData.programRetainedUnknowns.some((input) => input.text === text),
      ),
    ).toBe(true)
    expect(content.sections.flatMap((section) => section.facts).length).toBeGreaterThan(
      exampleFacts.length,
    )
    // 按完整真实输入表解码传输别名，仍逐项验证两个区的并集及真实来源，不能漏未知。
    const restoredInputs = restoreProductFusionInputReferences(
      { inputFacts: originalInputs, programRetainedUnknowns: requestData.programRetainedUnknowns },
      createProductFusionAliases(content.inputs),
    )
    const completeInputIds = [
      ...restoredInputs.inputFacts.map((input) => input.id),
      ...restoredInputs.programRetainedUnknowns.map((input) => input.inputFactId),
    ]
    expect(content.inputs).toHaveLength(completeInputIds.length)
    expect(new Set(content.inputs.map((input) => input.id))).toEqual(new Set(completeInputIds))
    expect(content.coverage).toHaveLength(content.inputs.length)
    expect(content.unknowns.join('\n')).toContain('原图型号末位无法辨认')
    expect(
      content.inputs.find((input) => input.text.includes('原图型号末位无法辨认'))?.evidence,
    ).toContainEqual(expect.objectContaining({ kind: 'image' }))
    expect(
      content.sections
        .flatMap((section) => section.facts)
        .every(
          (fact) =>
            fact.inputFactIds.length &&
            fact.inputFactIds.every((id) => content.inputs.some((source) => source.id === id)),
        ),
    ).toBe(true)
    const calls = f.model.complete.mock.calls.length
    const entries = JSON.parse(f.repo.getMetadata(`product-stage-cache:${f.binding.id}`)!) as {
      fingerprint: string
      contractFeedback?: string
      contractResponseKey?: string
      contractResponseHash?: string
    }[]
    const expectedWire = productKnowledgeHash({
      bindingId: f.binding.id,
      model: 'local-model',
      schema: 1,
      // 缓存还须绑定这批真实输入的精确别名表；相同F编号不能借用另一来源集合。
      inputAliasesFingerprint: productKnowledgeHash({
        aliasContext: createProductFusionAliases(content.inputs).fingerprint,
        literalCitationRule: PRODUCT_LITERAL_CITATION_RULE_VERSION,
      }),
      outputTokens: attempts[1]!.maxTokens,
      messages: attempts[1]!.messages,
    })
    expect(entries).toContainEqual(
      expect.objectContaining({
        fingerprint: expectedWire,
        contractFeedback: expect.stringContaining('unknowns'),
        contractResponseHash: rejectedHash,
      }),
    )
    const correctedCache = entries.find((entry) => entry.fingerprint === expectedWire)!
    expect(correctedCache.contractResponseKey).toBeTruthy()
    expect(JSON.parse(f.repo.getMetadata(correctedCache.contractResponseKey!)!).response).toBe(
      rejectedResponse,
    )
    const cached = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'quick',
      autoRetry: true,
      unlimitedCalls: true,
    })
    expect(cached.stages.fusion).toBe(0)
    await f.learner.start('s', f.binding.id, cached.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.model.complete).toHaveBeenCalledTimes(calls)
    f.learner.dispose()
  } finally {
    vi.useRealTimers()
  }
})

it('严格JSON错误纠正后换成schema错误也不重置额度或提交第三次', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    let calls = 0
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 7, outputTokens: 11 },
      })
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
      }
      return ++calls === 1 ? '{invalid' : invalidProductContract(data.inputFacts)
    }, false)
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      autoRetry: true,
      unlimitedCalls: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    await waitForCheckpoint(() => Boolean(f.repo.getJob(started.jobId)?.checkpoint.pendingRetry))
    await vi.advanceTimersByTimeAsync(1000)
    await waitForCheckpoint(
      () => !['queued', 'running'].includes(f.repo.getJob(started.jobId)!.status),
    )
    expect(f.repo.getJob(started.jobId)).toMatchObject({
      status: 'failed',
      checkpoint: { stage: 'fusion', state: 'received', submittedCalls: 2, totalRetries: 1 },
    })
    const attempts = f.repo.getJob(started.jobId)!.checkpoint.retryAttempts as Record<
      string,
      number
    >
    expect(Object.values(attempts)).toEqual([1])
    await vi.advanceTimersByTimeAsync(20000)
    expect(f.model.complete).toHaveBeenCalledTimes(2)
    expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    f.learner.dispose()
  } finally {
    vi.useRealTimers()
  }
})

it.each([false, true])(
  'checker字段纠正仅检查同一候选，手动旧任务=%s时真实不通过转集中人工而不重做融合',
  async (manual) => {
    vi.useFakeTimers()
    try {
      let checks = 0
      let originalSections: ProductKnowledgePackage['sections'] | undefined
      const f = setup(async (input) => {
        if (input.messages[0]?.content !== PRODUCT_CHECK_PROMPT) return normalComplete(input)
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        const data = JSON.parse(String(input.messages[1]!.content)) as {
          candidate: ProductKnowledgePackage
        }
        originalSections ??= structuredClone(data.candidate.sections)
        expect(data.candidate.sections).toEqual(originalSections)
        return ++checks === 1
          ? '{"passed":"yes","issues":[]}'
          : '{"passed":false,"issues":["请核实本门卡能否用于其他品牌门锁，当前资料不能支持承诺。"]}'
      }, false)
      const preview = await f.learner.estimate({
        storeId: 's',
        bindingId: f.binding.id,
        mode: 'standard',
        collectQuestions: true,
        autoRetry: true,
        unlimitedCalls: true,
      })
      const started = await f.learner.start('s', f.binding.id, preview.estimateId)
      await vi.advanceTimersByTimeAsync(0)
      if (manual) {
        const pending = f.repo.getJob(started.jobId)!
        const key = (pending.checkpoint.pendingRetry as { key: string }).key
        f.learner.pause('s', started.jobId)
        await vi.advanceTimersByTimeAsync(1000)
        const paused = f.repo.getJob(started.jobId)!
        const legacy: Record<string, unknown> = {
          ...paused.checkpoint,
          stage: 'validation',
          state: 'received',
          response: '{"passed":"yes","issues":[]}',
          responseMetadata: { finishReason: 'stop' },
          submittedCalls: 24,
          totalRetries: 3,
          manualRegenerations: 2,
          retryAttempts: { [key]: 3 },
        }
        delete legacy.contractCorrections
        delete legacy.pendingRetry
        f.repo.updateJob(started.jobId, {
          expectedRevision: paused.revision,
          status: 'failed',
          error: '模型返回JSON不符合结构契约：passed必须boolean，旧自动3次已保留',
          checkpoint: legacy,
        })
        f.learner.retryReceived('s', started.jobId)
        await vi.advanceTimersByTimeAsync(0)
      } else await vi.advanceTimersByTimeAsync(1000)
      const job = f.repo.getJob(started.jobId)!
      expect(job).toMatchObject({
        status: 'paused',
        checkpoint: {
          stage: 'human',
          repairs: 0,
          totalRetries: manual ? 3 : 1,
          manualRegenerations: manual ? 2 : 0,
          submittedCalls: manual ? 25 : 3,
        },
      })
      expect(
        f.model.complete.mock.calls.filter(
          ([input]) => input.messages[0]?.content === PRODUCT_FUSION_PROMPT,
        ),
      ).toHaveLength(1)
      const checkCalls = f.model.complete.mock.calls.filter(
        ([input]) => input.messages[0]?.content === PRODUCT_CHECK_PROMPT,
      )
      expect(checkCalls).toHaveLength(2)
      expect(JSON.stringify(checkCalls[1]![0].messages)).toContain('passed')
      expect(JSON.stringify(checkCalls[1]![0].messages)).not.toContain('不得自行生成passed')
      const checkerExample = correctionPayload(checkCalls[1]![0].messages).schemaExample
      expect(checkerExample).toMatchObject({
        passed: false,
        issues: expect.any(Array),
        revisitSourceIds: [],
        revisitRegions: [],
      })
      for (const message of checkCalls[0]![0].messages)
        expect(checkCalls[1]![0].messages).toContainEqual(message)
      expect(
        (
          job.checkpoint.batchResults as { candidate: ProductKnowledgePackage; passed: boolean }[]
        )[0],
      ).toMatchObject({ passed: false, candidate: { sections: originalSections } })
      const review = f.learner.humanReview.read('s', job.id)
      expect(review.questions).toHaveLength(1)
      expect(review.questions[0]!.details.join('\n')).toContain('请核实本门卡能否用于其他品牌门锁')
      expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
      await vi.advanceTimersByTimeAsync(10000)
      expect(f.model.complete).toHaveBeenCalledTimes(3)
      f.learner.dispose()
    } finally {
      vi.useRealTimers()
    }
  },
)

it('旧schema任务自动3次历史不洗，明确手动纠正只提交一次附约束请求且再错即停', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    let original = ''
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 7, outputTokens: 11 },
      })
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
      }
      original = invalidProductContract(data.inputFacts)
      return original
    }, false)
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      autoRetry: true,
      unlimitedCalls: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    await waitForCheckpoint(() => Boolean(f.repo.getJob(started.jobId)?.checkpoint.pendingRetry))
    const waiting = f.repo.getJob(started.jobId)!
    const baseKey = (waiting.checkpoint.pendingRetry as { key: string }).key
    f.learner.pause('s', started.jobId)
    await vi.advanceTimersByTimeAsync(1000)
    const paused = f.repo.getJob(started.jobId)!
    const legacy: Record<string, unknown> = {
      ...paused.checkpoint,
      stage: 'fusion',
      state: 'received',
      response: original,
      responseMetadata: { finishReason: 'stop', usage: { inputTokens: 7, outputTokens: 11 } },
      submittedCalls: 24,
      totalRetries: 3,
      manualRegenerations: 2,
      repairs: 1,
      retryAttempts: { [baseKey]: 3 },
    }
    delete legacy.contractCorrections
    delete legacy.pendingRetry
    f.repo.setMetadata('legacy-contract-audit', '旧三次格式请求原始审计保留')
    f.repo.updateJob(started.jobId, {
      expectedRevision: paused.revision,
      status: 'failed',
      error:
        '模型返回JSON不符合结构契约：inputFactIds 至少1项；unknowns 应为string[]；旧已自动重试3次',
      checkpoint: legacy,
    })
    f.learner.retryReceived('s', started.jobId)
    await vi.advanceTimersByTimeAsync(0)
    await waitForCheckpoint(() => f.repo.getJob(started.jobId)?.status === 'failed')
    const result = f.repo.getJob(started.jobId)!
    expect(result).toMatchObject({
      status: 'failed',
      checkpoint: {
        state: 'received',
        submittedCalls: 25,
        totalRetries: 3,
        manualRegenerations: 3,
        repairs: 1,
      },
    })
    expect((result.checkpoint.retryAttempts as Record<string, number>)[baseKey]).toBe(3)
    expect(f.repo.getMetadata('legacy-contract-audit')).toBe('旧三次格式请求原始审计保留')
    expect(f.model.complete).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(f.model.complete.mock.calls[1]![0].messages)).toContain('inputFactIds')
    expect(JSON.stringify(f.model.complete.mock.calls[1]![0].messages)).toContain('unknowns')
    await vi.advanceTimersByTimeAsync(20000)
    expect(f.model.complete).toHaveBeenCalledTimes(2)
    expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    f.learner.dispose()
  } finally {
    vi.useRealTimers()
  }
}, 30_000)

it('契约纠正暂停重开后仍只消费原一次额度，失败响应普通继续不重复提交', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
      }
      return invalidProductContract(data.inputFacts)
    }, false)
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      autoRetry: true,
      unlimitedCalls: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    await waitForCheckpoint(() => Boolean(f.repo.getJob(started.jobId)?.checkpoint.pendingRetry))
    f.learner.pause('s', started.jobId)
    await vi.advanceTimersByTimeAsync(1000)
    const paused = f.repo.getJob(started.jobId)!
    expect(paused).toMatchObject({
      status: 'paused',
      checkpoint: { submittedCalls: 1, totalRetries: 0 },
    })
    const pending = Object.values(
      paused.checkpoint.contractCorrections as Record<
        string,
        { feedback: string; submitted: boolean }
      >,
    )[0]!
    expect(pending).toMatchObject({ submitted: false })
    expect(pending.feedback).toContain('unknowns')
    f.learner.dispose()
    f.repo.dispose()
    const repo = createKnowledgeRepository({ directory: f.directory, workspaceId: 'reopened' })
    cleanup.push(() => repo.dispose())
    const learner = createKnowledgeProductLearning({
      repository: repo,
      model: f.model,
      assertActive() {},
      changed() {},
      getStore: () => ({ id: 's', platform: 'pdd-web' }),
    })
    cleanup.push(() => learner.dispose())
    learner.resume('s', started.jobId)
    await vi.advanceTimersByTimeAsync(0)
    await waitForCheckpoint(() => repo.getJob(started.jobId)?.status === 'failed')
    expect(repo.getJob(started.jobId)).toMatchObject({
      status: 'failed',
      checkpoint: { submittedCalls: 2, totalRetries: 1, state: 'received' },
    })
    expect(
      Object.values(
        repo.getJob(started.jobId)!.checkpoint.contractCorrections as Record<
          string,
          { submitted: boolean }
        >,
      ).every((record) => record.submitted),
    ).toBe(true)
    learner.resume('s', started.jobId)
    await vi.advanceTimersByTimeAsync(20000)
    expect(f.model.complete).toHaveBeenCalledTimes(2)
    expect(repo.productPacks.read(f.binding.id).draft).toBeNull()
    learner.dispose()
  } finally {
    vi.useRealTimers()
  }
}, 30_000)

it('新任务纠正原文归档变更时停止，不借旧hash提交第二次收费请求', async () => {
  const f = setup(async (input) => {
    input.onCompletionMetadata?.({
      finishReason: 'stop',
      usage: { inputTokens: 7, outputTokens: 11 },
    })
    const data = JSON.parse(String(input.messages[1]!.content)) as {
      inputFacts: ProductInputFact[]
    }
    return invalidProductContract(data.inputFacts)
  }, false)
  const setMetadata = f.repo.setMetadata.bind(f.repo)
  vi.spyOn(f.repo, 'setMetadata').mockImplementation((key, value) => {
    setMetadata(key, value)
    if (key.startsWith('product-learning-rejected:') && key.endsWith(':automatic:1')) {
      const archived = JSON.parse(value) as { response: string }
      // 模拟归档刚落盘即被另一写者修改，原received响应和预期hash保持不变。
      setMetadata(key, JSON.stringify({ ...archived, response: `${archived.response} ` }))
    }
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    autoRetry: true,
    unlimitedCalls: true,
  })
  const id = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
  const failed = await settled(f, id)
  expect(failed.status).toBe('failed')
  expect(failed.error).toContain('字段纠正原始响应与保存hash不一致')
  expect(failed.checkpoint).toMatchObject({ submittedCalls: 1, totalRetries: 0 })
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
})

it('字段纠正的追加完整消息也计入预算，超窗不提交且保留已收到原响应', async () => {
  vi.useFakeTimers()
  const rawEstimate = contextBudget.estimateContextTokens
  const correctionMessages = (messages: ModelMessages) =>
    messages.filter((message) => {
      if (message.role !== 'user' || typeof message.content !== 'string') return false
      try {
        const value: unknown = JSON.parse(message.content)
        return (
          typeof value === 'object' &&
          value !== null &&
          'purpose' in value &&
          value.purpose === 'json-contract-correction'
        )
      } catch {
        return false
      }
    })
  const budget = vi
    .spyOn(contextBudget, 'estimateContextTokens')
    // 模拟纠正诊断本身很大；按消息内容可加计量，既支持整组也支持生产逐消息缓存估算。
    .mockImplementation(
      (messages) => rawEstimate(messages) + correctionMessages(messages).length * 32768,
    )
  try {
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
      }
      return invalidProductContract(data.inputFacts)
    }, false)
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      autoRetry: true,
      unlimitedCalls: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(1000)
    const job = f.repo.getJob(started.jobId)!
    expect(job).toMatchObject({
      status: 'failed',
      checkpoint: { submittedCalls: 1, totalRetries: 0, state: 'received' },
    })
    expect(job.error).toMatch(/预算|安全窗口/u)
    expect(f.model.complete).toHaveBeenCalledTimes(1)
    expect(budget.mock.calls.some(([messages]) => correctionMessages(messages).length > 0)).toBe(
      true,
    )
    const corrections = Object.values(
      job.checkpoint.contractCorrections as Record<string, { submitted: boolean }>,
    )
    expect(corrections.every((correction) => !correction.submitted)).toBe(true)
    const history = job.checkpoint.retryHistory as { responseKey: string }[]
    expect(JSON.parse(f.repo.getMetadata(history[0]!.responseKey)!).response).toContain(
      'inputFactIds',
    )
    expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    f.learner.dispose()
  } finally {
    budget.mockRestore()
    vi.useRealTimers()
  }
})

it('退避期间暂停不算一次付费重试，恢复后继续同一逻辑调用', async () => {
  vi.useFakeTimers()
  try {
    let calls = 0
    const f = setup(async (input) => {
      if (++calls === 1) {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        return 'not json'
      }
      return normalComplete(input)
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      unlimitedCalls: true,
      autoRetry: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    await vi.advanceTimersByTimeAsync(0)
    f.learner.pause('s', started.jobId)
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.repo.getJob(started.jobId)).toMatchObject({
      status: 'paused',
      checkpoint: { submittedCalls: 1, totalRetries: 0 },
    })
    expect(f.model.complete).toHaveBeenCalledTimes(1)
    f.learner.resume('s', started.jobId)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.repo.getJob(started.jobId)).toMatchObject({
      status: 'succeeded',
      checkpoint: { totalRetries: 1, submittedCalls: 4 },
    })
    f.learner.dispose()
  } finally {
    vi.useRealTimers()
  }
}, 20_000)

it('模型耗时只累计每次complete到settle，不计退避，未知失败保存一次', async () => {
  let modelClock = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => modelClock)
  try {
    let calls = 0
    const f = setup(async (input) => {
      await Promise.resolve()
      modelClock += 100
      if (++calls === 1) {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        return 'invalid json'
      }
      return normalComplete(input)
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      sourceId: f.imageSource!.id,
      imagesOnly: true,
      mode: 'quick',
      unlimitedCalls: true,
      autoRetry: true,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    expect(await settled(f, started.jobId)).toMatchObject({
      status: 'succeeded',
      checkpoint: { modelElapsedMs: 200, submittedCalls: 2, totalRetries: 1 },
    })
    f.learner.dispose()
  } finally {
    clock.mockRestore()
  }
})

it('未知模型结果只记录一次耗时，不被普通继续重新收费', async () => {
  let modelClock = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => modelClock)
  try {
    const uncertain = setup(async () => {
      modelClock += 75
      throw Error('socket outcome unknown')
    })
    const next = await uncertain.learner.estimate({
      storeId: 's',
      bindingId: uncertain.binding.id,
      mode: 'quick',
      unlimitedCalls: true,
      autoRetry: true,
    })
    const nextJob = await uncertain.learner.start('s', uncertain.binding.id, next.estimateId)
    expect(await settled(uncertain, nextJob.jobId)).toMatchObject({
      status: 'needs-confirmation',
      checkpoint: { modelElapsedMs: 75, submittedCalls: 1 },
    })
    expect(() => uncertain.learner.resume('s', nextJob.jobId)).toThrow('模型结果未知')
    expect(uncertain.repo.getJob(nextJob.jobId)?.checkpoint.modelElapsedMs).toBe(75)

    uncertain.learner.dispose()
  } finally {
    clock.mockRestore()
  }
})

it.each(['network', 'auth'] as const)('不限任务遇到%s错误不自动重试', async (kind) => {
  const f = setup(async (input) => {
    if (kind === 'auth') {
      input.onCompletionMetadata?.({ finishReason: 'length' })
      throw Error('ai_http_401:unauthorized')
    }
    throw Error('socket disconnected without response')
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
    autoRetry: true,
  })
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job).toMatchObject({
    status: kind === 'network' ? 'needs-confirmation' : 'failed',
    checkpoint: { state: kind === 'network' ? 'submitted' : 'received', totalRetries: 0 },
  })
  expect(f.model.complete).toHaveBeenCalledTimes(1)
})

it('不限任务不以重试吞掉仓储CAS失败', async () => {
  const f = setup(normalComplete, false)
  vi.spyOn(f.repo.productPacks, 'saveDraft').mockImplementation(() => {
    throw Error('合成CAS冲突')
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
    autoRetry: true,
  })
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job).toMatchObject({ status: 'failed', checkpoint: { totalRetries: 0 } })
  expect(job.error).toContain('CAS冲突')
  expect(f.model.complete).toHaveBeenCalledTimes(2)
})

/** 合成完整缓存只用于窗口/请求协议验收，不代表这些文字真实存在于夹具像素或已通过商品语义验收。 */
function seedLargeAtomicImageBudget(f: ReturnType<typeof setup>) {
  const facts = Array.from({ length: 64 }, (_, index) => ({
    // 新别名降低协议开销，增加实际完整正文继续验证>15K，而不伪增估算或降低关键阈值。
    text: `合成资料${index}：${'安装前核对方向材料并按完整说明执行。'.repeat(8)}`,
    kind: 'visible' as const,
    conditions: [],
    sequence: null,
  }))
  f.repo.productPacks.imageResults.put({
    schemaVersion: 1,
    id: 'synthetic-large-complete-image',
    assetId: f.asset.id,
    contentHash: f.asset.sha256,
    cacheKey: imageUnderstandingCacheKey({
      contentHash: f.asset.sha256,
      modelFingerprint: 'local-model',
    }),
    promptVersion: IMAGE_UNDERSTANDING_PROMPT_VERSION,
    preprocessingVersion: IMAGE_PREPROCESSING_VERSION,
    modelFingerprint: 'local-model',
    contextFingerprint: '',
    status: 'complete',
    createdAt: 1,
    finishReason: 'stop',
    rawResponse: JSON.stringify([JSON.stringify({ facts, unknowns: [] })]),
    result: {
      facts: facts.map((fact) => ({ text: fact.text, kind: fact.kind, anchors: [] })),
      unknowns: [],
    },
  })
  return facts.map((fact) => fact.text)
}

it('已配置256K按实际输出预算发送超过15K的完整同图输入，不被旧4K输出默认无谓拆批', async () => {
  const f = setup()
  f.repo.saveSettings({
    verifiedModelWindows: [{ modelIdentity: 'local-model', contextWindowTokens: 262144 }],
  })
  const rawTexts = seedLargeAtomicImageBudget(f)
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(preview.imagesReused).toBe(1)
  expect(preview.stages.fusion).toBe(1)
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status, job.error).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(2)
  const generated = f.model.complete.mock.calls.find(
    ([input]) => input.messages[0]?.content === PRODUCT_FUSION_PROMPT,
  )![0]
  const checked = f.model.complete.mock.calls.find(
    ([input]) => input.messages[0]?.content === PRODUCT_CHECK_PROMPT,
  )![0]
  expect(generated.maxTokens).toBe(32768)
  expect(checked.maxTokens).toBe(4096)
  expect(estimateContextTokens(generated.messages)).toBeGreaterThan(15000)
  for (const input of [generated, checked])
    expect(
      estimateContextTokens(input.messages) + (input.maxTokens ?? 0) + 1024,
    ).toBeLessThanOrEqual(262144)
  const sent = JSON.parse(String(generated.messages[1]!.content)) as {
    inputFacts: ProductInputFact[]
  }
  expect(
    sent.inputFacts
      .filter((input) => input.kind === 'image')
      .map((input) => input.text)
      .sort(),
  ).toEqual([...rawTexts].sort())
  const stored = f.repo.productPacks.read(f.binding.id).draft!.content
  expect(
    stored.inputs
      .filter((input) => input.kind === 'image')
      .map((input) => input.text)
      .sort(),
  ).toEqual([...rawTexts].sort())
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
}, 30000)

it('窗口未知仍按16K拒绝相同完整同图组，估算不截断或提前调用模型', async () => {
  const f = setup()
  const rawTexts = seedLargeAtomicImageBudget(f)
  await expect(
    f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'standard' }),
  ).rejects.toThrow('同图原子资料')
  expect(f.model.complete).not.toHaveBeenCalled()
  const cached = f.repo.productPacks.imageResults.get(
    imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
  )!
  expect(cached.result.facts.map((fact) => fact.text)).toEqual(rawTexts)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
})

it('256K融合收到length后保留完整输入安全扩容到32K以上，不受旧16K输出上限压低', async () => {
  let first = true
  const f = setup(async (input) => {
    if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT && first) {
      first = false
      input.onCompletionMetadata?.({ finishReason: 'length' })
      return '{"title":"合成截断返回'
    }
    return normalComplete(input)
  })
  f.repo.saveSettings({
    verifiedModelWindows: [{ modelIdentity: 'local-model', contextWindowTokens: 262144 }],
  })
  seedLargeAtomicImageBudget(f)
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    autoRetry: true,
  })
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status, job.error).toBe('succeeded')
  const calls = f.model.complete.mock.calls
    .filter(([input]) => input.messages[0]?.content === PRODUCT_FUSION_PROMPT)
    .map(([input]) => input)
  expect(calls).toHaveLength(2)
  expect(calls[0]!.maxTokens).toBe(32768)
  expect(calls[1]!.maxTokens).toBe(36864)
  expect(calls[1]!.messages).toEqual(calls[0]!.messages)
  for (const call of calls) {
    expect(call.maxTokens).toBeLessThanOrEqual(65536)
    expect(estimateContextTokens(call.messages) + (call.maxTokens ?? 0) + 1024).toBeLessThanOrEqual(
      262144,
    )
  }
  expect(job.checkpoint.totalRetries).toBe(1)
  expect(job.checkpoint.retryHistory).toContainEqual(
    expect.objectContaining({ outputTokens: 32768 }),
  )
}, 30000)

it.each([262144, undefined])(
  '完整旧批跨批raw JSON超过16K时，窗口%s只按真实剩余容量提交且原文全保',
  async (window) => {
    const f = setup(async (input) => {
      expect(input.messages[0]?.content).toBe(PRODUCT_GLOBAL_CHECK_PROMPT)
      expect(input.maxTokens).toBe(1024)
      expect(estimateContextTokens(input.messages)).toBeGreaterThan(16384)
      expect(estimateContextTokens(input.messages) + 1024 + 1024).toBeLessThanOrEqual(262144)
      const raw = JSON.parse(String(input.messages[1]!.content)) as {
        format?: string
        facts: { text: string }[]
        unknowns: string[]
      }
      expect(raw.format).toBeUndefined()
      expect(raw.facts.length).toBe(82)
      expect(raw.facts.some((fact) => fact.text.startsWith('全局原料0：'))).toBe(true)
      expect(raw.facts.some((fact) => fact.text.startsWith('全局原料79：'))).toBe(true)
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return '{"passed":true,"issues":[],"revisitSourceIds":[],"revisitRegions":[]}'
    }, false)
    if (window)
      f.repo.saveSettings({
        verifiedModelWindows: [{ modelIdentity: 'local-model', contextWindowTokens: window }],
      })
    for (let index = 0; index < 80; index++)
      f.repo.saveSource({
        storeId: 's',
        bindingId: f.binding.id,
        kind: 'document',
        label: `全局原料${index}`,
        text: `全局原料${index}：${'完整保留这段原始说明及其适用条件。'.repeat(4)}`,
      })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
    })
    const plan = JSON.parse(
      f.repo.getMetadata(`product-learning-estimate:${preview.estimateId}`)!,
    ) as Record<string, unknown> & { inputs: ProductInputFact[]; inputFingerprint: string }
    // 合成已有逐批结果验证全局恢复入口，不声称这些人工构造批次来自真实付费语义验收。
    const batches = plan.inputs.map((input) =>
      productKnowledgePackageSchema.parse({
        ...fusion([input]),
        schemaVersion: 1,
        coveredSkuIds: input.skuIds,
        inputs: [input],
      }),
    )
    const created = f.repo.createJob({ kind: 'learn', storeId: 's', payload: { ...plan } })
    f.repo.updateJob(created.id, {
      expectedRevision: created.revision,
      status: 'paused',
      checkpoint: {
        stage: 'validation',
        state: 'ready',
        batchIndex: plan.inputs.length,
        batchInputIds: plan.inputs.map((input) => [input.id]),
        batches,
        independentChecks: batches.length,
        submittedCalls: 0,
        inputFingerprint: plan.inputFingerprint,
      },
    })
    f.learner.resume('s', created.id)
    const done = await settled(f, created.id)
    const draft = f.repo.productPacks.read(f.binding.id).draft!
    expect(draft.content.inputs).toHaveLength(82)
    if (window) {
      expect(done.status, done.error).toBe('succeeded')
      expect(f.model.complete).toHaveBeenCalledTimes(1)
      expect(draft.validation.status).toBe('passed')
    } else {
      expect(done.status).toBe('failed')
      expect(done.error).toContain('跨批')
      expect(f.model.complete).not.toHaveBeenCalled()
      expect(draft.validation.status).toBe('pending')
    }
    expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
  },
  30000,
)

it('新不限控制项接续旧预算失败，输出按4096分批且不删完整输入', async () => {
  const f = setup(async (input) => {
    expect(input.timeoutMs).toBe(0)
    const response = await normalComplete(input)
    if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT)
      expect(estimateContextTokens([{ role: 'assistant', content: response }])).toBeLessThanOrEqual(
        4096,
      )
    return response
  })
  const facts = Array.from(
    { length: 12 },
    (_, index) => `独立要点${index}：${'安装前逐项核对材料与方向。'.repeat(10)}`,
  )
  f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'document',
    label: '完整大资料',
    text: facts.join('\n'),
  })
  const oldPreview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
  })
  const oldKey = `product-learning-estimate:${oldPreview.estimateId}`
  const oldPlan = JSON.parse(f.repo.getMetadata(oldKey)!) as Record<string, unknown>
  delete oldPlan.unlimitedCalls
  delete oldPlan.autoRetry
  oldPlan.maxCalls = 0
  f.repo.setMetadata(oldKey, JSON.stringify(oldPlan))
  const old = await f.learner.start('s', f.binding.id, oldPreview.estimateId)
  expect((await settled(f, old.jobId)).status).toBe('failed')
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    unlimitedCalls: true,
    autoRetry: true,
  })
  expect(preview.stages.fusion).toBeGreaterThan(1)
  const key = `product-learning-estimate:${preview.estimateId}`
  const plan = JSON.parse(f.repo.getMetadata(key)!) as Record<string, unknown>
  plan.maxCalls = 0
  f.repo.setMetadata(key, JSON.stringify(plan))
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  const started = await f.learner.start('s', f.binding.id, preview.estimateId)
  expect(started.jobId).not.toBe(old.jobId)
  expect(f.repo.getJob(old.jobId)?.status).toBe('cancelled')
  const job = await settled(f, started.jobId)
  expect(job).toMatchObject({ status: 'succeeded', progress: { total: null } })
  expect(Number(job.checkpoint.submittedCalls)).toBeGreaterThan(0)
  const content = f.repo.productPacks.read(f.binding.id).draft!.content
  for (const fact of facts) expect(content.inputs.some((input) => input.text === fact)).toBe(true)
  expect(content.coverage).toHaveLength(content.inputs.length)
}, 30000)

it('接待繁忙时后台不提交，明确暂停不会占用付费调用', async () => {
  const f = setup()
  f.model.receptionBusy = () => true
  const preview = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  const started = await f.learner.start('s', f.binding.id, preview.estimateId)
  await new Promise<void>((resolve) => setTimeout(resolve, 25))
  f.learner.pause('s', started.jobId)
  expect(f.repo.getJob(started.jobId)?.status).toBe('paused')
  expect(f.model.complete).not.toHaveBeenCalled()
})

it('两次开始共用持久任务，普通继续不重放未知提交', async () => {
  const f = setup(async () => {
    throw Error('network outcome unknown')
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const first = await f.learner.start('s', f.binding.id, preview.estimateId)
  const second = await f.learner.start('s', f.binding.id, preview.estimateId)
  expect(second.jobId).toBe(first.jobId)
  expect((await settled(f, first.jobId)).status).toBe('needs-confirmation')
  expect(() => f.learner.resume('s', first.jobId)).toThrow('模型结果未知')
  expect(() => f.learner.retryReceived('s', first.jobId)).toThrow('仅已收到')
  expect(f.model.complete).toHaveBeenCalledTimes(1)
})

it('repair已收返回优先最新92条候选与逐项诊断，旧七条意见只作历史且不清付费修订次数', async () => {
  type ManualWire = {
    requiredCorrections: string[]
    inputFacts: ProductInputFact[]
    manualRegeneration: {
      feedback: string[]
      historicalIssues: string[]
      validationDetails: ProductKnowledgeDiagnostic[]
      previousCandidate: Omit<ProductKnowledgePackage, 'inputs'>
    }
  }
  let actualWire: ManualWire | undefined
  const f = setup(async (input) => {
    if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT) {
      actualWire = JSON.parse(String(input.messages[1]!.content)) as ManualWire
      expect(
        input.messages.some(
          (message) =>
            message.role === 'system' &&
            typeof message.content === 'string' &&
            message.content.includes('无关事实不得仅为消除报错而补入某个inputFactId'),
        ),
      ).toBe(true)
    }
    return normalComplete(input)
  }, false)
  f.repo.saveSettings({
    verifiedModelWindows: [{ modelIdentity: 'local-model', contextWindowTokens: 262144 }],
  })
  f.repo.bindProduct({
    canonicalId: f.binding.canonicalId,
    storeId: 's',
    productId: 'p',
    skuId: 'sku-specific',
    title: '测试规格',
  })
  const completeInputText = `当前输入的完整观察：${'图中背景为浅色，仍只表示这张图的可见内容。'.repeat(300)}`
  revise(
    f,
    f.staticSource,
    JSON.stringify({
      title: '测试门卡',
      description: completeInputText,
      attributes: [],
      skus: [{ skuId: 'sku-specific', specs: [{ name: '颜色', value: '灰色' }] }],
    }),
  )
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
    autoRetry: true,
  })
  const plan = JSON.parse(
    f.repo.getMetadata(`product-learning-estimate:${preview.estimateId}`)!,
  ) as Record<string, unknown> & { inputs: ProductInputFact[]; batchInputIds: string[][] }
  // 此处手工重建真实旧v8长ID响应，不能把它贴上新F别名协议冒充当前模型返回。
  plan.learningProtocolVersion = 'product-learning-v8-configured-window-output-budget'
  delete plan.fusionWireVersion
  expect(plan.batchInputIds).toHaveLength(1)
  const background = plan.inputs.find((input) => input.text === completeInputText)!
  const sku = plan.inputs.find((input) => input.skuIds.includes('sku-specific'))!
  const latest = fusion(plan.inputs)
  const ordinary = latest.sections[0]!.facts.find((fact) => fact.inputFactIds[0] !== background.id)!
  for (let index = latest.sections[0]!.facts.length; index < 92; index++)
    latest.sections[0]!.facts.push({ ...ordinary, id: `latest-${index}` })
  latest.coverage.find((row) => row.inputFactId === background.id)!.factIds = [ordinary.id]
  latest.coverage = latest.coverage.filter((row) => row.inputFactId !== sku.id)
  const raw = JSON.stringify(latest)
  const previous = productKnowledgePackageSchema.parse({
    ...latest,
    schemaVersion: 1,
    coveredSkuIds: ['sku-specific'],
    inputs: plan.inputs,
    sections: [{ ...latest.sections[0], facts: latest.sections[0]!.facts.slice(0, 53) }],
  })
  const oldIssues = Array.from({ length: 7 }, (_, index) => `旧候选历史意见${index}`)
  const latestError = `程序完整性校验失败：覆盖映射与事实依据不一致；输入未处置：${sku.id}`
  const originalHistory = [{ at: 123, stage: 'repair', attempt: 2, reason: '旧格式错误' }]
  const originalMetadata = {
    finishReason: 'stop',
    usage: { inputTokens: 321, outputTokens: 123 },
  }
  const created = f.repo.createJob({ kind: 'learn', storeId: 's', payload: plan })
  const received = f.repo.updateJob(created.id, {
    expectedRevision: created.revision,
    status: 'failed',
    error: latestError,
    checkpoint: {
      stage: 'repair',
      state: 'received',
      response: raw,
      responseMetadata: originalMetadata,
      content: previous,
      issues: oldIssues,
      batchIndex: 0,
      batchInputIds: plan.batchInputIds,
      repairs: 1,
      totalRetries: 2,
      retryAttempts: { historical: 2 },
      retryHistory: originalHistory,
      submittedCalls: 9,
      manualRegenerations: 2,
      usage: { inputTokens: 1234, outputTokens: 567, actualCalls: 9, unknownCalls: 0 },
    },
  })
  const pure = productReceivedRegenerationContext(received, plan.inputs)
  expect(f.repo.getJob(received.id)).toEqual(received)
  expect(pure.feedback[0]).toBe(latestError)
  expect(pure.feedback).toContain(`输入未处置：${sku.id}`)
  expect(pure.feedback).not.toContain(oldIssues[0])
  expect(pure.historicalIssues).toEqual(oldIssues)
  expect(pure.previousCandidate!.sections.flatMap((section) => section.facts)).toHaveLength(92)
  expect(pure.validationDetails).toHaveLength(2)
  expect(pure.validationDetails).toContainEqual(
    expect.objectContaining({
      code: 'coverage-fact-mismatch',
      inputFactId: background.id,
      inputText: completeInputText,
      inputSkuIds: [],
      factIds: [ordinary.id],
      factDetails: [expect.objectContaining({ id: ordinary.id, text: ordinary.text })],
    }),
  )
  expect(pure.validationDetails).toContainEqual(
    expect.objectContaining({
      code: 'unhandled-input',
      inputFactId: sku.id,
      inputText: sku.text,
      inputSkuIds: ['sku-specific'],
    }),
  )
  expect(JSON.stringify(pure.validationDetails).length).toBeGreaterThan(5000)
  let busy = true
  f.model.receptionBusy = () => busy
  f.learner.retryReceived('s', received.id)
  await new Promise<void>((resolve) => setTimeout(resolve, 25))
  expect(f.model.complete).not.toHaveBeenCalled()
  expect(f.repo.getJob(received.id)?.checkpoint).toMatchObject({
    repairs: 1,
    totalRetries: 2,
    manualRegenerations: 2,
    submittedCalls: 9,
    manualRegeneration: {
      feedback: pure.feedback,
      validationDetails: pure.validationDetails,
      historicalIssues: oldIssues,
    },
  })
  const archived = JSON.parse(
    f.repo.getMetadata(`product-learning-rejected:${received.id}:${received.revision}`)!,
  ) as Record<string, unknown>
  expect(archived).toMatchObject({
    response: raw,
    metadata: originalMetadata,
    feedback: pure.feedback,
    validationDetails: pure.validationDetails,
    historicalIssues: oldIssues,
  })
  busy = false
  const done = await settled(f, received.id)
  expect(done.status, done.error).toBe('succeeded')
  expect(actualWire!.requiredCorrections).toEqual(pure.feedback)
  expect(actualWire!.manualRegeneration.feedback).toEqual(pure.feedback)
  expect(actualWire!.manualRegeneration.validationDetails).toEqual(pure.validationDetails)
  expect(actualWire!.manualRegeneration.historicalIssues).toEqual(oldIssues)
  expect(
    actualWire!.manualRegeneration.previousCandidate.sections.flatMap((section) => section.facts),
  ).toHaveLength(92)
  expect(done.checkpoint).toMatchObject({
    repairs: 1,
    totalRetries: 2,
    retryAttempts: { historical: 2 },
    retryHistory: originalHistory,
    submittedCalls: 11,
    manualRegenerations: 3,
    usage: { inputTokens: 1334, outputTokens: 627, actualCalls: 11, unknownCalls: 0 },
  })
  expect(f.model.complete).toHaveBeenCalledTimes(2)
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
}, 30000)

it('最新typed候选即使未知引用程序检查失败仍完整保留，不回退旧cp.content', () => {
  const inputs: ProductInputFact[] = [
    {
      id: 'current-image-unknown',
      kind: 'image',
      text: '图片待核实限制：型号末位无法确认，不可据此补全。',
      skuIds: ['sku-only'],
      anchors: [],
      protected: false,
      evidence: [
        {
          kind: 'image',
          sourceId: 'fixture-source',
          revision: 1,
          resultId: 'fixture-result',
          imageSha256: 'fixture-sha',
          bindingId: 'fixture-binding',
        },
      ],
    },
  ]
  const latest = fusion(inputs)
  latest.sections[0]!.facts.push({
    id: 'received-fact',
    text: '该内容不能仅由未知输入证明。',
    skuIds: ['sku-only'],
    inputFactIds: [inputs[0]!.id],
    conditions: [],
    exceptions: [],
    steps: [],
    protected: false,
    risk: 'normal',
  })
  const job = {
    error: '程序完整性校验失败：未知输入被当作事实依据',
    checkpoint: {
      stage: 'repair',
      state: 'received',
      response: JSON.stringify(latest),
      content: { title: '旧候选不得借用' },
      issues: ['旧候选意见'],
    },
  }
  const before = JSON.stringify({ job, inputs })
  const result = productReceivedRegenerationContext(job, inputs)
  expect(result.previousCandidate!.sections[0]!.facts).toEqual(latest.sections[0]!.facts)
  expect(result.validationDetails).toContainEqual(
    expect.objectContaining({
      code: 'unknown-used-as-proof',
      inputFactId: inputs[0]!.id,
      inputText: inputs[0]!.text,
      inputSkuIds: ['sku-only'],
      factIds: ['received-fact'],
    }),
  )
  expect(result.feedback[0]).toBe(job.error)
  expect(result.feedback).toContain('图片待核实限制被用作事实依据或限制原文被改写：received-fact')
  expect(JSON.stringify({ job, inputs })).toBe(before)
})

it('当前返回结构错误时诊断保留null，不以旧cp.content冒充本次候选', () => {
  const result = productReceivedRegenerationContext(
    {
      error: '模型未返回完整严格JSON，响应已保留，未发布知识',
      checkpoint: {
        stage: 'repair',
        state: 'received',
        response: '{invalid',
        content: { title: '旧候选不得借用' },
        issues: ['此前候选的旧意见'],
      },
    },
    [],
  )
  expect(result.previousCandidate).toBeNull()
  expect(result.validationDetails).toEqual([])
  expect(result.feedback).toEqual(['模型未返回完整严格JSON，响应已保留，未发布知识'])
  expect(result.historicalIssues).toEqual(['此前候选的旧意见'])
})

it('校验拒绝后手动修正必须生成新候选再校验，保留前三批及图片并移除失败阶段缓存', async () => {
  type BatchBody = {
    inputFacts: ProductInputFact[]
    candidate?: ProductKnowledgePackage
    requiredCorrections?: string[]
    manualRegeneration?: {
      requestId: string
      feedback: string[]
      previousCandidate: ProductKnowledgePackage | null
    }
    generationContext?: { manualRequestId: string }
    batchSkuScope: { batchSkuIds: string[]; commonInputFactIds: string[] }
  }
  const batches: string[] = []
  let jobId = ''
  const f = setup(async (input) => {
    if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) return normalComplete(input)
    const data = JSON.parse(String(input.messages[1]!.content)) as BatchBody
    input.onCompletionMetadata?.({ finishReason: 'stop' })
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
      const rejected = data.candidate!.sections.some((section) =>
        section.facts.some((fact) => fact.text.startsWith('旧候选：')),
      )
      if (data.generationContext?.manualRequestId && !rejected) f.learner.pause('s', jobId)
      return JSON.stringify({
        passed: !rejected,
        issues: rejected ? ['第4批候选的范围表达不正确，必须重新生成正文'] : [],
        revisitSourceIds: [],
      })
    }
    // F短编号只在各批内唯一；mock跨批定位用完整真实正文/范围，不能把每批F001误当同一输入。
    const batchKey = data.inputFacts
      .map((fact) => JSON.stringify([fact.text, fact.skuIds]))
      .sort()
      .join(',')
    if (!batches.includes(batchKey)) batches.push(batchKey)
    const candidate = fusion(data.inputFacts)
    if (batches.indexOf(batchKey) === 3) {
      if (data.manualRegeneration) {
        expect(data.manualRegeneration.feedback).toContain(
          '第4批候选的范围表达不正确，必须重新生成正文',
        )
        expect(data.requiredCorrections).toEqual(data.manualRegeneration.feedback)
        expect(data.manualRegeneration.previousCandidate!.sections[0]!.facts[0]!.text).toContain(
          '旧候选：',
        )
        expect(data.batchSkuScope.batchSkuIds).toEqual([])
        expect(data.batchSkuScope.commonInputFactIds).toHaveLength(data.inputFacts.length)
      }
      candidate.sections[0]!.facts[0]!.text = `${data.manualRegeneration ? '修正候选' : '旧候选'}：${candidate.sections[0]!.facts[0]!.text}`
    }
    return JSON.stringify(candidate)
  })
  f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'document',
    label: '多批完整资料',
    text: Array.from(
      { length: 25 },
      (_, index) => `完整要点${index}：${'安装前应按完整说明逐项核对材料与操作方向。'.repeat(12)}`,
    ).join('\n'),
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
    autoRetry: true,
  })
  jobId = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
  const failed = await settled(f, jobId)
  expect(failed).toMatchObject({
    status: 'failed',
    checkpoint: { stage: 'validation', state: 'received', batchIndex: 3, repairs: 1 },
  })
  const retainedBatches = structuredClone(failed.checkpoint.batches)
  expect(retainedBatches).toHaveLength(3)
  const imageResultIds = structuredClone(failed.checkpoint.imageResultIds)
  const oldCalls = f.model.complete.mock.calls.length
  const entries = JSON.parse(f.repo.getMetadata(`product-stage-cache:${f.binding.id}`)!) as {
    response: string
  }[]
  expect(entries.some((entry) => entry.response.includes('旧候选：'))).toBe(false)
  expect(entries.some((entry) => entry.response.includes('"passed":false'))).toBe(false)
  expect(
    f.repo.getMetadata(
      `product-learning-rejected:${jobId}:semantic:${failed.checkpoint.submittedCalls}`,
    ),
  ).toContain('旧候选：')
  // 模拟升级前checkpoint缺新字段且仍残留已通过结构、但被checker拒绝的融合缓存。
  const previous = failed.checkpoint.content as ProductKnowledgePackage
  f.repo.setMetadata(
    `product-stage-cache:${f.binding.id}`,
    JSON.stringify([
      ...entries,
      {
        fingerprint: failed.checkpoint.contentRequestFingerprint,
        response: JSON.stringify({
          title: previous.title,
          sections: previous.sections,
          conflicts: previous.conflicts,
          unknowns: previous.unknowns,
          coverage: previous.coverage,
        }),
        metadata: { finishReason: 'stop' },
        at: Date.now(),
      },
    ]),
  )
  const legacy: Record<string, unknown> = {
    ...failed.checkpoint,
    inputFingerprint: 'legacy-v2-input',
  }
  delete legacy.manualRegenerations
  delete legacy.manualRegeneration
  delete legacy.contentRequestFingerprint
  f.repo.updateJob(jobId, { expectedRevision: failed.revision, checkpoint: legacy })
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  let receptionBusy = true
  f.model.receptionBusy = () => receptionBusy
  f.learner.retryReceived('s', jobId)
  await new Promise<void>((resolve) => setTimeout(resolve, 25))
  expect(f.model.complete).toHaveBeenCalledTimes(oldCalls)
  expect(f.repo.getJob(jobId)?.checkpoint.manualRegenerations).toBe(0)
  receptionBusy = false
  const paused = await settled(f, jobId)
  expect(paused).toMatchObject({
    status: 'paused',
    checkpoint: { batchIndex: 4, repairs: 1, manualRegenerations: 1 },
  })
  expect((paused.checkpoint.batches as unknown[]).slice(0, 3)).toEqual(retainedBatches)
  expect(paused.checkpoint.imageResultIds).toEqual(imageResultIds)
  expect(paused.checkpoint.totalRetries).toBe(failed.checkpoint.totalRetries)
  expect(f.model.complete).toHaveBeenCalledTimes(oldCalls + 2)
  expect(
    f.model.complete.mock.calls.filter(
      ([input]) => input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT,
    ),
  ).toHaveLength(1)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
}, 60_000)

it.each([false, true])(
  '手动重生成通过=%s，旧指纹仅在最终通过刷新，不额外启动语义修订',
  async (passed) => {
    let first = true
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      if (first) {
        first = false
        return '{invalid'
      }
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
        manualRegeneration?: { feedback: string[]; previousCandidate: null }
      }
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT)
        return JSON.stringify({
          passed,
          issues: passed ? [] : ['手动候选仍含无据承诺'],
          revisitSourceIds: [],
        })
      expect(data.manualRegeneration?.previousCandidate).toBeNull()
      expect(data.manualRegeneration?.feedback.join('')).toContain('严格JSON')
      return JSON.stringify(fusion(data.inputFacts))
    }, false)
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      unlimitedCalls: true,
      autoRetry: false,
    })
    const started = await f.learner.start('s', f.binding.id, preview.estimateId)
    const old = await settled(f, started.jobId)
    expect(old).toMatchObject({
      status: 'failed',
      checkpoint: { stage: 'fusion', state: 'received', repairs: 0 },
    })
    const legacy: Record<string, unknown> = {
      ...old.checkpoint,
      inputFingerprint: 'legacy-v2-input',
    }
    delete legacy.manualRegenerations
    delete legacy.manualRegeneration
    f.repo.updateJob(old.id, { expectedRevision: old.revision, checkpoint: legacy })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    f.learner.retryReceived('s', started.jobId)
    const result = await settled(f, started.jobId)
    expect(result).toMatchObject({
      status: passed ? 'succeeded' : 'failed',
      checkpoint: { repairs: 0, manualRegenerations: 1 },
    })
    if (!passed) {
      expect(result.error).toContain('未自动追加语义修订')
      expect(result.checkpoint).toMatchObject({
        stage: 'validation',
        state: 'received',
        inputFingerprint: 'legacy-v2-input',
      })
      expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    } else {
      const next = await f.learner.estimate({
        storeId: 's',
        bindingId: f.binding.id,
        mode: 'standard',
        unlimitedCalls: true,
      })
      expect(next.cachedResult).toBe(true)
      expect(f.repo.productPacks.read(f.binding.id).draft!.inputFingerprint).toBe(
        next.inputFingerprint,
      )
      expect(result.checkpoint.inputFingerprint).not.toBe('legacy-v2-input')
    }
    expect(f.model.complete).toHaveBeenCalledTimes(3)
  },
)

it('统一单图任务只保存图片理解，重复单图复用不重复扣费', async () => {
  const f = setup()
  await expect(
    f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      sourceId: f.imageSource!.id,
      mode: 'standard',
      imagesOnly: false,
    }),
  ).rejects.toThrow('全部有效图片')
  const result = await f.learner.trainSingle(f.binding.id, f.imageSource!.id)
  expect(result.description).toContain('2mm')
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  await f.learner.trainSingle(f.binding.id, f.imageSource!.id)
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  expect(f.repo.rows('entries')).toHaveLength(0)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  expect(
    f.repo.listJobs({ storeId: 's' }).items.every((job) => job.payload.productLearning === true),
  ).toBe(true)
})

it('本机纯文本资料使用融合+校验两次，动态价格库存不进学习投影', async () => {
  const f = setup(normalComplete, false)
  const dynamicSource = f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'platform',
    label: '平台动态快照',
    text: JSON.stringify({ price: '123.45', stock: 999, capturedAt: Date.now() }),
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const started = await f.learner.start('s', f.binding.id, preview.estimateId)
  expect((await settled(f, started.jobId)).status).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(2)
  // 按实际user数据字段和独立值核对；随机哈希恰含999不代表库存泄漏。
  const assertStaticOnly = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(assertStaticOnly)
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        expect(['price', 'stock', 'capturedAt']).not.toContain(key)
        assertStaticOnly(child)
      }
    } else {
      expect(value).not.toBe(999)
      if (typeof value === 'string') {
        expect(value).not.toContain('123.45')
        expect(value).not.toMatch(/(?<![\p{L}\p{N}])999(?![\p{L}\p{N}])/u)
      }
    }
  }
  for (const [input] of f.model.complete.mock.calls)
    for (const message of input.messages)
      if (message.role === 'user') assertStaticOnly(JSON.parse(String(message.content)))
  const content = f.repo.productPacks.read(f.binding.id).draft!.content
  expect(
    content.inputs.some((fact) =>
      fact.evidence.some(
        (evidence) => evidence.kind === 'source' && evidence.sourceId === dynamicSource.id,
      ),
    ),
  ).toBe(false)
  expect(f.model.complete.mock.calls[0]?.[0].messages[0]?.content).toBe(PRODUCT_FUSION_PROMPT)
})

it('快速升级标准只补独立校验，融合和视觉分别命中持久缓存', async () => {
  const f = setup()
  const quick = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, quick.estimateId)).jobId)).status,
  ).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(2)
  const standard = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(standard).toMatchObject({
    expectedCalls: 1,
    stages: { image: 0, fusion: 0, validation: 1 },
  })
  const job = await settled(
    f,
    (await f.learner.start('s', f.binding.id, standard.estimateId)).jobId,
  )
  expect(job.status).toBe('succeeded')
  expect(job.checkpoint.stageCacheHits).toBe(1)
  expect(f.model.complete).toHaveBeenCalledTimes(3)
})

it('融合后校验结果未知，明确跳过再重估复用融合，不重复请求已成功阶段', async () => {
  let failed = false
  const f = setup(async (input) => {
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT && !failed) {
      failed = true
      throw Error('unknown network result')
    }
    return normalComplete(input)
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const first = await f.learner.start('s', f.binding.id, preview.estimateId)
  expect((await settled(f, first.jobId)).status).toBe('needs-confirmation')
  f.learner.resolveUncertain('s', first.jobId, 'skip')
  const next = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'standard' })
  expect(next.stages).toMatchObject({ image: 0, fusion: 0, validation: 1 })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, next.estimateId)).jobId)).status,
  ).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(4)
  expect(
    f.model.complete.mock.calls.filter(
      ([input]) => input.messages[0]?.content === PRODUCT_FUSION_PROMPT,
    ),
  ).toHaveLength(1)
})

// 三个学习任务共用真实 SQLite 与图像工作线程，宿主 Windows 的耗时可超过 30 秒。
it('图片仅URL或位置变更不再视觉或融合，强制单图更新保留旧结果版本', async () => {
  const f = setup()
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)).status,
  ).toBe('succeeded')
  const originalResult = f.repo.productPacks.imageResults.get(
    imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
  )!
  const original = f.repo.getSource(f.imageSource!.id)!
  const raw = JSON.parse(original.text) as { image: { position: number; url?: string } }
  raw.image.position = 9
  raw.image.url = 'https://example.invalid/another-url.png'
  revise(f, original, JSON.stringify(raw))
  const next = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'standard' })
  expect(next).toMatchObject({ cachedResult: true, expectedCalls: 0, imagesReused: 1 })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, next.estimateId)).jobId)).status,
  ).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(3)
  const forced = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    sourceId: original.id,
    imagesOnly: true,
    force: true,
  })
  expect(forced.expectedCalls).toBe(1)
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, forced.estimateId)).jobId)).status,
  ).toBe('succeeded')
  const updated = f.repo.productPacks.imageResults.get(originalResult.cacheKey)!
  expect(updated.id).not.toBe(originalResult.id)
  const oldInput = f.repo.productPacks
    .read(f.binding.id)
    .draft!.content.inputs.find((input) =>
      input.evidence.some(
        (evidence) => evidence.kind === 'image' && evidence.resultId === originalResult.id,
      ),
    )!
  expect(f.repo.productPacks.inputCurrent(oldInput, f.binding.id)).toBe(true)
}, 60_000)

it('未知结束原因保存partial供核对，不把缺少完整性证据的结果当可复用', async () => {
  const f = setup(async (input) => {
    const response = await normalComplete(input)
    input.onCompletionMetadata?.({ finishReason: 'unknown' })
    return response
  })
  const preview = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)).status,
  ).toBe('failed')
  const learned = f.repo.productPacks.imageResults.get(
    imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
  )!
  expect(learned.status).toBe('partial')
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  expect(
    (await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' }))
      .imagesReused,
  ).toBe(0)
})

it('imagesOnly及旧单图包装都不能把partial结果标记成功', async () => {
  const f = setup(async (input) => {
    const response = await normalComplete(input)
    input.onCompletionMetadata?.({ finishReason: 'unknown' })
    return response
  })
  await expect(f.learner.trainSingle(f.binding.id, f.imageSource!.id)).rejects.toThrow('partial')
  expect(f.repo.listJobs({ storeId: 's' }).items[0]?.status).toBe('failed')
  expect(f.model.complete).toHaveBeenCalledTimes(1)
})

it('图片歧义作为可追溯限制保留到最终包和校验，而非藏在图片缓存', async () => {
  const f = setup(async (input) => {
    if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return '{"facts":[],"unknowns":["适配型号末位无法辨认"]}'
    }
    if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const data = JSON.parse(String(input.messages[1]?.content)) as {
        inputFacts: ProductInputFact[]
      }
      const candidate = fusion(data.inputFacts)
      return JSON.stringify({
        ...candidate,
        unknowns: data.inputFacts
          .filter((fact) => fact.text.startsWith('图片待核实限制：'))
          .map((fact) => fact.text),
      })
    }
    expect(JSON.stringify(input.messages)).toContain('适配型号末位无法辨认')
    return normalComplete(input)
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status).toBe('succeeded')
  expect(f.repo.productPacks.read(f.binding.id).draft?.content.unknowns).toContain(
    '图片待核实限制：适配型号末位无法辨认（适用：商品通用）',
  )
})

it.each([false, true])(
  'v11原约束与新图=%s实际wire保留完整未知，独立CHECK及最终JSON拥有全部原ID、来源和SKU',
  async (coverageGraph) => {
    type Wire = {
      inputFacts: (ProductInputFact & {
        originalScopes?: { skuIds: string[]; occurrences: number }[]
        scopePartitionId?: string
      })[]
      programRetainedUnknowns: { inputFactId: string; text: string; skuIds: string[] }[]
      candidate?: ProductKnowledgePackage
      inputIdProtocol?: string
    }
    const restriction = '原图第2/2区域：型号末位与步骤文字无法辨认，不可由常识补全。'
    let fusionWire: Wire | undefined
    let checkedWire: Wire | undefined
    const f = setup(
      async (input) => {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT)
          return JSON.stringify({
            facts: [{ text: '图中可见黑色外观。', kind: 'visible' }],
            unknowns: [restriction],
          })
        const wire = JSON.parse(String(input.messages[1]!.content)) as Wire
        if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
          checkedWire = wire
          return '{"passed":true,"issues":[]}'
        }
        fusionWire = wire
        expect(wire.inputFacts.every((fact) => !retainedUnknown(fact.text))).toBe(true)
        expect(wire.programRetainedUnknowns.map((fact) => fact.text)).toEqual([
          `图片待核实限制：${restriction}`,
          `图片待核实限制：${restriction}`,
        ])
        expect(new Set(wire.programRetainedUnknowns.map((fact) => fact.inputFactId)).size).toBe(2)
        expect(wire.programRetainedUnknowns.map((fact) => fact.skuIds)).toContainEqual([])
        expect(wire.programRetainedUnknowns.map((fact) => fact.skuIds)).toContainEqual(['sku-one'])
        expect(
          wire.inputFacts.some((fact) =>
            wire.programRetainedUnknowns.some((unknown) => unknown.inputFactId === fact.id),
          ),
        ).toBe(false)
        if (coverageGraph) {
          const partitions = (
            wire as Wire & {
              referenceConstraints: {
                scopePartitions: {
                  id: string
                  canonicalSkuIds: string[]
                  originalScopes: string[][]
                  inputIds: string[]
                }[]
              }
            }
          ).referenceConstraints.scopePartitions
          expect(partitions.flatMap((partition) => partition.inputIds).sort()).toEqual(
            wire.inputFacts.map((input) => input.id).sort(),
          )
          for (const input of wire.inputFacts) {
            const partition = partitions.find((item) => item.inputIds.includes(input.id))!
            expect(input.scopePartitionId).toBe(partition.id)
            expect(partition.canonicalSkuIds).toEqual(input.skuIds)
            expect(new Set(partition.originalScopes.map((scope) => JSON.stringify(scope)))).toEqual(
              new Set(
                (input.originalScopes?.map((scope) => scope.skuIds) ?? [input.skuIds]).map(
                  (scope) => JSON.stringify(scope),
                ),
              ),
            )
          }
        }
        return JSON.stringify(
          coverageGraph ? coverageFusion(wire.inputFacts) : fusion(wire.inputFacts),
        )
      },
      true,
      coverageGraph,
    )
    const sku = f.repo.bindProduct({
      canonicalId: f.binding.canonicalId,
      storeId: 's',
      productId: 'p',
      skuId: 'sku-one',
      title: '单规格',
    })
    // 真实静态SKU名单决定当前适用绑定，不能仅造一个保留绑定就要求模型看到该规格。
    revise(
      f,
      f.staticSource,
      JSON.stringify({
        ...JSON.parse(f.staticSource.text),
        skus: [{ skuId: 'sku-one', specs: [] }],
      }),
    )
    const skuSource = f.repo.saveSource({
      storeId: 's',
      bindingId: sku.id,
      kind: 'platform',
      label: '平台商品图片学习资料：sku:1:',
      assetIds: [f.asset.id],
      locator: { imageAssetId: f.asset.id, image: 1 },
      text: JSON.stringify({
        productId: 'p',
        image: {
          group: 'sku',
          position: 1,
          image_path: 'images/sku-one.png',
          download_status: 'saved',
          assetId: f.asset.id,
          sha256: f.asset.sha256,
        },
      }),
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
    })
    const job = await settled(
      f,
      (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
    )
    expect(job.status, job.error).toBe('succeeded')
    expect(job.payload.learningProtocolVersion).toBe(
      coverageGraph
        ? 'product-learning-v13-single-coverage-graph'
        : 'product-learning-v12-complete-contract-feedback',
    )
    expect(f.model.complete).toHaveBeenCalledTimes(3)
    const content = f.repo.productPacks.read(f.binding.id).draft!.content
    // 同像素跨范围只合并传输载体；正式JSON及独立检查仍必须逐个保留真实输入与原适用范围。
    expect(fusionWire!.inputIdProtocol).toBe(
      coverageGraph ? PRODUCT_FUSION_COVERAGE_WIRE_VERSION : PRODUCT_FUSION_GROUPS_VERSION,
    )
    expect(fusionWire!.inputFacts.every((fact) => /^F\d{3,}$/u.test(fact.id))).toBe(true)
    const aliases = [
      ...fusionWire!.inputFacts.map((fact) => fact.id),
      ...fusionWire!.programRetainedUnknowns.map((fact) => fact.inputFactId),
    ]
    expect(new Set(aliases).size).toBe(aliases.length)
    expect(aliases.every((id) => /^F\d{3,}$/u.test(id))).toBe(true)
    const profile = (fact: ProductInputFact) => ({
      text: fact.text,
      kind: fact.kind,
      anchors: fact.anchors,
      protected: fact.protected,
      conditions: fact.conditions ?? [],
      exceptions: fact.exceptions ?? [],
      steps: fact.steps ?? [],
    })
    const supplied: string[] = []
    for (const canonical of fusionWire!.inputFacts) {
      const originalScopes = canonical.originalScopes ?? [
        { skuIds: canonical.skuIds, occurrences: 1 },
      ]
      expect(canonical.skuIds).toEqual(originalScopes[0]!.skuIds)
      for (const scope of originalScopes) {
        const matches = content.inputs.filter(
          (fact) =>
            JSON.stringify(profile(fact)) === JSON.stringify(profile(canonical)) &&
            JSON.stringify(fact.skuIds) === JSON.stringify(scope.skuIds),
        )
        expect(matches).toHaveLength(scope.occurrences)
        supplied.push(...matches.map((fact) => fact.id))
      }
    }
    const groupedImage = fusionWire!.inputFacts.filter((fact) => fact.kind === 'image')
    expect(groupedImage).toHaveLength(1)
    expect(groupedImage[0]!.originalScopes).toEqual([
      { skuIds: [], occurrences: 1 },
      { skuIds: ['sku-one'], occurrences: 1 },
    ])
    const restoredUnknowns = fusionWire!.programRetainedUnknowns.map((unknown) => {
      const matches = content.inputs.filter(
        (fact) =>
          retainedUnknown(fact.text) &&
          fact.text === unknown.text &&
          JSON.stringify(fact.skuIds) === JSON.stringify(unknown.skuIds),
      )
      expect(matches).toHaveLength(1)
      return { ...unknown, inputFactId: matches[0]!.id }
    })
    supplied.push(...restoredUnknowns.map((unknown) => unknown.inputFactId))
    expect(supplied).toHaveLength(content.inputs.length)
    expect(new Set(supplied).size).toBe(supplied.length)
    expect(new Set(supplied)).toEqual(new Set(content.inputs.map((fact) => fact.id)))
    expect(new Set(checkedWire!.inputFacts.map((fact) => fact.id))).toEqual(new Set(supplied))
    for (const checked of checkedWire!.inputFacts) {
      const actual = content.inputs.find((fact) => fact.id === checked.id)!
      expect(profile(checked)).toEqual(profile(actual))
      expect(checked.skuIds).toEqual(actual.skuIds)
    }
    expect(checkedWire!.candidate!.unknowns).toEqual(content.unknowns)
    const imageInputs = content.inputs.filter((fact) => fact.kind === 'image')
    expect(imageInputs).toHaveLength(4)
    expect(
      new Set(
        imageInputs.flatMap((fact) =>
          fact.evidence.flatMap((evidence) =>
            evidence.kind === 'image' ? [evidence.sourceId] : [],
          ),
        ),
      ),
    ).toEqual(new Set([f.imageSource!.id, skuSource.id]))
    const pixelResultIds = new Set<string>()
    for (const actual of imageInputs) {
      const expectedSource = actual.skuIds.length ? skuSource : f.imageSource!
      expect(actual.skuIds).toEqual(expectedSource.id === skuSource.id ? ['sku-one'] : [])
      expect(actual.evidence).toHaveLength(1)
      expect(actual.evidence[0]).toMatchObject({
        kind: 'image',
        sourceId: expectedSource.id,
        revision: expectedSource.revision,
        bindingId: expectedSource.bindingId,
        imageSha256: f.asset.sha256,
      })
      if (actual.evidence[0]!.kind === 'image') pixelResultIds.add(actual.evidence[0]!.resultId)
    }
    expect(pixelResultIds.size).toBe(1)
    for (const actual of imageInputs.filter((fact) => !retainedUnknown(fact.text))) {
      const rows = content.sections
        .flatMap((section) => section.facts)
        .filter((fact) => fact.inputFactIds.includes(actual.id))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        text: actual.text,
        skuIds: actual.skuIds,
        inputFactIds: [actual.id],
        conditions: actual.conditions ?? [],
        exceptions: actual.exceptions ?? [],
        steps: actual.steps ?? [],
      })
      expect(content.coverage.find((row) => row.inputFactId === actual.id)).toMatchObject({
        disposition: 'used',
        factIds: [rows[0]!.id],
      })
    }
    for (const unknown of restoredUnknowns) {
      const actual = content.inputs.find((fact) => fact.id === unknown.inputFactId)!
      expect(actual).toMatchObject({ text: unknown.text, skuIds: unknown.skuIds })
      expect(actual.evidence).toContainEqual(expect.objectContaining({ kind: 'image' }))
      expect(content.coverage.find((row) => row.inputFactId === unknown.inputFactId)).toMatchObject(
        {
          disposition: 'unclear',
          factIds: [],
        },
      )
      expect(
        content.sections
          .flatMap((section) => section.facts)
          .some((fact) => fact.inputFactIds.includes(unknown.inputFactId)),
      ).toBe(false)
      expect(content.unknowns).toContain(
        `${unknown.text}（${unknown.skuIds.length ? '适用SKU：sku-one' : '适用：商品通用'}）`,
      )
    }
  },
)

it.each(['排版', '数值', '否定'] as const)(
  '旧像素缓存锚点只trim排版空白，%s候选仍按数字和否定完整性验证',
  async (mode) => {
    const original = '长度 45mm，宽度25mm，不含挂绳。'
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const wire = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
      }
      const candidate = fusion(wire.inputFacts)
      const imageInput = wire.inputFacts.find((fact) => fact.text === original)!
      expect(imageInput.anchors).toContain('45mm')
      expect(imageInput.anchors).not.toContain(' 45mm')
      expect(imageInput.anchors).toContain('不含挂绳')
      const target = candidate.sections[0]!.facts.find((fact) =>
        fact.inputFactIds.includes(imageInput.id),
      )!
      target.text =
        mode === '排版'
          ? '长度45mm，宽度25mm，不含挂绳。'
          : mode === '数值'
            ? '长度46mm，宽度25mm，不含挂绳。'
            : '长度45mm，宽度25mm。'
      return JSON.stringify(candidate)
    })
    const cached = f.repo.productPacks.imageResults.put({
      schemaVersion: 1,
      id: 'old-cache-anchor',
      assetId: f.asset.id,
      cacheKey: imageUnderstandingCacheKey({
        contentHash: f.asset.sha256,
        modelFingerprint: 'local-model',
      }),
      contentHash: f.asset.sha256,
      promptVersion: IMAGE_UNDERSTANDING_PROMPT_VERSION,
      preprocessingVersion: IMAGE_PREPROCESSING_VERSION,
      modelFingerprint: 'local-model',
      contextFingerprint: '',
      status: 'complete',
      finishReason: 'stop',
      createdAt: 1,
      rawResponse: JSON.stringify([
        JSON.stringify({
          facts: [{ text: original, kind: 'visible', conditions: [], sequence: null }],
          unknowns: [],
        }),
      ]),
      result: {
        facts: [{ text: original, kind: 'visible', anchors: [' 45mm', '25mm', '不含挂绳'] }],
        unknowns: [],
      },
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'quick',
    })
    expect(preview.imagesReused).toBe(1)
    const job = await settled(
      f,
      (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
    )
    expect(job.status).toBe(mode === '排版' ? 'succeeded' : 'failed')
    if (mode !== '排版') expect(job.error).toContain('关键原文遗漏')
    expect(
      f.repo.productPacks.imageResults.get(cached.cacheKey)!.result.facts[0]!.anchors,
    ).toContain(' 45mm')
    expect(f.model.complete).toHaveBeenCalledTimes(1)
  },
)

it.each(['omitted', 'mixed'] as const)(
  '图片未知由程序保留，模型%s搬运记录仍保留来源范围且独立检查正文',
  async (disposition) => {
    const restriction = '手机界面示意图内的小字无法辨认'
    let checked: ProductKnowledgePackage | undefined
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT)
        return JSON.stringify({
          facts: [{ text: '步骤1配图为手机界面示意图', kind: 'visible' }],
          unknowns: [restriction],
        })
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
        candidate: ProductKnowledgePackage
        programRetainedUnknowns: { inputFactId: string; text: string; skuIds: string[] }[]
      }
      // v7融合wire角色分离，兼容mixed响应测试仍从真实程序未知区拿原ID，不伪造输入。
      const retained = data.programRetainedUnknowns[0]!
      const unknown = { id: retained.inputFactId, text: retained.text, skuIds: retained.skuIds }
      expect(data.programRetainedUnknowns).toEqual([
        { inputFactId: unknown.id, text: unknown.text, skuIds: [] },
      ])
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
        expect(data.inputFacts.find((fact) => fact.id === unknown.id)?.text).toBe(unknown.text)
        checked = data.candidate
        return '{"passed":true,"issues":[]}'
      }
      expect(data.inputFacts.some((fact) => fact.id === unknown.id)).toBe(false)
      const candidate = fusion(data.inputFacts)
      candidate.unknowns = []
      candidate.coverage = candidate.coverage.filter((row) => row.inputFactId !== unknown.id)
      if (disposition === 'mixed') {
        const observation = candidate.sections[0]!.facts.find((fact) =>
          fact.text.includes('步骤1配图'),
        )!
        observation.text += `；${restriction}。`
        observation.inputFactIds.push(unknown.id)
        candidate.coverage.push({
          inputFactId: unknown.id,
          disposition: 'used',
          factIds: [observation.id],
          reason: '',
        })
      }
      return JSON.stringify(candidate)
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
    })
    // mixed是旧v8允许的完整限定性引用兼容；omitted仍验新v9由程序独占保留未知。
    const estimateId =
      disposition === 'mixed'
        ? legacyV8FixtureEstimateId(f, preview.estimateId)
        : preview.estimateId
    const job = await settled(f, (await f.learner.start('s', f.binding.id, estimateId)).jobId)
    expect(job.status).toBe('succeeded')
    expect(f.model.complete).toHaveBeenCalledTimes(3)
    const content = f.repo.productPacks.read(f.binding.id).draft!.content
    const unknown = content.inputs.find((fact) => fact.text.startsWith('图片待核实限制：'))!
    expect(unknown.evidence).toContainEqual(expect.objectContaining({ kind: 'image' }))
    expect(content.unknowns).toContain(`${unknown.text}（适用：商品通用）`)
    expect(checked!.unknowns).toEqual(content.unknowns)
    expect(content.coverage.find((row) => row.inputFactId === unknown.id)).toMatchObject({
      disposition: 'unclear',
      factIds: [],
    })
    if (disposition === 'mixed')
      expect(
        content.sections[0]!.facts.find((fact) => fact.text.includes('步骤1配图')),
      ).toMatchObject({
        text: `步骤1配图为手机界面示意图；${restriction}。`,
        inputFactIds: expect.arrayContaining([unknown.id]),
      })
  },
)

it.each(['unknown-only', 'mixed-upgrade'] as const)(
  '图片未知被%s作为能力依据仍拒绝，不由本机补覆盖掩盖',
  async (kind) => {
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT)
        return JSON.stringify({
          facts: [{ text: '手机界面示意图', kind: 'visible' }],
          unknowns: ['手机界面示意图内的小字无法辨认'],
        })
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
        programRetainedUnknowns: { inputFactId: string; text: string; skuIds: string[] }[]
      }
      const retained = data.programRetainedUnknowns[0]!
      const unknown = { id: retained.inputFactId, text: retained.text }
      expect(data.inputFacts.some((fact) => fact.id === unknown.id)).toBe(false)
      const candidate = fusion(data.inputFacts)
      candidate.sections[0]!.facts.push({
        ...candidate.sections[0]!.facts[0]!,
        id: 'invalid-claim',
        text: kind === 'unknown-only' ? unknown.text : '手机界面全部文字可清晰识别',
        inputFactIds:
          kind === 'unknown-only'
            ? [unknown.id]
            : [data.inputFacts.find((fact) => fact.id !== unknown.id)!.id, unknown.id],
      })
      return JSON.stringify(candidate)
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
    })
    const job = await settled(
      f,
      (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
    )
    expect(job).toMatchObject({
      status: 'failed',
      checkpoint: { stage: 'fusion', state: 'received' },
    })
    expect(job.error).toContain('新融合协议事实只可引用普通原料，未知限制由程序保留：invalid-claim')
    expect(f.model.complete).toHaveBeenCalledTimes(2)
    expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  },
)

it('程序保留图片未知不能顺便补齐普通输入的遗漏覆盖', async () => {
  const f = setup(async (input) => {
    input.onCompletionMetadata?.({ finishReason: 'stop' })
    if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT)
      return JSON.stringify({ facts: [], unknowns: ['型号小字无法辨认'] })
    const data = JSON.parse(String(input.messages[1]!.content)) as {
      inputFacts: ProductInputFact[]
    }
    const candidate = fusion(data.inputFacts)
    candidate.coverage = []
    candidate.unknowns = []
    return JSON.stringify(candidate)
  })
  const preview = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status).toBe('failed')
  expect(job.error).toContain('普通输入缺少显式处置：')
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  expect(f.model.complete).toHaveBeenCalledTimes(2)
})

it('旧未知处置错误在本机使用已返回结果继续，保留四批图片修订及manual2且仅新增一次检查', async () => {
  let allInputs: ProductInputFact[] = []
  let retainedInputs: { inputFactId: string; text: string; skuIds: string[] }[] = []
  let jobId = ''
  const f = setup(async (input) => {
    input.onCompletionMetadata?.({
      finishReason: 'stop',
      usage: { inputTokens: 50, outputTokens: 30 },
    })
    if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT)
      return JSON.stringify({
        facts: [{ text: '步骤1配图为手机界面示意图', kind: 'visible' }],
        unknowns: ['手机界面示意图内的小字无法辨认'],
      })
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
      f.learner.pause('s', jobId)
      return '{"passed":true,"issues":[]}'
    }
    const wire = JSON.parse(String(input.messages[1]!.content)) as {
      inputFacts: ProductInputFact[]
      programRetainedUnknowns: typeof retainedInputs
    }
    allInputs = wire.inputFacts
    retainedInputs = wire.programRetainedUnknowns
    return '{invalid'
  })
  for (let index = 0; index < 3; index++)
    f.repo.saveSource({
      storeId: 's',
      bindingId: f.binding.id,
      kind: 'document',
      label: `保留资料${index}`,
      text: `独立观察${index}`,
    })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
  })
  // 本例随后注入旧长ID received/五批checkpoint，初始资料也必须冻结同一v8协议。
  jobId = (
    await f.learner.start('s', f.binding.id, legacyV8FixtureEstimateId(f, preview.estimateId))
  ).jobId
  const failed = await settled(f, jobId)
  const actualImage = f.repo.productPacks.imageResults.get(
    imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
  )!
  // 本用例重建旧received完整输入，不把v7 wire中的未知缺席误当历史知识丢失。
  allInputs.push(
    ...retainedInputs.map(
      (input): ProductInputFact => ({
        id: input.inputFactId,
        text: input.text,
        skuIds: input.skuIds,
        kind: 'image',
        protected: false,
        anchors: [],
        evidence: [
          {
            kind: 'image',
            sourceId: f.imageSource!.id,
            revision: f.imageSource!.revision,
            resultId: actualImage.id,
            imageSha256: f.asset.sha256,
            bindingId: f.binding.id,
          },
        ],
      }),
    ),
  )
  const ordinary = allInputs.filter((input) => input.kind !== 'image')
  const previous = ordinary.slice(0, 4).map((input) => ({
    ...fusion([input]),
    schemaVersion: 1 as const,
    coveredSkuIds: [],
    inputs: [input],
  }))
  const retainedIds = new Set(ordinary.slice(0, 4).map((input) => input.id))
  const current = allInputs.filter((input) => !retainedIds.has(input.id))
  const unknown = current.find((input) => input.text.startsWith('图片待核实限制：'))!
  const candidate = fusion(current)
  const observation = candidate.sections[0]!.facts.find((fact) => fact.text.includes('步骤1配图'))!
  observation.text += '；手机界面示意图内的小字无法辨认。'
  observation.inputFactIds.push(unknown.id)
  candidate.coverage.find((row) => row.inputFactId === unknown.id)!.disposition = 'used'
  candidate.coverage.find((row) => row.inputFactId === unknown.id)!.factIds = [observation.id]
  const raw = JSON.stringify(candidate)
  const metadata = { finishReason: 'stop', usage: { inputTokens: 4020, outputTokens: 1840 } }
  f.repo.updateJob(jobId, {
    expectedRevision: failed.revision,
    error: `图片待核实限制未按unclear保留：${unknown.id}；不能作为已证实事实或排除资料`,
    checkpoint: {
      ...failed.checkpoint,
      response: raw,
      responseMetadata: metadata,
      stage: 'fusion',
      state: 'received',
      batchIndex: 4,
      batches: previous,
      batchInputIds: [
        ...ordinary.slice(0, 4).map((input) => [input.id]),
        current.map((input) => input.id),
      ],
      repairs: 1,
      manualRegenerations: 2,
      independentChecks: 4,
      submittedCalls: 18,
    },
  })
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  const oldCalls = f.model.complete.mock.calls.length
  for (const finishReason of [undefined, 'unknown', 'length', 'content_filter', 'tool_calls']) {
    const before = f.repo.getJob(jobId)!
    f.repo.updateJob(jobId, {
      expectedRevision: before.revision,
      checkpoint: {
        ...before.checkpoint,
        responseMetadata: finishReason ? { ...metadata, finishReason } : undefined,
      },
    })
    expect(() => f.learner.retryReceived('s', jobId)).toThrow('缺少stop完整结束证据')
    expect(f.model.complete).toHaveBeenCalledTimes(oldCalls)
  }
  const complete = f.repo.getJob(jobId)!
  f.repo.updateJob(jobId, {
    expectedRevision: complete.revision,
    checkpoint: { ...complete.checkpoint, responseMetadata: metadata },
  })
  const invalid = structuredClone(candidate)
  invalid.sections[0]!.facts.find((fact) => fact.id === observation.id)!.text =
    '手机界面可以清晰读取'
  const before = f.repo.getJob(jobId)!
  const unsafe = f.repo.updateJob(jobId, {
    expectedRevision: before.revision,
    checkpoint: {
      ...before.checkpoint,
      response: JSON.stringify(invalid),
    },
  })
  expect(() => f.learner.retryReceived('s', jobId)).toThrow('限制原文被改写')
  expect(f.model.complete).toHaveBeenCalledTimes(oldCalls)
  f.repo.updateJob(jobId, {
    expectedRevision: unsafe.revision,
    checkpoint: { ...unsafe.checkpoint, response: raw },
  })
  f.learner.retryReceived('s', jobId)
  expect(f.repo.getJob(jobId)?.checkpoint).toMatchObject({
    response: raw,
    responseMetadata: metadata,
    stage: 'fusion',
    state: 'received',
  })
  const paused = await settled(f, jobId)
  expect(paused).toMatchObject({
    status: 'paused',
    checkpoint: {
      batchIndex: 5,
      repairs: 1,
      manualRegenerations: 2,
      submittedCalls: 19,
      independentChecks: 5,
    },
  })
  expect((paused.checkpoint.batches as unknown[]).slice(0, 4)).toEqual(previous)
  expect(paused.checkpoint.imageResultIds).toEqual(failed.checkpoint.imageResultIds)
  expect(f.model.complete).toHaveBeenCalledTimes(oldCalls + 1)
  expect(f.model.complete.mock.calls.at(-1)![0].messages[0]!.content).toBe(PRODUCT_CHECK_PROMPT)
  expect(
    (paused.checkpoint.batches as ProductKnowledgePackage[])[4]!.sections[0]!.facts,
  ).toContainEqual(observation)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
}, 30000)

it('失败独立检查先持久计数，继续消费同一received响应不再加次或请求', async () => {
  const f = setup(async (input) => {
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return '{"passed":false,"issues":["限制语义仍未通过"]}'
    }
    return normalComplete(input)
  }, false)
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
  })
  const jobId = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
  const failed = await settled(f, jobId)
  expect(failed).toMatchObject({
    status: 'failed',
    checkpoint: { state: 'received', independentChecks: 2, repairs: 1 },
  })
  expect(failed.checkpoint.countedCheckResponse).toEqual(expect.any(String))
  const calls = f.model.complete.mock.calls.length
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  f.learner.resume('s', jobId)
  expect(await settled(f, jobId)).toMatchObject({
    status: 'failed',
    checkpoint: { independentChecks: 2 },
  })
  expect(f.model.complete).toHaveBeenCalledTimes(calls)
}, 30000)

it('十三批及一次全局检查可保存真实14次检查，不因旧十次上限阻断', async () => {
  let first = true
  const f = setup(async (input) => {
    if (first) {
      first = false
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return '{invalid'
    }
    return normalComplete(input)
  }, false)
  for (let index = 0; index < 11; index++)
    f.repo.saveSource({
      storeId: 's',
      bindingId: f.binding.id,
      kind: 'document',
      label: `独立观察${index}`,
      text: `独立观察资料${index}`,
    })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
  })
  const jobId = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
  const failed = await settled(f, jobId)
  const inputs = failed.payload.inputs as ProductInputFact[]
  expect(inputs).toHaveLength(13)
  f.repo.updateJob(jobId, {
    expectedRevision: failed.revision,
    checkpoint: {
      ...failed.checkpoint,
      state: 'ready',
      response: undefined,
      responseMetadata: undefined,
      batchInputIds: inputs.map((input) => [input.id]),
    },
  })
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  f.learner.resume('s', jobId)
  const completed = await settled(f, jobId)
  expect(completed).toMatchObject({
    status: 'succeeded',
    checkpoint: { independentChecks: 14, batchIndex: 13 },
  })
  expect(f.repo.productPacks.read(f.binding.id).draft?.validation.independentChecks).toBe(14)
})

it('集中收集让程序质量和语义疑问都处理到末批，付费子回合只补问题批并保持原批顺序', async () => {
  let first = true
  const keys: string[] = []
  const f = setup(async (input) => {
    input.onCompletionMetadata?.({ finishReason: 'stop' })
    if (first) {
      first = false
      return '{invalid'
    }
    if (input.messages[0]?.content === PRODUCT_GLOBAL_CHECK_PROMPT)
      return '{"passed":true,"issues":[]}'
    const data = JSON.parse(String(input.messages[1]!.content)) as {
      inputFacts: ProductInputFact[]
      candidate?: ProductKnowledgePackage
      manualRegeneration?: unknown
    }
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
      const rejected = data.candidate!.sections.some((section) =>
        section.facts.some((fact) => fact.text.startsWith('待人工条件：')),
      )
      return JSON.stringify({
        passed: !rejected,
        issues: rejected ? ['使用条件需要真实商家说明'] : [],
        questions: rejected
          ? [{ text: '这项使用说明有哪些必须满足的条件？', inputFactIds: [data.inputFacts[0]!.id] }]
          : [],
      })
    }
    const key = data.inputFacts
      .filter((fact) => fact.kind !== 'manual')
      .map((fact) => fact.id)
      .join(',')
    if (!keys.includes(key)) keys.push(key)
    const candidate = fusion(data.inputFacts)
    if (!data.manualRegeneration && keys.indexOf(key) === 1)
      candidate.sections[0]!.facts[0]!.skuIds = ['不存在的规格']
    if (!data.manualRegeneration && keys.indexOf(key) === 3)
      candidate.sections[0]!.facts[0]!.text = `待人工条件：${candidate.sections[0]!.facts[0]!.text}`
    return JSON.stringify(candidate)
  }, false)
  for (let index = 0; index < 3; index++)
    f.repo.saveSource({
      storeId: 's',
      bindingId: f.binding.id,
      kind: 'document',
      label: `真实资料${index}`,
      text: `独立资料内容${index}`,
    })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    collectQuestions: true,
    unlimitedCalls: true,
  })
  // 只此人工重建的历史五批夹具走v8真ID；不把新F编号硬写成旧持久batchInputIds。
  const jobId = (
    await f.learner.start('s', f.binding.id, legacyV8FixtureEstimateId(f, preview.estimateId))
  ).jobId
  const formatFailed = await settled(f, jobId)
  const inputs = formatFailed.payload.inputs as ProductInputFact[]
  expect(inputs).toHaveLength(5)
  f.repo.updateJob(jobId, {
    expectedRevision: formatFailed.revision,
    checkpoint: {
      ...formatFailed.checkpoint,
      state: 'ready',
      response: undefined,
      responseMetadata: undefined,
      batchInputIds: inputs.map((fact) => [fact.id]),
    },
  })
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  f.learner.resume('s', jobId)
  const waiting = await settled(f, jobId)
  expect(waiting).toMatchObject({
    status: 'paused',
    checkpoint: { stage: 'human', batchIndex: 5, repairs: 0, independentChecks: 4 },
  })
  const results = waiting.checkpoint.batchResults as {
    batchIndex: number
    passed: boolean
    candidate: ProductKnowledgePackage
  }[]
  expect(results.map((result) => result.passed)).toEqual([true, false, true, false, true])
  expect(waiting.checkpoint.batches).toHaveLength(3)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  const review = f.learner.humanReview.read('s', jobId)
  expect(review).toMatchObject({
    collectionComplete: true,
    processedBatches: 5,
    passedBatches: 3,
    totalBatches: 5,
  })
  expect(review.questions).toHaveLength(2)
  expect(
    review.questions.some((question) => question.text === '这项使用说明有哪些必须满足的条件？'),
  ).toBe(true)
  expect(
    review.questions.every((question) => question.sourceRefs.some((source) => source.excerpt)),
  ).toBe(true)
  const calls = f.model.complete.mock.calls.length
  const saved = f.learner.humanReview.save({
    action: 'product-review-save',
    storeId: 's',
    jobId,
    expectedReviewRevision: review.reviewRevision,
    sourceFingerprint: review.sourceFingerprint,
    answers: review.questions.map((question, index) => ({
      questionId: question.id,
      decision: 'answer',
      text: `人工确认说明${index}：应按实际商品说明执行。`,
    })),
  })
  expect(f.model.complete).toHaveBeenCalledTimes(calls)
  const request = {
    action: 'product-review-complete' as const,
    storeId: 's',
    jobId,
    expectedReviewRevision: saved.reviewRevision,
    sourceFingerprint: saved.sourceFingerprint,
    requestId: 'explicit-round-one',
  }
  const child = f.learner.completeReview(request)
  expect(f.learner.completeReview(request)).toEqual(child)
  expect(() => f.learner.completeReview({ ...request, requestId: 'duplicate-nonce' })).toThrow(
    '已有补全任务',
  )
  const completed = await settled(f, child.jobId)
  expect(completed).toMatchObject({
    status: 'succeeded',
    payload: {
      parentJobId: jobId,
      humanRound: 1,
      previousSubmittedCalls: waiting.checkpoint.submittedCalls,
    },
    checkpoint: { submittedCalls: 5 },
  })
  const finalResults = completed.checkpoint.batchResults as typeof results
  // 核对真正交给模型的user消息：每项回答都带原问题及来源定位，不能只发送无归属正文。
  const completions = f.model.complete.mock.calls
    .slice(calls)
    .filter(([input]) => input.messages[0]?.content === PRODUCT_FUSION_PROMPT)
  expect(completions).toHaveLength(2)
  for (const question of saved.questions) {
    const contexts = completions.flatMap(([input]) => {
      const message = JSON.parse(String(input.messages[1]!.content)) as {
        humanAnswerReferences: {
          answerInputFactId: string
          questionId: string
          question: string
          sources: { sourceId: string; imagePath?: string }[]
        }[]
        inputFacts: ProductInputFact[]
      }
      return message.humanAnswerReferences
        .filter((ref) => ref.questionId === question.id)
        .map((ref) => ({ ref, message }))
    })
    expect(contexts).toHaveLength(1)
    const { ref, message } = contexts[0]!
    expect(ref.question).toBe(question.text)
    expect(ref.sources.map((source) => source.sourceId)).toEqual(
      question.sourceRefs.map((source) => source.sourceId),
    )
    expect(message.inputFacts.find((fact) => fact.id === ref.answerInputFactId)?.text).toBe(
      question.answer!.text,
    )
  }
  expect(finalResults.map((result) => result.batchIndex)).toEqual([0, 1, 2, 3, 4])
  for (const index of [0, 2, 4])
    expect(finalResults[index]!.candidate).toEqual(results[index]!.candidate)
  const draft = f.repo.productPacks.read(f.binding.id).draft!
  expect(draft.validation.status).toBe('passed')
  expect(draft.content.sections.map((section) => section.facts[0]!.text)).toEqual(
    finalResults.map((result) => result.candidate.sections[0]!.facts[0]!.text),
  )
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
}, 60_000)

it.each([false, true])(
  'keepunknown补全保留像素及模型未知且不重复提问，新疑问=%s仍需集中确认',
  async (newUnknown) => {
    const f = setup(async (input) => {
      if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        return '{"facts":[{"text":"手机界面示意图","kind":"visible"}],"unknowns":["界面小字无法辨认"]}'
      }
      const response = await normalComplete(input)
      if (input.messages[0]?.content !== PRODUCT_FUSION_PROMPT) return response
      const candidate = JSON.parse(response) as ReturnType<typeof fusion>
      candidate.unknowns.push('包装数量未展示')
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
        programRetainedUnknowns: { inputFactId: string; text: string; skuIds: string[] }[]
      }
      // 人工选择未知在v7也走完整程序限制区，仍须模拟人工回合后的新疑问而非漏跑该分支。
      if (
        newUnknown &&
        (data.inputFacts.some((fact) => fact.kind === 'manual') ||
          data.programRetainedUnknowns.some((fact) => fact.text.startsWith('人工待核实限制：')))
      )
        candidate.unknowns.push('新发现固件要求未知')
      return JSON.stringify(candidate)
    })
    const pipeline = pipelineFor(f)
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      collectQuestions: true,
      unlimitedCalls: true,
    })
    const jobId = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
    const parent = await settled(f, jobId)
    expect(parent.status).toBe('paused')
    if (!newUnknown) {
      const image = JSON.parse(f.imageSource!.text) as {
        image: { position: number; image_path: string }
      }
      image.image.position = 2
      image.image.image_path = 'images/detail_02.png'
      f.repo.saveSource({
        storeId: 's',
        bindingId: f.binding.id,
        kind: 'platform',
        label: '平台商品图片学习资料：detail:2:',
        text: JSON.stringify(image),
        assetIds: [f.asset.id],
      })
    }
    const review = productHumanReviewViewSchema.parse(
      await pipeline.request({ action: 'product-review-read', storeId: 's', jobId }),
    )
    expect(review.questions).toHaveLength(2)
    const calls = f.model.complete.mock.calls.length
    const saved = productHumanReviewViewSchema.parse(
      await pipeline.request({
        action: 'product-review-save',
        storeId: 's',
        jobId,
        expectedReviewRevision: review.reviewRevision,
        sourceFingerprint: review.sourceFingerprint,
        answers: review.questions.map((question) => ({
          questionId: question.id,
          decision: 'keep-unknown',
          text: '当前无法核实，不作能力承诺。',
        })),
      }),
    )
    expect(f.model.complete).toHaveBeenCalledTimes(calls)
    const child = await pipeline.request({
      action: 'product-review-complete',
      storeId: 's',
      jobId,
      expectedReviewRevision: saved.reviewRevision,
      sourceFingerprint: saved.sourceFingerprint,
      requestId: 'keep-unknown-round',
    })
    if (!('jobId' in child) || typeof child.jobId !== 'string') throw Error('补全返回未提供任务')
    const final = await settled(f, child.jobId)
    expect(final.status).toBe(newUnknown ? 'paused' : 'succeeded')
    expect(f.model.complete).toHaveBeenCalledTimes(calls + 2)
    expect(
      f.model.complete.mock.calls.filter(
        ([input]) => input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT,
      ),
    ).toHaveLength(1)
    const after = productHumanReviewViewSchema.parse(
      await pipeline.request({ action: 'product-review-read', storeId: 's', jobId: child.jobId }),
    )
    if (newUnknown) {
      expect(after.questions).toHaveLength(1)
      expect(after.questions[0]!.text).toBe('新发现固件要求未知')
      expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    } else {
      expect(after.phase).toBe('ready-for-review')
      const unknowns = f.repo.productPacks.read(f.binding.id).draft!.content.unknowns.join('\n')
      expect(unknowns).toContain('界面小字无法辨认')
      expect(unknowns).toContain('包装数量未展示')
      expect(unknowns).toContain('人工待核实限制：')
      expect(unknowns).toContain('人工说明：当前无法核实，不作能力承诺。')
    }
  },
  30000,
)

it('旧validation失败显式升级消费原检查不重复请求，保留四批并继续剩余资料', async () => {
  let first = true
  let all: ProductInputFact[] = []
  const f = setup(async (input) => {
    if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) return normalComplete(input)
    if (first) {
      first = false
      all = (JSON.parse(String(input.messages[1]!.content)) as { inputFacts: ProductInputFact[] })
        .inputFacts
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return '{invalid'
    }
    return normalComplete(input)
  })
  for (let index = 0; index < 4; index++)
    f.repo.saveSource({
      storeId: 's',
      bindingId: f.binding.id,
      kind: 'document',
      label: `已核资料${index}`,
      text: `商品资料${index}`,
    })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
  })
  // 后续直接恢复四批旧candidate/长ID，须与原v8模型返回一致而非混入新alias协议。
  const jobId = (
    await f.learner.start('s', f.binding.id, legacyV8FixtureEstimateId(f, preview.estimateId))
  ).jobId
  const failed = await settled(f, jobId)
  const planInputs = failed.payload.inputs as ProductInputFact[]
  const imagePlan = (
    failed.payload.imageBindings as {
      sourceId: string
      sourceRevision: number
      bindingId: string
      contentHash: string
      cacheKey: string
    }[]
  )[0]!
  all = all.map(
    (fact) =>
      planInputs.find((original) => original.id === fact.id) ?? {
        ...fact,
        evidence: [
          {
            kind: 'image' as const,
            sourceId: imagePlan.sourceId,
            revision: imagePlan.sourceRevision,
            resultId: f.repo.productPacks.imageResults.get(imagePlan.cacheKey)!.id,
            imageSha256: imagePlan.contentHash,
            bindingId: imagePlan.bindingId,
          },
        ],
      },
  )
  const plain = all.filter((fact) => fact.kind !== 'image')
  const complete = (inputs: ProductInputFact[]) =>
    productKnowledgePackageSchema.parse({
      ...fusion(inputs),
      schemaVersion: 1,
      coveredSkuIds: [],
      inputs,
    })
  const previous = plain.slice(0, 4).map((fact) => complete([fact]))
  const current = complete([plain[4]!])
  const handled = new Set(plain.slice(0, 5).map((fact) => fact.id))
  const remaining = all.filter((fact) => !handled.has(fact.id))
  const oldResponse = '{"passed":false,"issues":["旧检查需要补充真实使用条件"]}'
  const legacy = f.repo.updateJob(jobId, {
    expectedRevision: failed.revision,
    error: '手动重生成后独立校验仍未通过：旧检查需要补充真实使用条件',
    checkpoint: {
      ...failed.checkpoint,
      stage: 'validation',
      state: 'received',
      response: oldResponse,
      responseMetadata: { finishReason: 'stop' },
      content: current,
      batchIndex: 4,
      batches: previous,
      batchInputIds: [
        ...plain.slice(0, 5).map((fact) => [fact.id]),
        remaining.map((fact) => fact.id),
      ],
      repairs: 1,
      manualRegenerations: 2,
      independentChecks: 5,
      submittedCalls: 19,
      countedCheckResponse: productKnowledgeHash({
        request: 'historical-v4-check',
        submittedCalls: 19,
        fromCache: false,
        response: oldResponse,
      }),
    },
  })
  const pipeline = pipelineFor(f)
  const calls = f.model.complete.mock.calls.length
  await pipeline.request({
    action: 'product-collect-questions',
    storeId: 's',
    jobId,
    expectedRevision: legacy.revision,
  })
  const waiting = await settled(f, jobId)
  expect(waiting).toMatchObject({
    status: 'paused',
    checkpoint: {
      stage: 'human',
      batchIndex: 6,
      repairs: 1,
      manualRegenerations: 2,
      collectQuestions: true,
    },
  })
  expect((waiting.checkpoint.batches as unknown[]).slice(0, 4)).toEqual(previous)
  expect(waiting.checkpoint.imageResultIds).toEqual(failed.checkpoint.imageResultIds)
  expect(waiting.checkpoint.batchResults).toHaveLength(6)
  expect(waiting.checkpoint.independentChecks).toBe(7)
  expect(f.model.complete).toHaveBeenCalledTimes(calls + 3)
  const newChecks = f.model.complete.mock.calls
    .slice(calls)
    .filter(([input]) => input.messages[0]?.content === PRODUCT_CHECK_PROMPT)
  expect(newChecks).toHaveLength(1)
  expect(String(newChecks[0]![0].messages[1]!.content)).not.toContain('旧检查需要补充真实使用条件')
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
}, 30000)

it('跨多批人工回答按真实来源归一，补全成功后仅价格变化复用且历史parent不锁新任务', async () => {
  let first = true
  let globalChecks = 0
  const f = setup(async (input) => {
    if (first) {
      first = false
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return '{invalid'
    }
    if (input.messages[0]?.content === PRODUCT_GLOBAL_CHECK_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return JSON.stringify({
        passed: globalChecks++ > 0,
        issues: globalChecks === 1 ? ['两批使用条件需要商家补充说明'] : [],
      })
    }
    return normalComplete(input)
  }, false)
  f.repo.bindProduct({
    canonicalId: f.binding.canonicalId,
    storeId: 's',
    productId: 'p',
    skuId: 'red',
  })
  revise(
    f,
    f.staticSource,
    JSON.stringify({
      title: '测试门卡',
      description: '仅支持M1型号',
      price: 10,
      skus: [{ skuId: 'red', price: 10, specs: [{ name: '颜色', value: '红色' }] }],
    }),
  )
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    collectQuestions: true,
    unlimitedCalls: true,
  })
  const jobId = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
  const initial = await settled(f, jobId)
  const inputs = initial.payload.inputs as ProductInputFact[]
  f.repo.updateJob(jobId, {
    expectedRevision: initial.revision,
    checkpoint: {
      ...initial.checkpoint,
      state: 'ready',
      response: undefined,
      responseMetadata: undefined,
      batchInputIds: [
        inputs.slice(0, 2).map((fact) => fact.id),
        inputs.slice(2).map((fact) => fact.id),
      ],
    },
  })
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  f.learner.resume('s', jobId)
  expect((await settled(f, jobId)).status).toBe('paused')
  const review = f.learner.humanReview.read('s', jobId)
  expect(review.questions).toHaveLength(2)
  expect(review.questions.map((question) => question.skuIds)).toContainEqual([])
  expect(review.questions.map((question) => question.skuIds)).toContainEqual(['red'])
  const saved = f.learner.humanReview.save({
    action: 'product-review-save',
    storeId: 's',
    jobId,
    expectedReviewRevision: review.reviewRevision,
    sourceFingerprint: review.sourceFingerprint,
    answers: review.questions.map((question) => ({
      questionId: question.id,
      decision: 'answer',
      text: '人工确认：按对应商品说明核对使用条件。',
    })),
  })
  const child = f.learner.completeReview({
    action: 'product-review-complete',
    storeId: 's',
    jobId,
    expectedReviewRevision: saved.reviewRevision,
    sourceFingerprint: saved.sourceFingerprint,
    requestId: 'cross-batch-answer',
  })
  const activeEstimate = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    collectQuestions: true,
    unlimitedCalls: true,
  })
  expect((await f.learner.start('s', f.binding.id, activeEstimate.estimateId)).jobId).toBe(
    child.jobId,
  )
  const completed = await settled(f, child.jobId)
  expect(completed.status).toBe('succeeded')
  const calls = f.model.complete.mock.calls.length
  const source = f.repo.getSource(f.staticSource.id)!
  const value = JSON.parse(source.text) as { price: number; skus: { price: number }[] }
  value.price = 99
  value.skus[0]!.price = 99
  revise(f, source, JSON.stringify(value))
  const cached = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    collectQuestions: true,
    unlimitedCalls: true,
  })
  expect(cached).toMatchObject({ cachedResult: true, expectedCalls: 0 })
  const reused = await f.learner.start('s', f.binding.id, cached.estimateId)
  expect((await settled(f, reused.jobId)).status).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(calls)
}, 30000)

it.each(['root-image', 'sku-image', 'static-source'] as const)(
  '等待人工期间新增%s，保存及补全均阻断且不将未学资料记为正式包',
  async (kind) => {
    const f = setup(async (input) => {
      if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        return '{"facts":[{"text":"外观示意图","kind":"visible"}],"unknowns":["小字条件无法辨认"]}'
      }
      return normalComplete(input)
    })
    const sku = f.repo.bindProduct({
      canonicalId: f.binding.canonicalId,
      storeId: 's',
      productId: 'p',
      skuId: 'red',
    })
    revise(
      f,
      f.staticSource,
      JSON.stringify({
        title: '测试门卡',
        description: '仅支持M1型号',
        skus: [{ skuId: 'red', specs: [{ name: '颜色', value: '红色' }] }],
      }),
    )
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      collectQuestions: true,
      unlimitedCalls: true,
    })
    const jobId = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
    expect((await settled(f, jobId)).status).toBe('paused')
    const review = f.learner.humanReview.read('s', jobId)
    const answers = review.questions.map((question) => ({
      questionId: question.id,
      decision: 'keep-unknown' as const,
      text: '当前无法确认。',
    }))
    const saved = f.learner.humanReview.save({
      action: 'product-review-save',
      storeId: 's',
      jobId,
      expectedReviewRevision: review.reviewRevision,
      sourceFingerprint: review.sourceFingerprint,
      answers,
    })
    const calls = f.model.complete.mock.calls.length
    if (kind === 'static-source')
      f.repo.saveSource({
        storeId: 's',
        bindingId: f.binding.id,
        kind: 'document',
        label: '新增安全条件',
        text: '新增安全限制必须核对。',
      })
    else {
      const asset =
        kind === 'sku-image'
          ? f.asset
          : f.repo.addAsset(
              Buffer.concat([f.repo.readAsset(f.asset.id), Buffer.from('new-image-content')]),
              { name: 'new.png', mimeType: 'image/png' },
            )
      f.repo.saveSource({
        storeId: 's',
        bindingId: kind === 'sku-image' ? sku.id : f.binding.id,
        kind: 'platform',
        label: '平台商品图片学习资料：detail:2:',
        assetIds: [asset.id],
        text: JSON.stringify({
          productId: 'p',
          image: {
            group: 'detail',
            position: 2,
            image_path: 'images/detail_02.png',
            download_status: 'saved',
            assetId: asset.id,
            sha256: asset.sha256,
          },
        }),
      })
    }
    expect(() =>
      f.learner.humanReview.save({
        action: 'product-review-save',
        storeId: 's',
        jobId,
        expectedReviewRevision: saved.reviewRevision,
        sourceFingerprint: saved.sourceFingerprint,
        answers,
      }),
    ).toThrow('重新估算')
    expect(() =>
      f.learner.completeReview({
        action: 'product-review-complete',
        storeId: 's',
        jobId,
        expectedReviewRevision: saved.reviewRevision,
        sourceFingerprint: saved.sourceFingerprint,
        requestId: 'must-not-run',
      }),
    ).toThrow('重新估算')
    expect(f.model.complete).toHaveBeenCalledTimes(calls)
    expect(f.repo.listJobs({ storeId: 's' }).total).toBe(1)
    expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    expect(() =>
      f.repo.productPacks.publish(
        f.binding.id,
        'missing-draft',
        f.repo.productPacks.getState(f.binding.id).revision,
      ),
    ).toThrow()
  },
  30000,
)

it('高精度只额外复看指定区域，不超过2次视觉请求，并在修订后再校验', async () => {
  let checks = 0
  let imageSourceId = ''
  const f = setup(async (input) => {
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT && checks++ === 0) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return JSON.stringify({
        passed: false,
        issues: ['需要核对指定图片'],
        revisitSourceIds: [imageSourceId],
        revisitRegions: [],
      })
    }
    return normalComplete(input)
  })
  imageSourceId = f.imageSource!.id
  const preview = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'high' })
  expect(preview.stages.revisit).toBeLessThanOrEqual(2)
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status).toBe('succeeded')
  expect(job.checkpoint).toMatchObject({ repairs: 1, independentChecks: 2, imageRevisits: 1 })
  expect(
    f.model.complete.mock.calls.filter(
      ([input]) => input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT,
    ),
  ).toHaveLength(2)
})

it('单图原子组超过安全窗口时保留完整理解缓存并阻断，不拆开事实凑成功', async () => {
  const f = setup(async (input) => {
    if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return JSON.stringify({
        facts: Array.from({ length: 6 }, (_, index) => ({
          text: `原图区域${index}：${'安装材料应按说明顺序逐项核对。'.repeat(35)}`,
          kind: 'visible',
          conditions: [],
          sequence: null,
        })),
        unknowns: [],
      })
    }
    return normalComplete(input)
  })
  // 用核验过的较小窗口验证完整原料边界，不裁剪事实来迎合预算。
  f.repo.saveSettings({
    verifiedModelWindows: [{ modelIdentity: 'local-model', contextWindowTokens: 8192 }],
  })
  const preview = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  const first = await f.learner.start('s', f.binding.id, preview.estimateId)
  const paused = await settled(f, first.jobId)
  expect(paused.status).toBe('failed')
  expect(paused.error).toContain('同图原子资料')
  expect(paused.error).toContain('未拆开脚注、否定或步骤')
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  await expect(
    f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' }),
  ).rejects.toThrow('同图原子资料')
  const cached = f.repo.productPacks.imageResults.get(
    imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
  )!
  expect(cached.status).toBe('complete')
  expect(cached.result.facts).toHaveLength(6)
  expect(cached.result.facts.every((fact) => fact.text.includes('说明顺序逐项核对'))).toBe(true)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  expect(
    f.model.complete.mock.calls.filter(
      ([input]) => input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT,
    ),
  ).toHaveLength(1)
}, 30000)

it('同图型号星号否定步骤及未知限制整组进入同一批，局部批仍带真实全图覆盖', async () => {
  type EvidenceBody = {
    inputFacts: ProductInputFact[]
    programRetainedUnknowns: { inputFactId: string; text: string; skuIds: string[] }[]
    productIdentity: {
      originalTitle: string
      titlePurpose: string
      originalTitleInputIds: string[]
    }
    inputScope: { suppliedEvidence: string; absenceInBatchIsNotProductWideAbsence: boolean }
    inputSourceGroups: { sourceIds: string[]; inputFactIds: string[] }[]
    imageUnderstandingCoverage: {
      uniqueImagesTotal: number
      uniqueImagesComplete: number
      sourcePositionsTotal: number
      sourcePositionsCovered: number
    }
  }
  const fusionBodies: EvidenceBody[] = []
  const checkBodies: EvidenceBody[] = []
  const f = setup(async (input) => {
    if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return JSON.stringify({
        facts: [
          { text: '支持具备NFC功能的品牌A门锁系列*', kind: 'visible' },
          { text: '适用型号含A1、A2', kind: 'visible' },
          { text: '* 不支持其他品牌门锁，更多型号以官网为准。', kind: 'visible' },
          { text: '图中自述：本店是品牌A官方经销商。', kind: 'visible' },
          { text: '进入APP添加门卡', kind: 'visible', sequence: 1 },
          { text: '在APP提示后贴近门锁', kind: 'visible', sequence: 2 },
        ],
        unknowns: ['图中未显示具体固件版本。'],
      })
    }
    if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const data = JSON.parse(String(input.messages[1]!.content)) as EvidenceBody
      fusionBodies.push(data)
      const unknownIds = new Set(
        data.inputFacts
          .filter((fact) => fact.text.startsWith('图片待核实限制：'))
          .map((fact) => fact.id),
      )
      const candidate = {
        ...fusion(data.inputFacts),
        unknowns: data.inputFacts
          .filter((fact) => unknownIds.has(fact.id))
          .map((fact) => fact.text),
      }
      candidate.sections[0]!.facts = candidate.sections[0]!.facts.filter(
        (fact) => !unknownIds.has(fact.inputFactIds[0]!),
      )
      for (const row of candidate.coverage)
        if (unknownIds.has(row.inputFactId)) {
          row.disposition = 'unclear'
          row.factIds = []
          row.reason = '仅对应原图的不可辨认限制，原样保留。'
        }
      return JSON.stringify(candidate)
    }
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT)
      checkBodies.push(JSON.parse(String(input.messages[1]!.content)) as EvidenceBody)
    return normalComplete(input)
  })
  f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'platform',
    label: '平台商品图片学习资料：carousel:2:',
    assetIds: [f.asset.id],
    locator: { imageAssetId: f.asset.id, image: 2 },
    text: JSON.stringify({
      productId: 'p',
      image: {
        group: 'carousel',
        position: 2,
        image_path: 'images/carousel_02.png',
        download_status: 'saved',
        assetId: f.asset.id,
        sha256: f.asset.sha256,
      },
    }),
  })
  f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'document',
    label: '独立文字资料',
    text: Array.from(
      { length: 8 },
      (_, index) => `独立说明${index}：${'安装前按完整说明核对材料与方向。'.repeat(10)}`,
    ).join('\n'),
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
  })
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status).toBe('succeeded')
  expect(fusionBodies.length).toBeGreaterThan(1)
  const imageBatches = fusionBodies.filter((body) =>
    body.inputFacts.some((fact) => fact.kind === 'image'),
  )
  expect(imageBatches).toHaveLength(1)
  const imageBatch = imageBatches[0]!
  // 完整原图组仍为7条：6条普通观察与1条程序未知分区，不能通过漏掉未知来凑角色分离。
  expect(imageBatch.inputFacts.filter((fact) => fact.kind === 'image')).toHaveLength(6)
  expect(imageBatch.programRetainedUnknowns).toHaveLength(1)
  expect(imageBatch.programRetainedUnknowns[0]!.text).toBe(
    '图片待核实限制：图中未显示具体固件版本。',
  )
  const suppliedImageIds = [
    ...imageBatch.inputFacts.filter((fact) => fact.kind === 'image').map((fact) => fact.id),
    ...imageBatch.programRetainedUnknowns.map((fact) => fact.inputFactId),
  ]
  expect(new Set(suppliedImageIds).size).toBe(7)
  expect(imageBatch.inputSourceGroups).toHaveLength(1)
  expect(imageBatch.inputSourceGroups[0]?.sourceIds).toHaveLength(2)
  expect(imageBatch.inputSourceGroups[0]?.inputFactIds).toHaveLength(7)
  expect(new Set(imageBatch.inputSourceGroups[0]?.inputFactIds)).toEqual(new Set(suppliedImageIds))
  for (const body of [...fusionBodies, ...checkBodies]) {
    expect(body.productIdentity.titlePurpose).toBe('identity-only-not-capability-evidence')
    expect(body.inputScope).toMatchObject({
      suppliedEvidence: 'this-batch-only',
      absenceInBatchIsNotProductWideAbsence: true,
    })
    expect(body.imageUnderstandingCoverage).toMatchObject({
      uniqueImagesTotal: 1,
      uniqueImagesComplete: 1,
      sourcePositionsTotal: 2,
      sourcePositionsCovered: 2,
    })
  }
  expect(fusionBodies.some((body) => body.inputFacts.every((fact) => fact.kind !== 'image'))).toBe(
    true,
  )
  const content = f.repo.productPacks.read(f.binding.id).draft!.content
  expect(content.coverage).toHaveLength(content.inputs.length)
  expect(content.inputs.some((fact) => fact.text.includes('不支持其他品牌门锁'))).toBe(true)
  expect(content.unknowns).toContain('图片待核实限制：图中未显示具体固件版本。（适用：商品通用）')
}, 30000)

it.each([false, true])(
  '原标题仅标识，正文能力升级=%s仍按独立校验与唯一修订门处理',
  async (promoted) => {
    const originalTitle = '全球版NFC卡手机控制安全便携'
    const f = setup(async (input) => {
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        productIdentity: {
          originalTitle: string
          titlePurpose: string
          originalTitleInputIds: string[]
        }
        inputFacts: ProductInputFact[]
        candidate?: ProductKnowledgePackage
      }
      expect(data.productIdentity).toMatchObject({
        originalTitle,
        titlePurpose: 'identity-only-not-capability-evidence',
      })
      expect(data.productIdentity.originalTitleInputIds).toHaveLength(1)
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
        const bodyClaim = data.candidate!.sections.some((section) =>
          section.facts.some((fact) => fact.text === '支持手机远程控制，适用于全球所有门锁。'),
        )
        return JSON.stringify({
          passed: !bodyClaim,
          issues: bodyClaim ? ['正文将标题词升级为无直接依据的功能/适配承诺'] : [],
          revisitSourceIds: [],
        })
      }
      const candidate = fusion(data.inputFacts)
      candidate.title = originalTitle
      const titleFact = candidate.sections[0]!.facts.find((fact) =>
        fact.inputFactIds.some((id) => data.productIdentity.originalTitleInputIds.includes(id)),
      )!
      titleFact.text = promoted
        ? '支持手机远程控制，适用于全球所有门锁。'
        : `原始采集标题自述：${originalTitle}（仅用于识别商品）。`
      return JSON.stringify(candidate)
    }, false)
    f.repo.bindProduct({
      id: f.binding.id,
      expectedRevision: f.binding.revision,
      canonicalId: f.binding.canonicalId,
      storeId: 's',
      productId: 'p',
      title: originalTitle,
    })
    revise(f, f.staticSource, JSON.stringify({ title: originalTitle, description: '普通NFC门卡' }))
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
      unlimitedCalls: true,
      autoRetry: true,
    })
    const job = await settled(
      f,
      (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
    )
    expect(job.status).toBe(promoted ? 'failed' : 'succeeded')
    expect(job.checkpoint.repairs).toBe(promoted ? 1 : 0)
    expect(job.checkpoint.totalRetries).toBe(0)
    expect(
      f.model.complete.mock.calls.filter(
        ([input]) => input.messages[0]?.content === PRODUCT_CHECK_PROMPT,
      ),
    ).toHaveLength(promoted ? 2 : 1)
    if (promoted) expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    else {
      const content = f.repo.productPacks.read(f.binding.id).draft!.content
      expect(content.title).toBe(originalTitle)
      expect(content.inputs.some((fact) => fact.text === originalTitle)).toBe(true)
    }
  },
)

it('本店服务配送进入紧凑输入用于查冲突，采集时间和动态价格不进入知识', async () => {
  const f = setup(normalComplete, false)
  f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'platform',
    label: '平台服务与配送资料',
    text: JSON.stringify({
      capturedAt: 123456789,
      serviceCommitments: [{ name: '发货', value: '24小时发货及揽收' }],
      shipping: {
        freeRegions: ['浙江'],
        paidRules: [{ regions: ['新疆'], ruleText: '1件内28.00元，每增加1件，加25.00元' }],
        excludedRegions: ['香港'],
      },
    }),
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)).status,
  ).toBe('succeeded')
  const inputs = f.repo.productPacks
    .read(f.binding.id)
    .draft!.content.inputs.filter((fact) => fact.kind === 'service')
  expect(inputs).toHaveLength(4)
  expect(inputs.map((fact) => fact.text).join('\n')).toContain('不是订单执行或实时履约承诺')
  expect(JSON.stringify(f.model.complete.mock.calls)).not.toContain('123456789')
})

it('SKU价格改变不融合，完整静态名单删除SKU后不借保留绑定恢复旧规格', async () => {
  const f = setup()
  f.repo.bindProduct({
    canonicalId: f.binding.canonicalId,
    storeId: 's',
    productId: 'p',
    skuId: 'red',
  })
  const sku = { skuId: 'red', specs: [{ name: '颜色', value: '红色' }], price: '10.00' }
  let source = revise(
    f,
    f.staticSource,
    JSON.stringify({ title: '测试门卡', attributes: [], skus: [sku] }),
  )
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)).status,
  ).toBe('succeeded')
  source = revise(
    f,
    source,
    JSON.stringify({ title: '测试门卡', attributes: [], skus: [{ ...sku, price: '99.99' }] }),
  )
  const priceOnly = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(priceOnly).toMatchObject({ cachedResult: true, expectedCalls: 0 })
  revise(f, source, JSON.stringify({ title: '测试门卡', attributes: [], skus: [] }))
  const removed = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, removed.estimateId)).jobId)).status,
  ).toBe('succeeded')
  const content = f.repo.productPacks.read(f.binding.id).draft!.content
  expect(content.coveredSkuIds).toEqual([])
  expect(content.inputs.some((input) => input.skuIds.includes('red'))).toBe(false)
})

it.each([8192, 12288])(
  '标准分批在%s窗口不足或跨批冲突时均阻止正式发布',
  async (contextWindowTokens) => {
    const f = setup(async (input) => {
      if (input.messages[0]?.content === PRODUCT_GLOBAL_CHECK_PROMPT) {
        input.onCompletionMetadata?.({ finishReason: 'stop' })
        return '{"passed":false,"issues":["跨批型号M1的兼容条件互相矛盾"],"revisitSourceIds":[],"revisitRegions":[]}'
      }
      return normalComplete(input)
    }, false)
    f.repo.saveSettings({
      verifiedModelWindows: [{ modelIdentity: 'local-model', contextWindowTokens }],
    })
    for (let index = 0; index < 20; index++)
      f.repo.saveSource({
        storeId: 's',
        bindingId: f.binding.id,
        kind: 'document',
        label: `独立资料${index}`,
        text: `${index === 0 ? '支持型号M1。' : index === 19 ? '不支持型号M1。' : `资料段落${index}。`}${'安装应按步骤核对材料和方向。'.repeat(contextWindowTokens === 8192 && index === 0 ? 750 : 5)}`,
      })
    const estimate = f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
    })
    if (contextWindowTokens === 8192) {
      await expect(estimate).rejects.toThrow(/超过安全预算.*安全上限3072/)
      expect(f.model.complete).not.toHaveBeenCalled()
      expect(f.repo.productPacks.read(f.binding.id)).toMatchObject({ draft: null, published: null })
      return
    }
    const preview = await estimate
    expect(preview.stages.fusion).toBeGreaterThan(1)
    const job = await settled(
      f,
      (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
    )
    expect(job.status).toBe('failed')
    const view = f.repo.productPacks.read(f.binding.id)
    expect(view.draft?.validation.status).toBe('pending')
    expect(view.draft?.validation.errors.join('')).toContain('跨批')
    expect(
      f.model.complete.mock.calls.filter(
        ([input]) => input.messages[0]?.content === PRODUCT_GLOBAL_CHECK_PROMPT,
      ),
    ).toHaveLength(1)
    expect(() =>
      f.repo.productPacks.publish(f.binding.id, view.draft!.id, view.state.revision),
    ).toThrow('校验')
    expect(view.published).toBeNull()
  },
  30000,
)

it('文本响应缺少结束原因只能保存待核实草稿，不能从整包缓存旁路复用', async () => {
  const f = setup(async (input) => {
    const response = await normalComplete(input)
    input.onCompletionMetadata?.({ finishReason: 'unknown' })
    return response
  }, false)
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status).toBe('failed')
  const view = f.repo.productPacks.read(f.binding.id)
  expect(view.draft?.validation.status).toBe('pending')
  expect(view.draft?.validation.errors.join('')).toContain('结束原因')
  expect(
    (await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'standard' }))
      .cachedResult,
  ).toBe(false)
})

it('已提交调用的暂停等待结果保存，继续不再次识图', async () => {
  let release: (() => void) | undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  let first = true
  const f = setup(async (input) => {
    if (first) {
      first = false
      await waiting
    }
    return normalComplete(input)
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const started = await f.learner.start('s', f.binding.id, preview.estimateId)
  await vi.waitFor(() => expect(f.model.complete).toHaveBeenCalledTimes(1))
  f.learner.pause('s', started.jobId)
  expect(f.repo.getJob(started.jobId)?.status).toBe('running')
  release!()
  const paused = await settled(f, started.jobId)
  expect(paused).toMatchObject({ status: 'paused', checkpoint: { state: 'ready' } })
  expect(paused.checkpoint.imageResultIds).toHaveLength(1)
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  f.learner.resume('s', started.jobId)
  expect((await settled(f, started.jobId)).status).toBe('succeeded')
  expect(
    f.model.complete.mock.calls.filter(
      ([input]) => input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT,
    ),
  ).toHaveLength(1)
})

it('响应收到后缓存写入失败，received检查点重启续跑不重复模型请求', async () => {
  const f = setup()
  const writing = vi.spyOn(f.repo.productPacks.imageResults, 'put').mockImplementationOnce(() => {
    throw Error('合成磁盘写入失败')
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const started = await f.learner.start('s', f.binding.id, preview.estimateId)
  expect(await settled(f, started.jobId)).toMatchObject({
    status: 'failed',
    checkpoint: { state: 'received' },
  })
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  writing.mockRestore()
  f.learner.dispose()
  f.repo.dispose()
  const reopened = createKnowledgeRepository({ directory: f.directory, workspaceId: 'reopened' })
  cleanup.push(() => reopened.dispose())
  const recovered = createKnowledgeProductLearning({
    repository: reopened,
    model: f.model,
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web' }),
  })
  cleanup.push(() => recovered.dispose())
  recovered.resume('s', started.jobId)
  expect((await settled({ ...f, repo: reopened, learner: recovered }, started.jobId)).status).toBe(
    'succeeded',
  )
  expect(
    f.model.complete.mock.calls.filter(
      ([input]) => input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT,
    ),
  ).toHaveLength(1)
}, 30000)

it('实际source dispatcher的单图和整件商品共用持久理解缓存，start先返回jobId', async () => {
  const f = setup(async (input) => {
    // 分发器使用线上默认分区协议。旧 wire 响应只供显式冻结旧协议的夹具使用。
    if (input.messages[0]?.content !== PRODUCT_FUSION_SCOPED_PROMPT) return normalComplete(input)
    input.onCompletionMetadata?.({ finishReason: 'stop' })
    const data = JSON.parse(String(input.messages[1]?.content)) as ScopedFixturePayload
    return JSON.stringify(scopedFusion(data))
  })
  const pipeline = createKnowledgeSourcePipeline({
    repository: f.repo,
    model: f.model,
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web' }),
    chooseFiles: async () => [],
    chats: () => [],
  })
  cleanup.push(() => pipeline.dispose())
  const trained = await pipeline.request({
    action: 'train-image-description',
    storeId: 's',
    bindingId: f.binding.id,
    sourceId: f.imageSource!.id,
  })
  expect(trained).toMatchObject({ description: expect.stringContaining('2mm') })
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  const estimate = await pipeline.request({
    action: 'product-estimate',
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  if (!('estimateId' in estimate)) throw Error('实际估算返回不符合契约')
  const started = await pipeline.request({
    action: 'product-start',
    storeId: 's',
    bindingId: f.binding.id,
    estimateId: estimate.estimateId,
  })
  if (!('jobId' in started) || typeof started.jobId !== 'string')
    throw Error('实际启动返回不符合契约')
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  const completed = await settled(f, started.jobId)
  expect(completed.payload.fusionWireVersion).toBe(PRODUCT_FUSION_SCOPED_WIRE_VERSION)
  expect(completed.status, completed.error).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(3)
})

it('分类属性来源性质传给独立审查，模拟无依据能力升级即使JSON合规也不发布', async () => {
  const f = setup(async (input) => {
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const raw = String(input.messages[1]?.content)
      expect(raw).toContain('平台分类/属性记录')
      return '{"passed":false,"issues":["NFC卡类目属性不能证明卡片具备指纹开锁能力"],"revisitSourceIds":[]}'
    }
    const result = await normalComplete(input)
    if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT) {
      const candidate = JSON.parse(result) as ReturnType<typeof fusion>
      candidate.sections[0]!.facts[0]!.text = 'NFC卡支持指纹开锁'
      return JSON.stringify(candidate)
    }
    return result
  }, false)
  revise(
    f,
    f.staticSource,
    JSON.stringify({
      title: '测试门卡',
      attributes: [{ name: '开锁方式', value: '指纹锁、密码锁' }],
      skus: [],
    }),
  )
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status).toBe('failed')
  expect(job.error).toContain('不能证明')
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})

it('图中动态数值完整存原结果但不进融合，误标库存不影响正常包装数量', async () => {
  const f = setup(async (input) => {
    if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return JSON.stringify({
        facts: [
          { text: '售价：99.90元', kind: 'dynamic', conditions: [], sequence: null },
          { text: '库存：50000件', kind: 'visible', conditions: [], sequence: null },
          { text: '包装数量5个', kind: 'visible', conditions: [], sequence: null },
        ],
        unknowns: [],
      })
    }
    if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const raw = String(input.messages[1]?.content)
      expect(raw).not.toContain('售价：99.90元')
      expect(raw).not.toContain('库存：50000件')
      const data = JSON.parse(raw) as { inputFacts: ProductInputFact[] }
      return JSON.stringify({
        ...fusion(data.inputFacts),
        unknowns: data.inputFacts
          .filter((fact) => fact.text.startsWith('图片待核实限制：'))
          .map((fact) => fact.text),
      })
    }
    return normalComplete(input)
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)).status,
  ).toBe('succeeded')
  const image = f.repo.productPacks.imageResults.get(
    imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
  )!
  expect(image.result.facts.some((fact) => fact.text === '售价：99.90元')).toBe(true)
  const content = f.repo.productPacks.read(f.binding.id).draft!.content
  expect(content.inputs.some((fact) => fact.text === '包装数量5个')).toBe(true)
  expect(content.unknowns.join('')).toContain('工具核验')
})

it('正式包人工保护的正文条件例外步骤进入复学输入，且发布后证据不自失效', async () => {
  const f = setup(normalComplete, false)
  const source = f.repo.saveSource({
    storeId: 's',
    bindingId: f.binding.id,
    kind: 'manual',
    label: '人工安装补充',
    text: '仅支持M1型号；断电后安装；不支持M2；先断电；再固定。',
  })
  const protectedInput: ProductInputFact = {
    id: 'human-input',
    text: '仅支持M1型号',
    kind: 'manual',
    skuIds: [],
    protected: true,
    anchors: ['M1'],
    conditions: ['断电后安装'],
    exceptions: ['不支持M2'],
    steps: ['先断电', '再固定'],
    evidence: [
      {
        kind: 'source',
        sourceId: source.id,
        revision: source.revision,
        path: [],
        fingerprint: productKnowledgeHash(source.text),
      },
    ],
  }
  const content: ProductKnowledgePackage = {
    schemaVersion: 1,
    title: '测试门卡',
    coveredSkuIds: [],
    inputs: [protectedInput],
    sections: [
      {
        id: 'manual',
        title: '人工核实安装要求',
        facts: [
          {
            id: 'manual-fact',
            text: protectedInput.text,
            skuIds: [],
            inputFactIds: [protectedInput.id],
            protected: true,
            risk: 'high',
            conditions: protectedInput.conditions!,
            exceptions: protectedInput.exceptions!,
            steps: protectedInput.steps!,
          },
        ],
      },
    ],
    conflicts: [],
    unknowns: [],
    coverage: [
      { inputFactId: protectedInput.id, disposition: 'used', factIds: ['manual-fact'], reason: '' },
    ],
  }
  const first = f.repo.productPacks.saveDraft({
    bindingId: f.binding.id,
    expectedRevision: 0,
    inputFingerprint: 'manual-input-v1',
    content,
    validation: {
      status: 'passed',
      strategy: 'quick',
      errors: [],
      checkedContentHash: productKnowledgeHash(content),
      checkedInputFingerprint: 'manual-input-v1',
      independentChecks: 0,
      repairs: 0,
      imageRevisits: 0,
    },
  })
  f.repo.productPacks.publish(
    f.binding.id,
    first.id,
    f.repo.productPacks.getState(f.binding.id).revision,
  )
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const job = await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status).toBe('succeeded')
  const view = f.repo.productPacks.read(f.binding.id)
  const protectedFact = view
    .draft!.content.sections.flatMap((section) => section.facts)
    .find((fact) => fact.protected)!
  expect(protectedFact).toMatchObject({
    text: '仅支持M1型号',
    conditions: ['断电后安装'],
    exceptions: ['不支持M2'],
    steps: ['先断电', '再固定'],
  })
  expect(
    view.draft!.content.inputs.some((input) =>
      input.evidence.some((evidence) => evidence.kind === 'package'),
    ),
  ).toBe(true)
  f.repo.productPacks.publish(f.binding.id, view.draft!.id, view.state.revision)
  expect(f.repo.productPacks.project(f.binding.id).status).toBe('valid')
})

it('旧图片冻结版本不会用新提示写入旧key，已付费received原文保留且先重估', async () => {
  const f = setup()
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    imagesOnly: true,
  })
  const plan = JSON.parse(
    f.repo.getMetadata(`product-learning-estimate:${preview.estimateId}`)!,
  ) as {
    images: { cacheKey: string }[]
    imageBindings: { cacheKey: string }[]
  }
  for (const image of [...plan.images, ...plan.imageBindings])
    image.cacheKey = `legacy-v1:${image.cacheKey}`
  const created = f.repo.createJob({ kind: 'learn', storeId: 's', payload: { ...plan } })
  const original = '{"facts":[],"unknowns":["旧版本返回，需保持原审计"]}'
  f.repo.updateJob(created.id, {
    expectedRevision: created.revision,
    status: 'paused',
    checkpoint: {
      stage: 'image',
      state: 'received',
      submittedCalls: 1,
      response: original,
      responseMetadata: { finishReason: 'stop' },
      image: { imageIndex: 0, tileIndex: 0, responses: [], metadata: [] },
      usage: { inputTokens: 100, outputTokens: 20, actualCalls: 1, unknownCalls: 0 },
    },
  })
  f.learner.resume('s', created.id)
  const stopped = await settled(f, created.id)
  expect(stopped).toMatchObject({
    status: 'paused',
    checkpoint: {
      requiresReestimate: true,
      submittedCalls: 1,
      response: original,
      state: 'received',
      usage: { inputTokens: 100, outputTokens: 20, actualCalls: 1, unknownCalls: 0 },
    },
  })
  expect(stopped.error).toContain('未把新请求写入旧缓存')
  expect(f.model.complete).not.toHaveBeenCalled()
  expect(f.repo.productPacks.imageResults.get(plan.images[0]!.cacheKey)).toBeNull()
  expect(
    f.repo.productPacks.imageResults.get(
      imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
    ),
  ).toBeNull()
})

it('明确的新协议估算可接续旧已收包失败，保留旧原文费用；同协议失败及未知提交仍阻断', async () => {
  const f = setup(normalComplete, false)
  const preview = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  const frozen = JSON.parse(
    f.repo.getMetadata(`product-learning-estimate:${preview.estimateId}`)!,
  ) as Record<string, unknown>
  delete frozen.learningProtocolVersion
  const legacy = f.repo.createJob({ kind: 'learn', storeId: 's', payload: frozen })
  const before = f.repo.updateJob(legacy.id, {
    expectedRevision: legacy.revision,
    status: 'failed',
    error: '旧JSON契约纠正已失败',
    checkpoint: {
      stage: 'fusion',
      state: 'received',
      submittedCalls: 2,
      response: '{"unknowns":[]}',
      usage: { inputTokens: 300, outputTokens: 100, actualCalls: 2, unknownCalls: 0 },
    },
  })
  const next = await f.learner.start('s', f.binding.id, preview.estimateId)
  expect(next.jobId).not.toBe(legacy.id)
  expect((await settled(f, next.jobId)).status).toBe('succeeded')
  expect(f.repo.getJob(legacy.id)).toEqual(before)
  const current = f.repo.createJob({
    kind: 'learn',
    storeId: 's',
    payload: JSON.parse(
      f.repo.getMetadata(`product-learning-estimate:${preview.estimateId}`)!,
    ) as Record<string, unknown>,
  })
  f.repo.updateJob(current.id, {
    expectedRevision: current.revision,
    status: 'needs-confirmation',
    checkpoint: { stage: 'fusion', state: 'submitted', submittedCalls: 1 },
  })
  await expect(f.learner.start('s', f.binding.id, preview.estimateId)).rejects.toThrow()
})

it('同协议明确已收包失败后，资料变化的新估算可新建学习且旧任务费用原样保留', async () => {
  const f = setup(normalComplete, false)
  const first = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  const frozen = JSON.parse(
    f.repo.getMetadata(`product-learning-estimate:${first.estimateId}`)!,
  ) as Record<string, unknown>
  const job = f.repo.createJob({ kind: 'learn', storeId: 's', payload: frozen })
  const old = f.repo.updateJob(job.id, {
    expectedRevision: job.revision,
    status: 'failed',
    error: '已完整收包，但语义校验未通过',
    checkpoint: {
      stage: 'validation',
      state: 'received',
      submittedCalls: 4,
      response: '{"passed":false,"issues":["旧资料需校正"]}',
      responseMetadata: { finishReason: 'stop', usage: { inputTokens: 300, outputTokens: 100 } },
      usage: { inputTokens: 900, outputTokens: 250, actualCalls: 4, unknownCalls: 0 },
    },
  })
  // 输入完全一致时只返回旧任务，不能把一次点击变成新的付费循环。
  expect((await f.learner.start('s', f.binding.id, first.estimateId)).jobId).toBe(job.id)
  expect(f.model.complete).not.toHaveBeenCalled()
  revise(
    f,
    f.staticSource,
    JSON.stringify({
      title: '测试门卡',
      description: '仅支持M1型号，需先添加',
      attributes: [],
      skus: [],
    }),
  )
  const next = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(next.inputFingerprint).not.toBe(first.inputFingerprint)
  const started = await f.learner.start('s', f.binding.id, next.estimateId)
  expect(started.jobId).not.toBe(job.id)
  const completed = await settled(f, started.jobId)
  expect(completed.status, completed.error).toBe('succeeded')
  expect(completed.payload.learningProtocolVersion).toBe(frozen.learningProtocolVersion)
  expect(f.repo.getJob(job.id)).toEqual(old)
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})

it.each([
  { state: 'submitted', finishReason: 'stop', response: '{"received":true}' },
  { state: 'ready', finishReason: 'stop', response: '{"received":true}' },
  { state: 'received', finishReason: 'unknown', response: '{"received":true}' },
  { state: 'received', finishReason: 'stop', response: '' },
])('同协议变化不能绕过未知或未收包状态：$state/$finishReason', async (oldState) => {
  const f = setup(normalComplete, false)
  const first = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  const job = f.repo.createJob({
    kind: 'learn',
    storeId: 's',
    payload: JSON.parse(
      f.repo.getMetadata(`product-learning-estimate:${first.estimateId}`)!,
    ) as Record<string, unknown>,
  })
  const old = f.repo.updateJob(job.id, {
    expectedRevision: job.revision,
    status: 'failed',
    error: '保留未知现场',
    checkpoint: {
      stage: 'fusion',
      state: oldState.state,
      response: oldState.response,
      responseMetadata: { finishReason: oldState.finishReason },
      submittedCalls: 1,
    },
  })
  revise(
    f,
    f.staticSource,
    JSON.stringify({
      title: '测试门卡',
      description: '仅支持M1型号，需先添加',
      attributes: [],
      skus: [],
    }),
  )
  const next = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  await expect(f.learner.start('s', f.binding.id, next.estimateId)).rejects.toThrow(
    '已有未结束的学习任务',
  )
  expect(f.repo.getJob(job.id)).toEqual(old)
  expect(f.model.complete).not.toHaveBeenCalled()
})

it('原区域明确声明歧义的字样仅投影待核，缓存原事实保全且融合不肯定误读', async () => {
  const f = setup(async (input) => {
    if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return JSON.stringify({
        facts: [
          { text: '机身正面印有“Ab cD”字样', kind: 'visible', conditions: [], sequence: null },
          { text: '外观为黑色', kind: 'visible', conditions: [], sequence: null },
        ],
        unknowns: ['“Ab cD”存在顺序歧义，无法确认为完整品牌字符串'],
      })
    }
    return normalComplete(input)
  })
  const preview = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)).status,
  ).toBe('succeeded')
  const cached = f.repo.productPacks.imageResults.get(
    imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
  )!
  expect(cached.result.facts[0]!.text).toBe('机身正面印有“Ab cD”字样')
  const draft = f.repo.productPacks.read(f.binding.id).draft!.content
  expect(
    draft.sections.flatMap((section) => section.facts).some((fact) => fact.text.includes('Ab cD')),
  ).toBe(false)
  expect(draft.unknowns.some((text) => text.includes('机身正面印有“Ab cD”字样'))).toBe(true)
  expect(
    draft.sections.flatMap((section) => section.facts).some((fact) => fact.text === '外观为黑色'),
  ).toBe(true)
})

function twoRegionFixture() {
  const canvas = createCanvas(750, 1500)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#415d68'
  ctx.fillRect(0, 0, 750, 610)
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 610, 750, 20)
  ctx.fillStyle = '#7f2627'
  ctx.fillRect(0, 630, 750, 870)
  return canvas.toBuffer('image/png')
}

const acceptanceImage = process.env.LINGTU_LEARNING_ACCEPTANCE_IMAGE
it.each([
  ['合成图', twoRegionFixture],
  ...(acceptanceImage ? [['现场原图', () => readFileSync(acceptanceImage)] as const] : []),
] as const)(
  '750×1500 %s 的独立商品视觉学习按原图顺序合发两片，一次计费并分别保留区域事实',
  async (label, read) => {
    const original = read()
    const wireResult = JSON.stringify({
      regions: [
        { region: 1, facts: [{ text: '上方资料', kind: 'visible' }], unknowns: [] },
        { region: 2, facts: [{ text: '下方资料', kind: 'visible' }], unknowns: [] },
      ],
    })
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 3300, outputTokens: 80 },
      })
      return wireResult
    }, original)
    f.model.vision = () => ({ supported: true, reason: '', maxImages: 4 })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'quick',
      imagesOnly: true,
    })
    expect(preview.stages.image).toBe(1)
    const done = await settled(
      f,
      (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
    )
    expect(done.status).toBe('succeeded')
    expect(done.progress).toEqual({ completed: 1, total: 1 })
    expect(f.model.complete).toHaveBeenCalledTimes(1)
    const messages = f.model.complete.mock.calls[0]![0].messages
    const content = messages[1]!.content
    if (typeof content === 'string') throw Error('实际模型请求未携带图片')
    const wireImages = content.filter((part) => part.type === 'image_url')
    expect(wireImages).toHaveLength(2)
    expect(preview.estimatedTokens).toBe(estimateContextTokens(messages))
    const key = imageUnderstandingCacheKey({
      contentHash: f.asset.sha256,
      modelFingerprint: 'local-model',
    })
    const learned = f.repo.productPacks.imageResults.get(key)!
    expect(learned).toMatchObject({
      viewMode: 'single',
      status: 'complete',
      assetId: f.asset.id,
      usage: { inputTokens: 3300, outputTokens: 80 },
      rawResponse: JSON.stringify([wireResult]),
    })
    expect(learned.result.facts.map((fact) => fact.text)).toEqual(['上方资料', '下方资料'])
    expect(Buffer.from(f.repo.readAsset(f.asset.id)).equals(original)).toBe(true)
    expect(learned.tileAssetIds).toHaveLength(2)
    for (const [i, id] of learned.tileAssetIds!.entries()) {
      expect(
        Buffer.from(wireImages[i]!.image_url.url.split(',')[1]!, 'base64').equals(
          f.repo.readAsset(id),
        ),
      ).toBe(true)
    }
    if (label === '现场原图') {
      const [top, bottom] = wireImages.map(({ image_url }) =>
        Buffer.from(image_url.url.split(',')[1]!, 'base64'),
      )
      expect([top!.readUInt32BE(16), bottom!.readUInt32BE(16)]).toEqual([750, 750])
      expect(Math.abs(top!.readUInt32BE(20) - 620)).toBeLessThanOrEqual(32)
      expect(top!.readUInt32BE(20) + bottom!.readUInt32BE(20)).toBe(1500)
    }
    const repeated = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'quick',
      imagesOnly: true,
    })
    expect(repeated.expectedCalls).toBe(0)
    expect(repeated.imagesReused).toBe(1)
  },
)

it('五个区域按原顺序合发4+1，真实提交起点至少相隔一秒', async () => {
  const started: number[] = []
  const f = setup(async (input) => {
    started.push(Date.now())
    input.onCompletionMetadata?.({ finishReason: 'stop' })
    const content = input.messages[1]!.content
    if (typeof content === 'string' || content[0]?.type !== 'text') throw Error('缺少区域编号')
    const metadata = JSON.parse(content[0].text)
    return JSON.stringify(
      Array.isArray(metadata.regions)
        ? {
            regions: metadata.regions.map((region: number) => ({
              region,
              facts: [],
              unknowns: [],
            })),
          }
        : { facts: [], unknowns: [] },
    )
  }, createCanvas(350, 6200).toBuffer('image/png'))
  f.model.vision = () => ({ supported: true, reason: '', maxImages: 9 })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    imagesOnly: true,
  })
  expect(preview.expectedCalls).toBe(2)
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)).status,
  ).toBe('succeeded')
  expect(started).toHaveLength(2)
  expect(started[1]! - started[0]!).toBeGreaterThanOrEqual(1000)
  const metadata = f.model.complete.mock.calls.map(([input]) => {
    const content = input.messages[1]!.content
    if (typeof content === 'string' || content[0]?.type !== 'text') throw Error('缺少区域')
    return [JSON.parse(content[0].text), content.length - 1]
  })
  expect(metadata).toEqual([
    [{ regions: [1, 2, 3, 4], totalRegions: 5 }, 4],
    [{ region: 5, regions: 5 }, 1],
  ])
})

it('同库向导预检与商品视觉发送共用起点间隔，其他知识库不受影响', async () => {
  const f = setup(normalComplete)
  const clock = learningSubmissionClock(f.repo)
  const other = learningSubmissionClock({})
  clock.pending = 'onboarding'
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    imagesOnly: true,
  })
  const { jobId } = await f.learner.start('s', f.binding.id, preview.estimateId)
  await new Promise((resolve) => setTimeout(resolve, 150))
  expect(f.model.complete).not.toHaveBeenCalled()
  clock.nextAt = Date.now() + 200
  delete clock.pending
  let started = 0
  f.model.complete.mockImplementationOnce(async (input) => {
    started = Date.now()
    return normalComplete(input)
  })
  const earliest = clock.nextAt
  expect((await settled(f, jobId)).status).toBe('succeeded')
  expect(started).toBeGreaterThanOrEqual(earliest)
  expect(clock.nextAt).toBeGreaterThanOrEqual(earliest + 1000)
  expect(other).toEqual({ nextAt: 0 })
})

it('图片数量可合发但PNG编码超过请求限制时，预估与提交都拆批', async () => {
  const canvas = createCanvas(260, 2600)
  const ctx = canvas.getContext('2d')
  const pixels = ctx.createImageData(canvas.width, canvas.height)
  let seed = 13
  for (let i = 0; i < pixels.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    pixels.data[i] = seed >>> 24
    pixels.data[i + 1] = (seed >>> 16) & 255
    pixels.data[i + 2] = (seed >>> 8) & 255
    pixels.data[i + 3] = 255
  }
  ctx.putImageData(pixels, 0, 0)
  const f = setup(normalComplete, canvas.toBuffer('image/png'))
  f.model.vision = () => ({ supported: true, reason: '', maxImages: 4 })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    imagesOnly: true,
  })
  expect(preview.expectedCalls).toBe(2)
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId)).status,
  ).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(2)
  const sizes = f.model.complete.mock.calls.map(([input]) =>
    Buffer.byteLength(JSON.stringify(input.messages)),
  )
  expect(sizes.every((size) => size <= LEARNING_BODY_BYTES)).toBe(true)
  expect(sizes[0]! + sizes[1]!).toBeGreaterThan(LEARNING_BODY_BYTES + 32768)
})

it('已返回的图片独立conditions原文组入缓存正文，保原响应且已收包恢复不重复计费', async () => {
  const response = JSON.stringify({
    facts: [
      {
        text: '适用产品包括：合成门锁型号',
        kind: 'visible',
        conditions: ['具备 NFC 功能'],
        sequence: null,
      },
    ],
    unknowns: [],
  })
  const f = setup(async (input) => {
    input.onCompletionMetadata?.({ finishReason: 'stop' })
    return response
  })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    imagesOnly: true,
  })
  const originalPut = f.repo.productPacks.imageResults.put
  const failingPut = vi
    .spyOn(f.repo.productPacks.imageResults, 'put')
    .mockImplementationOnce(() => {
      throw Error('合成缓存写入失败')
    })
  const created = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
  const failed = await settled(f, created)
  expect(failed).toMatchObject({
    status: 'failed',
    checkpoint: { state: 'received', response, submittedCalls: 1 },
  })
  failingPut.mockImplementation(originalPut)
  // 已付费收包的恢复无需再次通过当前模型的图片能力。
  f.model.vision = () => ({ supported: false, reason: '能力已变化', maxImages: 0 })
  f.learner.resume('s', created)
  expect((await settled(f, created)).status).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  const cached = f.repo.productPacks.imageResults.get(
    imageUnderstandingCacheKey({ contentHash: f.asset.sha256, modelFingerprint: 'local-model' }),
  )!
  expect(cached.rawResponse).toBe(JSON.stringify([response]))
  expect(cached.result.facts[0]!.text).toBe('适用产品包括：合成门锁型号；条件：具备 NFC 功能')
  expect(cached.result.facts[0]!.anchors).toContain('具备 NFC 功能')
})

it('已确认两片合发后模型能力减少，停止提交并要求重新估算', async () => {
  const f = setup(normalComplete, createCanvas(750, 1500).toBuffer('image/png'))
  f.model.vision = () => ({ supported: true, reason: '', maxImages: 3 })
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    imagesOnly: true,
  })
  f.model.vision = () => ({ supported: true, reason: '', maxImages: 1 })
  const done = await settled(
    f,
    (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
  )
  expect(done.status).toBe('failed')
  expect(done.error).toContain('图片数量能力')
  expect(f.model.complete).not.toHaveBeenCalled()
  const single = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    imagesOnly: true,
  })
  expect(single.expectedCalls).toBe(2)
  expect(single.estimateId).not.toBe(preview.estimateId)
})

it('已完整处理待人工及已收包失败建议不锁死新学习，旧任务保留且未知提交仍阻断', async () => {
  const f = setup(async (input) => {
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      return '{"passed":false,"issues":["需人工确认"]}'
    }
    return normalComplete(input)
  })
  const priorEstimate = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    collectQuestions: true,
    unlimitedCalls: true,
    autoRetry: true,
  })
  const parent = await settled(
    f,
    (await f.learner.start('s', f.binding.id, priorEstimate.estimateId)).jobId,
  )
  expect(parent).toMatchObject({ status: 'paused', checkpoint: { stage: 'human', state: 'ready' } })
  const failed = f.repo.createJob({
    kind: 'learn',
    storeId: 's',
    payload: {
      ...parent.payload,
      automaticFill: { parentJobId: parent.id },
    },
  })
  f.repo.updateJob(failed.id, {
    expectedRevision: failed.revision,
    status: 'failed',
    error: '旧引用失败',
    checkpoint: {
      stage: 'auto-fill',
      state: 'received',
      response: '保留旧接收原文',
      submittedCalls: 2,
    },
  })
  const old = f.repo.getJob(failed.id)
  const nextEstimate = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
    collectQuestions: true,
    unlimitedCalls: true,
    autoRetry: true,
  })
  const next = await settled(
    f,
    (await f.learner.start('s', f.binding.id, nextEstimate.estimateId)).jobId,
  )
  expect(next.id).not.toBe(parent.id)
  expect(next.status).toBe('succeeded')
  expect(f.repo.getJob(parent.id)).toEqual(parent)
  expect(f.repo.getJob(failed.id)).toEqual(old)
  const uncertain = f.repo.createJob({
    kind: 'learn',
    storeId: 's',
    payload: { ...parent.payload },
  })
  f.repo.updateJob(uncertain.id, {
    expectedRevision: uncertain.revision,
    status: 'needs-confirmation',
    checkpoint: { stage: 'image', state: 'submitted', submittedCalls: 1 },
  })
  const blocked = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'high',
    collectQuestions: true,
    unlimitedCalls: true,
    autoRetry: true,
  })
  const calls = f.model.complete.mock.calls.length
  await expect(f.learner.start('s', f.binding.id, blocked.estimateId)).rejects.toThrow(
    '已有未结束的学习任务',
  )
  expect(f.model.complete).toHaveBeenCalledTimes(calls)
  expect(f.repo.getJob(uncertain.id)?.checkpoint.state).toBe('submitted')
}, 30000)

it('当前完整原图缓存重复估算不再raster，plan与发送预算稳定且仅价格库存变更新增模型为零', async () => {
  const f = setup()
  f.model.vision = () => ({ supported: true, reason: '', maxImages: 4 })
  const raster = vi.spyOn(sourceParts, 'imageParts')
  const initial = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(raster).toHaveBeenCalledTimes(1)
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, initial.estimateId)).jobId)).status,
  ).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(2)
  raster.mockClear()
  const first = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  const firstPlan = f.repo.getMetadata(`product-learning-estimate:${first.estimateId}`)
  const second = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(raster).not.toHaveBeenCalled()
  expect(second).toEqual(first)
  expect(f.repo.getMetadata(`product-learning-estimate:${second.estimateId}`)).toBe(firstPlan)
  expect(first.expectedCalls).toBe(0)
  revise(
    f,
    f.staticSource,
    JSON.stringify({
      ...JSON.parse(f.staticSource.text),
      price: '99.00',
      stock: 5,
      capturedAt: 1234,
    }),
  )
  const changed = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(changed.inputFingerprint).toBe(first.inputFingerprint)
  expect(changed.expectedCalls).toBe(0)
  expect(raster).not.toHaveBeenCalled()
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, changed.estimateId)).jobId)).status,
  ).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(2)
})

it('旧同key完整缓存缺派生字段时正常重建，重建后的estimateId与预算和当前算法一致', async () => {
  const f = setup()
  const initial = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, initial.estimateId)).jobId)).status,
  ).toBe('succeeded')
  const baseline = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
  })
  const key = imageUnderstandingCacheKey({
    contentHash: f.asset.sha256,
    modelFingerprint: 'local-model',
  })
  const cached = f.repo.productPacks.imageResults.get(key)!
  f.repo.productPacks.imageResults.put(
    {
      ...cached,
      id: 'legacy-without-derivative-fields',
      tileAssetIds: undefined,
      tileViewAssetIds: undefined,
      viewMode: undefined,
    },
    { replace: true },
  )
  const raster = vi.spyOn(sourceParts, 'imageParts')
  const rebuilt = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(raster).toHaveBeenCalledTimes(1)
  expect(rebuilt).toEqual(baseline)
  expect(rebuilt.expectedCalls).toBe(0)
  expect(f.model.complete).toHaveBeenCalledTimes(2)
})

it('完整缓存派生PNG文件丢失时免费按原SHA重建，原cache及plan和estimateId均保持', async () => {
  const f = setup(normalComplete, createCanvas(1600, 1400).toBuffer('image/png'))
  const initial = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, initial.estimateId)).jobId)).status,
  ).toBe('succeeded')
  const baseline = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'quick',
  })
  const key = imageUnderstandingCacheKey({
    contentHash: f.asset.sha256,
    modelFingerprint: 'local-model',
  })
  const cached = f.repo.productPacks.imageResults.get(key)!
  const original = JSON.stringify(cached)
  const tile = cached.tileAssetIds![0]!
  const bytes = f.repo.readAsset(tile)
  unlinkSync(join(f.directory, 'assets', tile))
  const raster = vi.spyOn(sourceParts, 'imageParts')
  const rebuilt = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(raster).toHaveBeenCalledTimes(1)
  expect(rebuilt).toEqual(baseline)
  expect(Buffer.from(f.repo.readAsset(tile))).toEqual(Buffer.from(bytes))
  expect(JSON.stringify(f.repo.productPacks.imageResults.get(key))).toBe(original)
  expect(readdirSync(join(f.directory, 'assets')).some((name) => name.endsWith('.tmp'))).toBe(false)
  expect(f.model.complete).toHaveBeenCalledTimes(2)
})

it('派生PNG存在但hash损坏时估算拒绝，不覆盖原文件或重发模型', async () => {
  const f = setup(normalComplete, createCanvas(1600, 1400).toBuffer('image/png'))
  const initial = await f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' })
  expect(
    (await settled(f, (await f.learner.start('s', f.binding.id, initial.estimateId)).jobId)).status,
  ).toBe('succeeded')
  const key = imageUnderstandingCacheKey({
    contentHash: f.asset.sha256,
    modelFingerprint: 'local-model',
  })
  const cached = f.repo.productPacks.imageResults.get(key)!
  const tile = cached.tileAssetIds![0]!
  const corrupted = Buffer.from('synthetic-corrupt-png')
  writeFileSync(join(f.directory, 'assets', tile), corrupted)
  const raster = vi.spyOn(sourceParts, 'imageParts')
  await expect(
    f.learner.estimate({ storeId: 's', bindingId: f.binding.id, mode: 'quick' }),
  ).rejects.toThrow('附件校验失败')
  expect(raster).not.toHaveBeenCalled()
  expect(readFileSync(join(f.directory, 'assets', tile))).toEqual(corrupted)
  expect(f.model.complete).toHaveBeenCalledTimes(2)
})

it('新融合wire用精确短编号及唯一事实引用生成覆盖，独立检查和草稿恢复真实来源ID', async () => {
  let wire: { inputFacts: ProductInputFact[]; inputIdProtocol: string } | undefined
  let checked: ProductKnowledgePackage | undefined
  let checkedInputIds: string[] = []
  const f = setup(async (input) => {
    if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT) {
      wire = JSON.parse(String(input.messages[1]!.content)) as NonNullable<typeof wire>
      expect(wire.inputIdProtocol).toBe(PRODUCT_FUSION_WIRE_VERSION)
      expect(wire.inputFacts.every((fact) => /^F\d{3,}$/u.test(fact.id))).toBe(true)
      const candidate = fusion(wire.inputFacts)
      // 模型只声明事实的正向依据；最终反向索引必须逐项从它确定性产生。
      input.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 50, outputTokens: 30 },
      })
      return JSON.stringify({
        ...candidate,
        coverage: candidate.coverage.map(({ factIds: _factIds, ...row }) => row),
      })
    }
    if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        candidate: ProductKnowledgePackage
        inputFacts: ProductInputFact[]
      }
      checked = data.candidate
      checkedInputIds = data.inputFacts.map((fact) => fact.id)
    }
    return normalComplete(input)
  }, false)
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const done = await settled(
    f,
    (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
  )
  expect(done.status, done.error).toBe('succeeded')
  const draft = f.repo.productPacks.read(f.binding.id).draft!
  expect(draft.validation.status).toBe('passed')
  const originalIds = new Set(draft.content.inputs.map((fact) => fact.id))
  expect(new Set(checkedInputIds)).toEqual(originalIds)
  expect(checked!.sections).toEqual(draft.content.sections)
  for (const row of draft.content.coverage) {
    expect(originalIds.has(row.inputFactId)).toBe(true)
    expect(row.factIds).toEqual(
      draft.content.sections.flatMap((section) =>
        section.facts
          .filter((fact) => fact.inputFactIds.includes(row.inputFactId))
          .map((fact) => fact.id),
      ),
    )
  }
  const restored = restoreProductFusionInputReferences(
    wire!,
    createProductFusionAliases(draft.content.inputs),
  ) as typeof wire
  expect(new Set(restored!.inputFacts.map((fact) => fact.id))).toEqual(originalIds)
  expect(f.model.complete).toHaveBeenCalledTimes(2)
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})

it('新wire旧章节SKU结构失败明确重生成只纠正一次，保留旧付费与自动纠正历史', async () => {
  let fusionCalls = 0
  let rejectedResponse = ''
  const f = setup(async (input) => {
    if (input.messages[0]?.content === PRODUCT_FUSION_PROMPT) {
      fusionCalls++
      if (fusionCalls <= 2) {
        input.onCompletionMetadata?.({
          finishReason: 'stop',
          usage: { inputTokens: 50, outputTokens: 30 },
        })
        const payload = JSON.parse(String(input.messages[1]!.content)) as {
          inputFacts: ProductInputFact[]
        }
        const candidate = fusion(payload.inputFacts)
        return JSON.stringify({
          ...candidate,
          sections: candidate.sections.map((section) => ({ ...section, skuIds: [] })),
        })
      }
      const correction = correctionPayload(input.messages)
      expect(correction.diagnostics).toContain('skuIds')
      const manual = JSON.parse(String(input.messages[1]!.content)) as {
        manualRegeneration: { rejectedResponse: string; previousCandidate: unknown }
      }
      expect(manual.manualRegeneration.rejectedResponse).toBe(rejectedResponse)
      expect(manual.manualRegeneration.previousCandidate).toBeNull()
      expect(
        input.messages.some(
          (message) =>
            typeof message.content === 'string' &&
            message.content.includes('尤其禁止sections[].skuIds'),
        ),
      ).toBe(true)
    }
    return normalComplete(input)
  }, false)
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    unlimitedCalls: true,
    autoRetry: true,
  })
  const id = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
  const failed = await settled(f, id)
  expect(failed).toMatchObject({
    status: 'failed',
    checkpoint: { stage: 'fusion', state: 'received', submittedCalls: 2, totalRetries: 1 },
  })
  expect(failed.error).toContain('模型返回JSON不符合结构契约：')
  rejectedResponse = String(failed.checkpoint.response)
  // 模拟已存在于真实旧v9任务的旧错误前缀，原响应/次数不改，仍须识别为这一次明确字段纠正。
  f.repo.updateJob(id, {
    expectedRevision: failed.revision,
    error: failed.error.replace(
      '模型返回JSON不符合结构契约：字面引用投影前wire不符合结构契约：',
      '新融合wire不符合结构契约：',
    ),
  })
  expect(f.repo.getJob(id)!.error).toMatch(/^新融合wire不符合结构契约：/u)
  expect(f.repo.getJob(id)!.checkpoint.response).toBe(rejectedResponse)
  f.learner.retryReceived('s', id)
  const done = await settled(f, id)
  expect(done.status, done.error).toBe('succeeded')
  expect(done.checkpoint).toMatchObject({
    submittedCalls: 4,
    totalRetries: 1,
    manualRegenerations: 1,
    repairs: 0,
  })
  expect(f.model.complete).toHaveBeenCalledTimes(4)
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})

/** 合成像素与模型只验证程序引用归一，不替代真实商品语义验收。 */
it.each([true, false])(
  'v11完整例外反引有原文审计，独立语义通过=%s仍由真实检查结果决定',
  async (passed) => {
    const sourceText = '* 本产品不包含测试配件。'
    const responses: string[] = []
    const f = setup(async (input) => {
      input.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 50, outputTokens: 30 },
      })
      if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT)
        return JSON.stringify({ facts: [{ text: sourceText, kind: 'visible' }], unknowns: [] })
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT)
        return JSON.stringify({
          passed,
          issues: passed ? [] : ['配件范围语义尚需核实'],
          revisitSourceIds: [],
        })
      const { inputFacts } = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
      }
      const candidate = fusion(inputFacts)
      const footnote = inputFacts.find((fact) => fact.text === sourceText)!
      const omitted = candidate.sections[0]!.facts.find((fact) =>
        fact.inputFactIds.includes(footnote.id),
      )!
      const target = candidate.sections[0]!.facts.find((fact) => fact.id !== omitted.id)!
      // 模型已逐字保留例外且显式声明唯一目标，仅漏掉目标事实的一条反向来源引用。
      target.exceptions = ['本产品不包含测试配件']
      candidate.sections[0]!.facts = candidate.sections[0]!.facts.filter(
        (fact) => fact.id !== omitted.id,
      )
      candidate.coverage.find((row) => row.inputFactId === footnote.id)!.factIds = [target.id]
      const response = JSON.stringify(candidate)
      responses.push(response)
      return response
    })
    const preview = await f.learner.estimate({
      storeId: 's',
      bindingId: f.binding.id,
      mode: 'standard',
    })
    const id = (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId
    const job = await settled(f, id)
    expect(job.status, job.error).toBe(passed ? 'succeeded' : 'failed')
    expect(job.checkpoint).toMatchObject({
      submittedCalls: passed ? 3 : 5,
      repairs: passed ? 0 : 1,
      totalRetries: 0,
      independentChecks: passed ? 1 : 2,
    })
    expect(f.model.complete).toHaveBeenCalledTimes(passed ? 3 : 5)
    for (const [index, response] of responses.entries()) {
      const hash = createHash('sha256').update(response).digest('hex')
      const submittedCalls = index === 0 ? 2 : 4
      const audit = JSON.parse(
        f.repo.getMetadata(`product-learning-literal-citations:${id}:0:${submittedCalls}:${hash}`)!,
      ) as {
        rawResponse: string
        responseHash: string
        semanticApproval: boolean
        trace: {
          inputFactId: string
          inputAlias: string
          beforeRefs: string[]
          afterRefs: string[]
        }[]
      }
      expect(audit.rawResponse).toBe(response)
      expect(audit.responseHash).toBe(hash)
      expect(audit.semanticApproval).toBe(false)
      expect(audit.trace).toHaveLength(1)
      const trace = audit.trace[0]!
      expect(trace.afterRefs).toEqual([...trace.beforeRefs, trace.inputAlias])
      expect(response).not.toContain(trace.inputFactId)
      expect(
        JSON.parse(response).sections[0].facts.some((fact: { inputFactIds: string[] }) =>
          fact.inputFactIds.includes(trace.inputAlias),
        ),
      ).toBe(false)
      if (passed) {
        const content = f.repo.productPacks.read(f.binding.id).draft!.content
        expect(content.inputs.find((fact) => fact.id === trace.inputFactId)?.text).toBe(sourceText)
        expect(
          content.sections
            .flatMap((section) => section.facts)
            .filter((fact) => fact.inputFactIds.includes(trace.inputFactId)),
        ).toHaveLength(1)
        expect(
          content.sections
            .flatMap((section) => section.facts)
            .some((fact) => fact.exceptions.includes('本产品不包含测试配件')),
        ).toBe(true)
      }
    }
    if (!passed) expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
    expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
  },
)

it('V4兼容coverage图恢复真实来源，保完整未知且价格库存变化新增调用为零', async () => {
  let actualWire: ReturnType<typeof coverageFusion> | undefined
  let checked: ProductKnowledgePackage | undefined
  const f = setup(
    async (input) => {
      input.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 50, outputTokens: 30 },
      })
      if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT)
        return JSON.stringify({
          facts: [{ text: '仅支持M1型号，厚度2mm', kind: 'visible' }],
          unknowns: ['原图末位型号文字无法辨认'],
        })
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
        checked = JSON.parse(String(input.messages[1]!.content))
          .candidate as ProductKnowledgePackage
        return '{"passed":true,"issues":[],"revisitSourceIds":[]}'
      }
      expect(input.messages[0]?.content).toBe(PRODUCT_FUSION_COVERAGE_PROMPT)
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
        inputIdProtocol: string
        outputSchemaExample: { sections: { facts: Record<string, unknown>[] }[] }
      }
      expect(data.inputIdProtocol).toBe(PRODUCT_FUSION_COVERAGE_WIRE_VERSION)
      expect(
        data.outputSchemaExample.sections
          .flatMap((section) => section.facts)
          .every((fact) => !Object.hasOwn(fact, 'inputFactIds')),
      ).toBe(true)
      actualWire = coverageFusion(data.inputFacts)
      return JSON.stringify(actualWire)
    },
    true,
    true,
  )
  f.learner.dispose()
  // 兼容回归明确冻结V4，模型mock未替换其真实解码、完整性或来源校验。
  const learner = createProductionKnowledgeProductLearning({
    fusionWireVersion: PRODUCT_FUSION_COVERAGE_WIRE_VERSION,
    repository: f.repo,
    model: f.model,
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web' }),
  })
  cleanup.push(() => learner.dispose())
  const preview = await learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const job = await settled(f, (await learner.start('s', f.binding.id, preview.estimateId)).jobId)
  expect(job.status, job.error).toBe('succeeded')
  expect(job.payload.learningProtocolVersion).toBe('product-learning-v13-single-coverage-graph')
  expect(job.payload.fusionWireVersion).toBe(PRODUCT_FUSION_COVERAGE_WIRE_VERSION)
  expect(f.model.complete).toHaveBeenCalledTimes(3)
  expect(
    actualWire!.sections
      .flatMap((section) => section.facts)
      .every((fact) => !Object.hasOwn(fact, 'inputFactIds')),
  ).toBe(true)
  const draft = f.repo.productPacks.read(f.binding.id).draft!
  expect(checked!.sections).toEqual(draft.content.sections)
  expect(draft.content.unknowns.join('\n')).toContain('原图末位型号文字无法辨认')
  expect(draft.content.inputs.some((fact) => fact.text.includes('2mm'))).toBe(true)
  for (const row of draft.content.coverage)
    expect(row.factIds).toEqual(
      draft.content.sections
        .flatMap((section) => section.facts)
        .filter((fact) => fact.inputFactIds.includes(row.inputFactId))
        .map((fact) => fact.id),
    )
  revise(
    f,
    f.staticSource,
    JSON.stringify({
      ...JSON.parse(f.staticSource.text),
      price: '99.00',
      stock: 5,
      capturedAt: 1000,
    }),
  )
  const repeated = await learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(repeated.inputFingerprint).toBe(draft.inputFingerprint)
  expect(repeated.expectedCalls).toBe(0)
  expect(
    (await settled(f, (await learner.start('s', f.binding.id, repeated.estimateId)).jobId)).status,
  ).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(3)
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})

it('新图协议不会将旧双向响应删字段洗成成功，完整原文纠正一次仍错就停', async () => {
  let rejected = ''
  const f = setup(
    async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      expect(input.messages[0]?.content).toBe(PRODUCT_FUSION_COVERAGE_PROMPT)
      const data = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
      }
      if (rejected) {
        const correction = input.messages
          .filter((message) => message.role === 'user')
          .map((message) => JSON.parse(String(message.content)) as Record<string, unknown>)
          .find((value) => value.purpose === 'json-contract-correction')!
        expect(correction.rejectedResponse).toBe(rejected)
        const example = correction.schemaExample as {
          sections: { facts: Record<string, unknown>[] }[]
        }
        expect(
          example.sections
            .flatMap((section) => section.facts)
            .every((fact) => !Object.hasOwn(fact, 'inputFactIds')),
        ).toBe(true)
      }
      rejected = JSON.stringify(fusion(data.inputFacts))
      return rejected
    },
    false,
    true,
  )
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    autoRetry: true,
    unlimitedCalls: true,
  })
  const failed = await settled(
    f,
    (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
  )
  expect(failed.status).toBe('failed')
  expect(failed.error).toContain('inputFactIds')
  expect(failed.checkpoint).toMatchObject({
    state: 'received',
    submittedCalls: 2,
    totalRetries: 1,
    independentChecks: 0,
  })
  expect(failed.checkpoint.response).toBe(rejected)
  expect(f.model.complete).toHaveBeenCalledTimes(2)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
})

it('新coverage图完整但无依据承诺仍被独立检查及唯一修订门阻断', async () => {
  const f = setup(
    async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT)
        return '{"passed":false,"issues":["没有原料证明兼容任意品牌，覆盖图不是语义证据"],"revisitSourceIds":[]}'
      expect(input.messages[0]?.content).toBe(PRODUCT_FUSION_COVERAGE_PROMPT)
      const { inputFacts } = JSON.parse(String(input.messages[1]!.content)) as {
        inputFacts: ProductInputFact[]
      }
      const wire = coverageFusion(inputFacts)
      const unanchored = inputFacts.find((input) => !input.protected && input.anchors.length === 0)!
      expect(unanchored).toBeDefined()
      const targetId = wire.coverage.find((row) => row.inputFactId === unanchored.id)!.factIds[0]!
      wire.sections.flatMap((section) => section.facts).find((fact) => fact.id === targetId)!.text =
        '保证兼容任意品牌'
      return JSON.stringify(wire)
    },
    false,
    true,
  )
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const failed = await settled(
    f,
    (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
  )
  expect(failed.status, failed.error).toBe('failed')
  expect(failed.error).toContain('没有原料证明')
  expect(failed.checkpoint).toMatchObject({ repairs: 1, independentChecks: 2, submittedCalls: 4 })
  expect(f.model.complete).toHaveBeenCalledTimes(4)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})

it('V5生产默认一次融合完整分区，模型不选SKU且未知和重复零调用保持', async () => {
  let sent: ScopedFixturePayload | undefined
  let response: ReturnType<typeof scopedFusion> | undefined
  let checked: ProductKnowledgePackage | undefined
  let checkedLinks:
    | ReturnType<
        (typeof import('../electron/knowledge/product-evidence-links'))['buildProductEvidenceLinks']
      >
    | undefined
  const f = setup(
    async (input) => {
      input.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 50, outputTokens: 30 },
      })
      if (input.messages[0]?.content === IMAGE_UNDERSTANDING_PROMPT)
        return JSON.stringify({
          facts: [{ text: '仅支持M1型号，厚度2mm', kind: 'visible' }],
          unknowns: ['原图末位小字无法辨认'],
        })
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT) {
        const actualMessage = JSON.parse(String(input.messages[1]!.content)) as {
          candidate: ProductKnowledgePackage
          candidateEvidenceLinks: NonNullable<typeof checkedLinks>
        }
        checked = actualMessage.candidate
        checkedLinks = actualMessage.candidateEvidenceLinks
        return '{"passed":true,"issues":[],"revisitSourceIds":[]}'
      }
      expect(input.messages[0]?.content).toBe(PRODUCT_FUSION_SCOPED_PROMPT)
      sent = JSON.parse(String(input.messages[1]!.content)) as ScopedFixturePayload
      expect(sent.inputIdProtocol).toBe(PRODUCT_FUSION_SCOPED_WIRE_VERSION)
      expect(sent.outputContractHints?.conflictScopeValues).toEqual(['facts', 'section', 'package'])
      expect(Object.hasOwn(sent, 'inputFacts')).toBe(false)
      expect(sent.scopedInputs.length).toBeGreaterThan(1)
      response = scopedFusion(sent)
      return JSON.stringify(response)
    },
    true,
    'scoped',
  )
  const latestStatic = addScopedSkuFixture(f, true)
  f.learner.dispose()
  // 直接使用生产构造器，不提供协议覆盖参数，确认真正默认的完整学习路径。
  const learner = createProductionKnowledgeProductLearning({
    repository: f.repo,
    model: f.model,
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web' }),
  })
  cleanup.push(() => learner.dispose())
  const estimate = await learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const job = await settled(f, (await learner.start('s', f.binding.id, estimate.estimateId)).jobId)
  expect(job.status, job.error).toBe('succeeded')
  expect(job.payload.learningProtocolVersion).toBe('product-learning-v14-program-fixed-scope')
  expect(job.payload.fusionWireVersion).toBe(PRODUCT_FUSION_SCOPED_WIRE_VERSION)
  expect(f.model.complete).toHaveBeenCalledTimes(3)
  expect(
    response!.partitions
      .flatMap((partition) => partition.sections.flatMap((section) => section.facts))
      .every((fact) => !Object.hasOwn(fact, 'skuIds') && !Object.hasOwn(fact, 'inputFactIds')),
  ).toBe(true)
  const draft = f.repo.productPacks.read(f.binding.id).draft!
  expect(checked!.sections).toEqual(draft.content.sections)
  // 核对实际发给独立模型的逐事实依据，而非仅检查数据库中保存了正确来源。
  expect(checkedLinks).toMatchObject({ purpose: 'evidence-location-only', semanticApproval: false })
  expect(checkedLinks!.facts).toHaveLength(
    draft.content.sections.flatMap((section) => section.facts).length,
  )
  for (const link of checkedLinks!.facts) {
    const actualFact = draft.content.sections
      .flatMap((section) => section.facts)
      .find((fact) => fact.id === link.factId)!
    expect(link.ordinaryRefs.map((row) => row.inputFactId)).toEqual(actualFact.inputFactIds)
    for (const row of link.ordinaryRefs) {
      const original = draft.content.inputs.find((input) => input.id === row.inputFactId)!
      expect(row.text).toBe(original.text)
      expect(row.evidence).toEqual(original.evidence)
    }
  }
  expect(draft.content.unknowns.join('\n')).toContain('原图末位小字无法辨认')
  expect(new Set(draft.content.coveredSkuIds)).toEqual(new Set(['one', 'two']))
  for (const fact of draft.content.sections.flatMap((section) => section.facts)) {
    const ordinary = fact.inputFactIds
      .map((id) => draft.content.inputs.find((input) => input.id === id)!)
      .filter((input) => !retainedUnknown(input.text))
    expect(ordinary.length).toBeGreaterThan(0)
    for (const input of ordinary) expect(input.skuIds).toEqual(fact.skuIds)
  }
  for (const row of draft.content.coverage)
    expect(row.factIds).toEqual(
      draft.content.sections
        .flatMap((section) => section.facts)
        .filter((fact) => fact.inputFactIds.includes(row.inputFactId))
        .map((fact) => fact.id),
    )
  revise(
    f,
    latestStatic,
    JSON.stringify({
      ...JSON.parse(latestStatic.text),
      price: '99.00',
      stock: 0,
      capturedAt: 1000,
    }),
  )
  const repeated = await learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  expect(repeated.inputFingerprint).toBe(draft.inputFingerprint)
  expect(repeated.expectedCalls).toBe(0)
  expect(
    (await settled(f, (await learner.start('s', f.binding.id, repeated.estimateId)).jobId)).status,
  ).toBe('succeeded')
  expect(f.model.complete).toHaveBeenCalledTimes(3)
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})

it('V5禁止模型返回SKU字段，收到的旧字段不能由程序抹掉伪装成功', async () => {
  let raw = ''
  const f = setup(
    async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      const payload = JSON.parse(String(input.messages[1]!.content)) as ScopedFixturePayload
      const wire = scopedFusion(payload)
      const first = wire.partitions[0]!.sections[0]!.facts[0]!
      raw = JSON.stringify({
        ...wire,
        partitions: wire.partitions.map((partition, index) =>
          index
            ? partition
            : {
                ...partition,
                sections: partition.sections.map((section, sectionIndex) =>
                  sectionIndex
                    ? section
                    : {
                        ...section,
                        facts: [{ ...first, skuIds: ['other-sku'] }, ...section.facts.slice(1)],
                      },
                ),
              },
        ),
      })
      return raw
    },
    false,
    'scoped',
  )
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const failed = await settled(
    f,
    (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
  )
  expect(failed.status).toBe('failed')
  expect(failed.error).toContain('skuIds')
  expect(failed.checkpoint).toMatchObject({
    submittedCalls: 1,
    state: 'received',
    independentChecks: 0,
  })
  expect(failed.checkpoint.response).toBe(raw)
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
})

it('V5跨分区借输入被程序拒绝，不执行独立检查或发布', async () => {
  const f = setup(
    async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      expect(input.messages[0]?.content).toBe(PRODUCT_FUSION_SCOPED_PROMPT)
      const payload = JSON.parse(String(input.messages[1]!.content)) as ScopedFixturePayload
      const wire = scopedFusion(payload)
      expect(wire.partitions.length).toBeGreaterThan(1)
      wire.partitions[0]!.coverage[0]!.inputFactId = payload.scopedInputs[1]!.inputFacts[0]!.id
      return JSON.stringify(wire)
    },
    false,
    'scoped',
  )
  addScopedSkuFixture(f, false)
  const preview = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const failed = await settled(
    f,
    (await f.learner.start('s', f.binding.id, preview.estimateId)).jobId,
  )
  expect(failed.status).toBe('failed')
  expect(failed.checkpoint).toMatchObject({
    submittedCalls: 1,
    state: 'received',
    independentChecks: 0,
  })
  expect(f.model.complete).toHaveBeenCalledTimes(1)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
})

it('V5程序固定范围仍不能让无依据承诺绕过真实独立语义结果', async () => {
  const f = setup(
    async (input) => {
      input.onCompletionMetadata?.({ finishReason: 'stop' })
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT)
        return '{"passed":false,"issues":["没有原料证明兼容任意品牌"],"revisitSourceIds":[]}'
      const payload = JSON.parse(String(input.messages[1]!.content)) as ScopedFixturePayload
      const wire = scopedFusion(payload)
      const source = payload.scopedInputs
        .flatMap((partition) =>
          partition.inputFacts.map((fact) => ({ partitionId: partition.id, fact })),
        )
        .find((item) => !item.fact.protected && item.fact.anchors.length === 0)!
      const target = wire.partitions.find((partition) => partition.id === source.partitionId)!
      const factId = target.coverage.find((row) => row.inputFactId === source.fact.id)!.factIds[0]!
      target.sections.flatMap((section) => section.facts).find((fact) => fact.id === factId)!.text =
        '保证兼容任意品牌'
      return JSON.stringify(wire)
    },
    false,
    'scoped',
  )
  const estimate = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
  })
  const failed = await settled(
    f,
    (await f.learner.start('s', f.binding.id, estimate.estimateId)).jobId,
  )
  expect(failed.status, failed.error).toBe('failed')
  expect(failed.error).toContain('没有原料证明')
  expect(failed.checkpoint).toMatchObject({ repairs: 1, independentChecks: 2, submittedCalls: 4 })
  expect(f.model.complete).toHaveBeenCalledTimes(4)
  expect(f.repo.productPacks.read(f.binding.id).draft).toBeNull()
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})

it('V5冲突scope错误按真实枚举纠正一次，原文保留且更正后缓存可完整备份', async () => {
  let attempts = 0
  let rejected = ''
  const f = setup(
    async (input) => {
      input.onCompletionMetadata?.({
        finishReason: 'stop',
        usage: { inputTokens: 50, outputTokens: 30 },
      })
      if (input.messages[0]?.content === PRODUCT_CHECK_PROMPT)
        return '{"passed":true,"issues":[],"revisitSourceIds":[]}'
      const payload = JSON.parse(String(input.messages[1]!.content)) as ScopedFixturePayload
      expect(payload.outputContractHints?.conflictScopeValues).toEqual([
        'facts',
        'section',
        'package',
      ])
      const wire = scopedFusion(payload)
      if (++attempts === 1) {
        // 这是观察到的格式负例；合成事实没有矛盾，第二返必须移除该错误冲突而非造一条结论。
        rejected = JSON.stringify({
          ...wire,
          conflicts: [
            {
              id: 'bad',
              scope: 'sku',
              factIds: [
                `${wire.partitions[0]!.id}/${wire.partitions[0]!.sections[0]!.facts[0]!.id}`,
              ],
              sectionIds: [],
              skuIds: [],
              reason: '仅触发scope枚举契约',
            },
          ],
        })
        return rejected
      }
      const correction = input.messages
        .filter((message) => message.role === 'user')
        .map((message) => JSON.parse(String(message.content)) as Record<string, unknown>)
        .find((value) => value.purpose === 'json-contract-correction')!
      expect(correction.rejectedResponse).toBe(rejected)
      expect(String(correction.diagnostics)).toContain('scope')
      expect(
        JSON.stringify(input.messages.filter((message) => message.role === 'system')),
      ).toContain('package')
      return JSON.stringify(wire)
    },
    false,
    'scoped',
  )
  const estimate = await f.learner.estimate({
    storeId: 's',
    bindingId: f.binding.id,
    mode: 'standard',
    autoRetry: true,
    unlimitedCalls: true,
  })
  const job = await settled(
    f,
    (await f.learner.start('s', f.binding.id, estimate.estimateId)).jobId,
  )
  expect(job.status, job.error).toBe('succeeded')
  expect(job.checkpoint).toMatchObject({ submittedCalls: 3, totalRetries: 1, independentChecks: 1 })
  expect(f.model.complete).toHaveBeenCalledTimes(3)
  const archived = JSON.parse(
    f.repo.getMetadata(`product-learning-rejected:${job.id}:automatic:1`)!,
  ) as { response: string }
  expect(archived.response).toBe(rejected)
  const backup = f.repo.createBackup(f.directory)
  expect(inspectKnowledgeBackup(backup.directory).version).toBe(2)
  expect(f.repo.productPacks.read(f.binding.id).published).toBeNull()
})
