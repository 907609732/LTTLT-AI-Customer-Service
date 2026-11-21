// @vitest-environment node
import fs from 'node:fs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import {
  createDeveloperOnboarding,
  DEVELOPER_ONBOARDING_FIXTURES,
} from '../electron/developer-debug/onboarding'

const cleanup: (() => void)[] = []
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((run) => run()),
)

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'developer-onboarding-'))
  const exports = mkdtempSync(join(tmpdir(), 'developer-onboarding-exports-'))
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
  return { onboarding, stores, exports, repository }
}

it('列出固定平台与样例，并拒绝未知参数和未登记的模拟店', async () => {
  const { onboarding, stores } = fixture()
  const list = onboarding.list()
  expect(list.platforms.map((row) => row.id)).toEqual([
    'pdd-web',
    'xianyu',
    'doudian-web',
    'kuaishou',
  ])
  expect(list.fixtures.map((row) => row.id)).toEqual(['normal', 'multi-sku', 'edge'])
  await expect(onboarding.create('taobao', 'normal')).rejects.toThrow('不支持的模拟平台')
  await expect(onboarding.create('pdd-web', 'missing')).rejects.toThrow('不支持的样例')
  stores.set('real', { id: 'real', platform: 'pdd-web', storeName: '真实店铺' })
  await expect(onboarding.seed('real')).rejects.toThrow('真实店铺')
  expect(() => onboarding.verify('real')).toThrow('真实店铺')
  expect(() => onboarding.export('real', 'json')).toThrow('真实店铺')
  stores.set('unregistered', { id: 'unregistered', platform: 'sim-local', storeName: '模拟店' })
  await expect(onboarding.seed('unregistered')).rejects.toThrow('不是 onboarding 创建')
})

it('3 套样例写入后导出真实临时文件，且按店隔离', async () => {
  const { onboarding, exports } = fixture()
  const created = []
  for (const [index, sample] of DEVELOPER_ONBOARDING_FIXTURES.entries()) {
    const platform = ['pdd-web', 'xianyu', 'doudian-web'][index]!
    const row = await onboarding.create(platform, sample.id)
    await onboarding.seed(row.storeId)
    created.push(row)
  }
  expect(created.every((row) => row.storeName.includes('模拟验收'))).toBe(true)
  const files: string[] = []
  const questions = new Map<string, string[]>()
  for (const row of created) {
    const result = onboarding.export(row.storeId, 'json')
    expect(fs.existsSync(result.file)).toBe(true)
    expect(result.bytes).toBeGreaterThan(0)
    const content = JSON.parse(readFileSync(result.file, 'utf8')) as {
      entries: { question: string }[]
    }[]
    const rows = content.flatMap((pack) => pack.entries.map((entry) => entry.question))
    questions.set(row.fixture, rows)
    expect(rows.length).toBeGreaterThan(0)
    files.push(result.file)
  }
  expect(new Set(files).size).toBe(3)
  expect(questions.get('normal')).toContain('这个杯子可以放微波炉吗？')
  expect(questions.get('multi-sku')).toContain('黑色 M 码还有货吗？')
  expect(questions.get('edge')).toContain('=发货时间？')
  expect(questions.get('normal')).not.toContain('黑色 M 码还有货吗？')
  expect(questions.get('multi-sku')).not.toContain('这个杯子可以放微波炉吗？')
  expect(new Set(files).size).toBe(3)
  expect(exports).toContain('developer-onboarding-exports-')
  const edge = onboarding.verify(created[2]!.storeId)
  expect(edge.ok).toBe(true)
  expect(edge.count).toBeGreaterThanOrEqual(edge.expected)
})

it('CSV 导出保留特殊字符并转义公式前缀', async () => {
  const { onboarding } = fixture()
  const row = await onboarding.create('kuaishou', 'edge')
  await onboarding.seed(row.storeId)
  const result = onboarding.export(row.storeId, 'csv')
  const text = readFileSync(result.file, 'utf8')
  expect(text).toContain("'=发货时间")
  expect(text).toContain('“节假日”可能顺延')
  expect(text.startsWith('\uFEFF')).toBe(true)
})

it('重复 seed 只跳过已存在样例，不重复生成问答', async () => {
  const { onboarding, repository } = fixture()
  const row = await onboarding.create('pdd-web', 'normal')
  await onboarding.seed(row.storeId)
  const count = repository.listEntries({ storeId: row.storeId }).total
  const again = await onboarding.seed(row.storeId)
  expect(again.skipped).toBeGreaterThan(0)
  expect(again.imported).toBe(0)
  expect(repository.listEntries({ storeId: row.storeId }).total).toBe(count)
})
