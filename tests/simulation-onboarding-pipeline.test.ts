// @vitest-environment node
import { coreTempRoot } from './helpers/core-temp'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { createKnowledgeSourcePipeline } from '../electron/knowledge/source-pipeline'
import {
  createDeveloperOnboarding,
  DEVELOPER_ONBOARDING_PLATFORMS,
} from '../electron/developer-debug/onboarding'
import type { KnowledgeJob } from '../src/shared/contracts/knowledge'
import type { KnowledgePipelineResults } from '../src/shared/contracts/knowledge-pipeline'

const cleanup: (() => void)[] = []
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((run) => run()),
)

function fixture(withSimulation = true) {
  const directory = mkdtempSync(join(coreTempRoot(), 'simulation-onboarding-'))
  const exports = mkdtempSync(join(coreTempRoot(), 'simulation-onboarding-exports-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  cleanup.push(() => rmSync(exports, { recursive: true, force: true }))
  const repository = createKnowledgeRepository({ directory, workspaceId: 'w' })
  cleanup.push(() => repository.dispose())
  const stores = new Map<string, { id: string; platform: string; storeName: string }>()
  let sequence = 0
  const onboarding = createDeveloperOnboarding({
    directory,
    repository,
    exportDirectory: exports,
    assertActive() {},
    getStore: (id) => stores.get(id),
    createStore: async (storeName) => {
      const id = `sim-store-${++sequence}`
      stores.set(id, { id, platform: 'sim-local', storeName })
      return id
    },
    changed() {},
  })
  const chooseFiles = vi.fn(async () => {
    throw Error('模拟样例不应打开本地文件选择')
  })
  const complete = vi.fn(async () => {
    throw Error('模拟样例不应调用模型')
  })
  const source = createKnowledgeSourcePipeline({
    repository,
    model: {
      complete,
      vision: () => ({ supported: false, reason: '', maxImages: 0 }),
      identity: () => 'simulation-test',
      minimumIntervalMs: () => 0,
    },
    assertStore: (storeId) => {
      if (!stores.has(storeId)) throw Error('店铺不存在或已移除')
    },
    assertActive() {},
    changed() {},
    chooseFiles,
    chats: () => [],
    ...(withSimulation
      ? { simulationSources: (storeId: string) => onboarding.sources(storeId) }
      : {}),
  })
  cleanup.push(() => source.dispose())
  return { repository, stores, onboarding, chooseFiles, complete, source, exports }
}

async function waitJob(repository: ReturnType<typeof createKnowledgeRepository>, jobId: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const job = repository.getJob(jobId)
    if (job && !['queued', 'running'].includes(job.status)) return job
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw Error('导入任务等待超时')
}

type SourcePipeline = ReturnType<typeof createKnowledgeSourcePipeline>
const simulationSources = async (source: SourcePipeline, storeId: string) =>
  (await source.request({
    action: 'simulation-sources',
    storeId,
  })) as KnowledgePipelineResults['simulation-sources']
const previewImport = async (source: SourcePipeline, storeId: string, sourceIds: string[]) =>
  (await source.request({
    action: 'preview-import',
    storeId,
    sourceIds,
  })) as KnowledgePipelineResults['preview-import']
const startImport = async (
  source: SourcePipeline,
  storeId: string,
  sourceIds: string[],
  estimateId: string,
) =>
  (await source.request({
    action: 'start',
    kind: 'import',
    storeId,
    sourceIds,
    estimateId,
  })) as KnowledgePipelineResults['start']

it.each(DEVELOPER_ONBOARDING_PLATFORMS.map((row) => row.id))(
  '%s 模拟店开始读取固定样例、预览导入、重试去重并导出 JSON/CSV',
  async (platformId) => {
    const { repository, onboarding, chooseFiles, complete, source } = fixture()
    const created = await onboarding.create(platformId, 'normal')
    expect(repository.listEntries({ storeId: created.storeId }).total).toBe(0)

    const sample = await simulationSources(source, created.storeId)
    expect(sample).toMatchObject({ platform: platformId, fixture: 'normal', files: 1 })
    expect(sample.sourceIds).toHaveLength(1)
    expect(chooseFiles).not.toHaveBeenCalled()
    expect(complete).not.toHaveBeenCalled()

    const preview = await previewImport(source, created.storeId, sample.sourceIds)
    expect(preview.parts).toBeGreaterThan(0)
    expect(preview.rows.some((row) => row.target.includes('SIM-CUP-001'))).toBe(true)

    const started = await startImport(source, created.storeId, sample.sourceIds, preview.previewId)
    const job = await waitJob(repository, started.jobId)
    expect(job.status).toBe('succeeded')
    const count = repository.listEntries({ storeId: created.storeId }).total
    expect(count).toBe(preview.parts)
    expect(
      repository
        .rows<{ storeId: string; approved: unknown }>('entries')
        .filter((entry) => entry.storeId === created.storeId)
        .every((entry) => entry.approved === null),
    ).toBe(true)

    // 重试复用同一原始文件和固定商品绑定；预览标记重复，导入只跳过而不新增条目。
    const again = await simulationSources(source, created.storeId)
    expect(again.sourceIds).toEqual(sample.sourceIds)
    const retriedPreview = await previewImport(source, created.storeId, again.sourceIds)
    expect(retriedPreview.duplicates).toBeGreaterThan(0)
    const retried = await startImport(
      source,
      created.storeId,
      again.sourceIds,
      retriedPreview.previewId,
    )
    const retriedJob: KnowledgeJob = await waitJob(repository, retried.jobId)
    expect(retriedJob.status).toBe('succeeded')
    expect(retriedJob.checkpoint.skipped).toBe(retriedPreview.parts)
    expect(repository.listEntries({ storeId: created.storeId }).total).toBe(count)

    const json = onboarding.export(created.storeId, 'json')
    const csv = onboarding.export(created.storeId, 'csv')
    expect(json.bytes).toBeGreaterThan(0)
    expect(csv.bytes).toBeGreaterThan(0)
    const exported = JSON.parse(readFileSync(json.file, 'utf8')) as {
      entries: { question: string }[]
    }[]
    const questions = exported.flatMap((pack) => pack.entries.map((entry) => entry.question))
    expect(questions).toContain('这个杯子可以放微波炉吗？')
    expect(readFileSync(csv.file, 'utf8')).toContain('这个杯子可以放微波炉吗？')
  },
)

it('四平台模拟店各自隔离，未导入的店铺导出为空', async () => {
  const { repository, onboarding, source } = fixture()
  const created = []
  for (const platformId of DEVELOPER_ONBOARDING_PLATFORMS.map((row) => row.id))
    created.push(await onboarding.create(platformId, 'normal'))
  for (const [index, row] of created.entries()) {
    expect(repository.listEntries({ storeId: row.storeId }).total).toBe(0)
    const sample = await simulationSources(source, row.storeId)
    const preview = await previewImport(source, row.storeId, sample.sourceIds)
    const started = await startImport(source, row.storeId, sample.sourceIds, preview.previewId)
    expect((await waitJob(repository, started.jobId)).status).toBe('succeeded')
    for (const other of created.slice(index + 1))
      expect(repository.listEntries({ storeId: other.storeId }).total).toBe(0)
  }
  for (const row of created) expect(onboarding.export(row.storeId, 'json').count).toBeGreaterThan(0)
})

it('真实店铺、未登记 sim-local 和未启用源码模拟分支都明确拒绝且不打开文件选择', async () => {
  const { stores, onboarding, chooseFiles, source } = fixture()
  stores.set('real', { id: 'real', platform: 'pdd-web', storeName: '真实店铺' })
  stores.set('unregistered', { id: 'unregistered', platform: 'sim-local', storeName: '模拟店' })
  expect(() => onboarding.sources('real')).toThrow('真实店铺')
  expect(() => onboarding.sources('unregistered')).toThrow('不是 onboarding 创建')
  await expect(source.request({ action: 'simulation-sources', storeId: 'real' })).rejects.toThrow(
    '真实店铺',
  )
  await expect(
    source.request({ action: 'simulation-sources', storeId: 'unregistered' }),
  ).rejects.toThrow('不是 onboarding 创建')
  expect(chooseFiles).not.toHaveBeenCalled()

  const packaged = fixture(false)
  packaged.stores.set('sim', { id: 'sim', platform: 'sim-local', storeName: '模拟店' })
  await expect(
    packaged.source.request({ action: 'simulation-sources', storeId: 'sim' }),
  ).rejects.toThrow('源码')
  expect(packaged.chooseFiles).not.toHaveBeenCalled()
})

it('模拟样例来源绑定本店，不能预览到另一店铺', async () => {
  const { onboarding, source, repository } = fixture()
  const first = await onboarding.create('xianyu', 'normal')
  const second = await onboarding.create('xianyu', 'normal')
  const sample = await simulationSources(source, first.storeId)
  await expect(
    source.request({
      action: 'preview-import',
      storeId: second.storeId,
      sourceIds: sample.sourceIds,
    }),
  ).rejects.toThrow('不是当前店铺登记的原始文件')
  expect(repository.listEntries({ storeId: second.storeId }).total).toBe(0)
})
