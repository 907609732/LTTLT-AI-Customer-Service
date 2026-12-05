// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createKnowledgeImporter } from '../electron/knowledge/imports'
import { createKnowledgeLearner } from '../electron/knowledge/learning'
import { createKnowledgeRepository } from '../electron/knowledge/repository'

const storeId = 'shop-a'
let directory: string
let repo: ReturnType<typeof createKnowledgeRepository>
let importer: ReturnType<typeof createKnowledgeImporter>
let learner: ReturnType<typeof createKnowledgeLearner> | undefined

function open() {
  repo = createKnowledgeRepository({ directory, workspaceId: 'import-learning-fixture' })
  importer = createKnowledgeImporter({ repository: repo, assertActive() {}, changed() {} })
}

beforeEach(() => {
  mkdirSync('.local/test', { recursive: true })
  directory = mkdtempSync(join('.local', 'test', 'import-learning-'))
  open()
})
afterEach(() => {
  learner?.dispose()
  learner = undefined
  importer.dispose()
  repo.dispose()
  rmSync(directory, { recursive: true, force: true })
})

async function expectStatus(id: string, status: string) {
  await vi.waitFor(() => expect(repo.getJob(id)?.status).toBe(status), { timeout: 4000 })
  return repo.getJob(id)!
}

it('商品导入重复行只落一次，第二行失败后重开继续，首行来源与版本保留', async () => {
  const ids = importer.registerFiles(storeId, [
    {
      name: 'products.csv',
      bytes: Buffer.from('productId,title,description\n1,衬衫,纯棉\n2,裤子,蓝色\n1,衬衫,纯棉'),
    },
  ])
  const preview = await importer.preview(storeId, ids, [])
  expect(preview.duplicates).toBe(1)
  expect(repo.listBindings()).toEqual([])
  const saveBinding = repo.bindProduct.bind(repo)
  vi.spyOn(repo, 'bindProduct').mockImplementation((input) => {
    if (input.productId === '2') throw Error('模拟第二行写入失败')
    return saveBinding(input)
  })

  const { jobId } = importer.apply(preview.previewId, storeId)
  const failed = await expectStatus(jobId, 'failed')
  expect(failed.progress).toEqual({ completed: 1, total: 3 })
  expect(failed.error).toContain('第二行写入失败')
  const [firstBinding] = repo.listBindings()
  const [firstSource] = repo.listSources({ bindingId: firstBinding!.id })
  expect(firstBinding?.productId).toBe('1')
  expect(firstSource?.text).toContain('纯棉')

  importer.dispose()
  repo.dispose()
  open()
  importer.resume(storeId, jobId)
  const succeeded = await expectStatus(jobId, 'succeeded')
  expect(succeeded.checkpoint).toMatchObject({ completed: 2, skipped: 1 })
  expect(
    repo
      .listBindings()
      .map((binding) => [binding.storeId, binding.productId])
      .sort(),
  ).toEqual([
    [storeId, '1'],
    [storeId, '2'],
  ])
  expect(repo.listSources({ bindingId: firstBinding!.id })).toEqual([firstSource])
  expect((await importer.preview(storeId, ids, [])).duplicates).toBe(3)
})

it('模型请求无回执时禁止普通继续，显式重试一次且产物审核前不可引用', async () => {
  const canonical = repo.saveCanonical({ title: '衬衫' })
  const binding = repo.bindProduct({ canonicalId: canonical.id, storeId, productId: '1' })
  const source = repo.saveSource({
    storeId,
    bindingId: binding.id,
    kind: 'document',
    label: '资料',
    text: '纯棉',
  })
  const complete = vi
    .fn(async () =>
      JSON.stringify({
        candidates: [
          {
            question: '面料是什么？',
            answer: '纯棉',
            evidence: '纯棉',
            sourceId: source.id,
            field: 'fact',
          },
        ],
      }),
    )
    .mockRejectedValueOnce(Error('模拟请求提交后断网'))
  learner = createKnowledgeLearner({
    repository: repo,
    assertActive() {},
    changed() {},
    model: {
      complete,
      vision: () => ({ supported: false, maxImages: 0, reason: '' }),
      minimumIntervalMs: () => 0,
    },
  })
  const estimate = await learner.estimate(storeId, [binding.id], [source.id])
  const { jobId } = await learner.start(storeId, [binding.id], [source.id], estimate.estimateId)
  expect((await expectStatus(jobId, 'needs-confirmation')).checkpoint.state).toBe('submitted')
  await expect(learner.resume(storeId, jobId)).rejects.toThrow('不确定')
  expect(complete).toHaveBeenCalledTimes(1)
  await learner.resolveUncertain(storeId, jobId, 'retry')
  await expectStatus(jobId, 'succeeded')
  expect(complete).toHaveBeenCalledTimes(2)
  expect(repo.listEntries({ storeId }).items).toMatchObject([
    { draft: { answer: '纯棉' }, approved: null },
  ])
  expect(
    repo.resolveKnowledge({ storeId, productId: '1', query: '面料是什么？' }).citations,
  ).toEqual([])
})
