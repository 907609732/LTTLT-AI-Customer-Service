// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import { createKnowledgeProductLearning } from '../electron/knowledge/product-learning'
import { PRODUCT_FUSION_LITERAL_GROUPS_VERSION } from '../electron/knowledge/product-fusion-groups'
import { productKnowledgeHash } from '../electron/knowledge/product-pack'
import { productLearningJobView } from '../electron/knowledge/product-learning-view'
import {
  productKnowledgePackageSchema,
  type ProductInputFact,
} from '../src/shared/contracts/product-knowledge'
import type { KnowledgeJob } from '../src/shared/contracts/knowledge'

const cleanup: Array<() => void> = []
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((work) => work())
  vi.restoreAllMocks()
})

/** 真实临时仓储和正常estimate/start复用分支；完成器一旦被调用就失败，不伪造模型通过。 */
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'reuse-progress-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'w' })
  cleanup.push(() => repo.dispose())
  const canonical = repo.saveCanonical({ title: '隔离复用样品' })
  const binding = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 's',
    productId: 'p',
    title: canonical.title,
  })
  const source = repo.saveSource({
    storeId: 's',
    bindingId: binding.id,
    kind: 'platform',
    label: '平台静态资料',
    text: JSON.stringify({
      title: canonical.title,
      description: '仅支持M1型号',
      attributes: [],
      skus: [],
    }),
  })
  const complete = vi.fn(async () => {
    throw Error('0调用复用不得请求模型')
  })
  const learner = createKnowledgeProductLearning({
    // 此夹具验证既有包的0调用复用，显式保留原V3/V12指纹而非模拟新coverage图模型。
    fusionWireVersion: PRODUCT_FUSION_LITERAL_GROUPS_VERSION,
    repository: repo,
    model: {
      complete,
      identity: () => 'mock-local',
      modelMode: () => 'local',
      vision: () => ({ supported: false, reason: '', maxImages: 0 }),
    },
    assertActive() {},
    changed() {},
    getStore: () => ({ id: 's', platform: 'pdd-web' }),
  })
  cleanup.push(() => learner.dispose())
  const estimated = await learner.estimate({
    storeId: 's',
    bindingId: binding.id,
    mode: 'standard',
  })
  const plan = JSON.parse(
    repo.getMetadata(`product-learning-estimate:${estimated.estimateId}`)!,
  ) as { inputs: ProductInputFact[] }
  const content = productKnowledgePackageSchema.parse({
    schemaVersion: 1,
    title: canonical.title,
    coveredSkuIds: [],
    inputs: plan.inputs,
    sections: [
      {
        id: 's',
        title: '合成程序资料',
        facts: plan.inputs.map((input, index) => ({
          id: `f${index}`,
          text: input.text,
          skuIds: input.skuIds,
          inputFactIds: [input.id],
          protected: input.protected,
          conditions: input.conditions ?? [],
          exceptions: input.exceptions ?? [],
          steps: input.steps ?? [],
        })),
      },
    ],
    coverage: plan.inputs.map((input, index) => ({
      inputFactId: input.id,
      disposition: 'used',
      factIds: [`f${index}`],
    })),
  })
  const draft = repo.productPacks.saveDraft({
    bindingId: binding.id,
    expectedRevision: 0,
    inputFingerprint: estimated.inputFingerprint,
    content,
    validation: {
      status: 'passed',
      strategy: 'standard',
      errors: [],
      independentChecks: 3,
      repairs: 0,
      imageRevisits: 0,
      checkedContentHash: productKnowledgeHash(content),
      checkedInputFingerprint: estimated.inputFingerprint,
    },
  })
  const reused = await learner.estimate({ storeId: 's', bindingId: binding.id, mode: 'standard' })
  expect(reused).toMatchObject({ cachedResult: true, expectedCalls: 0, maxCalls: 0 })
  const { jobId } = await learner.start('s', binding.id, reused.estimateId)
  let job = repo.getJob(jobId)!
  for (let count = 0; ['queued', 'running'].includes(job.status) && count < 100; count++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    job = repo.getJob(jobId)!
  }
  expect(job.status, job.error).toBe('succeeded')
  expect(complete).not.toHaveBeenCalled()
  return { repo, job, draft, source, binding, complete }
}

it('正常start的零调用复用只读DTO标真实版本，绝不回填旧批次/校验次数或改仓储', async () => {
  const { repo, job, draft } = await fixture()
  const before = JSON.stringify(repo.getJob(job.id)),
    revision = repo.revision
  const view = productLearningJobView(repo, job)
  expect(view.productLearningProgress?.reusedVersion).toEqual({
    id: draft.id,
    phase: 'draft',
    strategy: 'standard',
    independentChecks: 3,
  })
  expect(view.productLearningProgress?.fusion.completed).toBe(0)
  expect(view.productLearningProgress?.validation).toMatchObject({ completed: 0, passedBatches: 0 })
  expect(view.productLearningProgress?.submittedCalls).toBe(0)
  expect(view.productLearningProgress?.review.status).toBe('pending-review')
  expect(repo.revision).toBe(revision)
  expect(JSON.stringify(repo.getJob(job.id))).toBe(before)
  expect(repo.getJob(job.id)?.checkpoint).toMatchObject({
    batches: [],
    batchIndex: 0,
    independentChecks: 0,
    submittedCalls: 0,
  })
})

it('payload假声明、draft不匹配、错误指纹及曾提交任务都不能显示复用成功', async () => {
  const { repo, job } = await fixture()
  const invalid: KnowledgeJob[] = [
    { ...job, checkpoint: { ...job.checkpoint, draftId: 'wrong' } },
    {
      ...job,
      payload: { ...job.payload, reusedVersionId: 'missing-version' },
      checkpoint: { ...job.checkpoint, draftId: 'missing-version' },
    },
    { ...job, payload: { ...job.payload, inputFingerprint: 'different-inputs' } },
    { ...job, checkpoint: { ...job.checkpoint, submittedCalls: 1 } },
    { ...job, checkpoint: { ...job.checkpoint, usage: { actualCalls: 0, unknownCalls: 1 } } },
    { ...job, payload: { ...job.payload, force: true } },
  ]
  for (const value of invalid) {
    const progress = productLearningJobView(repo, value).productLearningProgress!
    expect(progress.reusedVersion).toBeUndefined()
    expect(progress.review.status).toBe('not-ready')
    expect(progress.validation.status).toBe('blocked')
  }
})

it('真实来源变化或版本校验hash损坏时撤掉复用标记，不用任务成功状态掩盖失效', async () => {
  const { repo, job, binding, source } = await fixture()
  const originalRead = repo.productPacks.read(binding.id)
  const spy = vi.spyOn(repo.productPacks, 'read').mockReturnValue({
    ...originalRead,
    draft: { ...originalRead.draft!, contentHash: 'invalid-hash' },
  })
  expect(productLearningJobView(repo, job).productLearningProgress?.reusedVersion).toBeUndefined()
  spy.mockRestore()
  repo.saveSource({
    id: source.id,
    expectedRevision: source.revision,
    storeId: source.storeId,
    bindingId: source.bindingId,
    kind: source.kind,
    label: source.label,
    text: JSON.stringify({ title: '来源已变', description: '不支持M1', skus: [] }),
  })
  const revision = repo.revision
  const progress = productLearningJobView(repo, job).productLearningProgress!
  expect(progress.reusedVersion).toBeUndefined()
  expect(progress.review.status).toBe('not-ready')
  expect(repo.revision).toBe(revision)
})
