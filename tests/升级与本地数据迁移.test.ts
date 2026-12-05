// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'

const storeId = 'legacy-shop'
const productId = 'p-1'
const originalProduct = JSON.stringify({
  version: 1,
  revision: 7,
  items: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      version: 3,
      updatedAt: 100,
      storeId,
      productId,
      title: '棉衬衫',
      description: '纯棉面料',
      specifications: '可手洗',
      price: '20',
      enabled: true,
    },
  ],
})
let directory: string
let repo: ReturnType<typeof createKnowledgeRepository> | undefined

beforeEach(() => {
  mkdirSync('.local/test', { recursive: true })
  directory = mkdtempSync(join('.local', 'test', 'legacy-migration-'))
})
afterEach(() => {
  repo?.dispose()
  repo = undefined
  rmSync(directory, { recursive: true, force: true })
})

function reopen() {
  repo?.dispose()
  repo = createKnowledgeRepository({ directory, workspaceId: 'migration-fixture' })
  return repo
}

it('升级保留店铺注册表、商品知识和旧平台图片引用，再开库不重复迁移', () => {
  const registry = JSON.stringify([{ id: storeId, platform: 'pdd-web', name: '旧店铺' }])
  const imageUrl = 'https://assets.example.test/detail.png'
  const platformFile = `platform-products/${createHash('sha256').update(storeId).digest('hex')}.json`
  const originalSnapshot = JSON.stringify({
    version: 1,
    items: [
      {
        productId,
        title: '平台衬衫',
        merchantCode: 'P001',
        description: '未经审核的平台介绍',
        attributes: [],
        images: [imageUrl],
        skus: [],
        capturedAt: 100,
        sourceUrl: 'https://platform.example.test/products',
      },
    ],
  })
  mkdirSync(join(directory, 'platform-products'))
  writeFileSync(join(directory, 'stores.json'), registry)
  writeFileSync(join(directory, 'product-knowledge.json'), originalProduct)
  writeFileSync(join(directory, platformFile), originalSnapshot)

  const migrated = reopen()
  const state = migrated.getMigrationState()
  expect(state).toMatchObject({
    status: 'complete',
    inputHashes: {
      [platformFile]: createHash('sha256').update(originalSnapshot).digest('hex'),
    },
  })
  expect(readFileSync(join(state.backupDirectory!, platformFile), 'utf8')).toBe(originalSnapshot)
  expect(readFileSync(join(directory, 'stores.json'), 'utf8')).toBe(registry)
  expect(readFileSync(join(directory, 'product-knowledge.json'), 'utf8')).toBe(originalProduct)
  expect(migrated.products.summary().revision).toBe(7)
  const scope = { storeId, productId }
  const bindings = migrated.listBindings()
  const raw = migrated.listSources({ storeId }).find((source) => source.kind === 'platform')
  expect(raw?.bindingId).toBe(bindings[0]?.id)
  expect(JSON.parse(raw!.text).images).toEqual([imageUrl])
  expect(migrated.resolveKnowledge({ ...scope, query: '纯棉面料' }).citations[0]?.answer).toContain(
    '纯棉面料',
  )
  expect(migrated.resolveKnowledge({ ...scope, query: '未经审核的平台介绍' }).citations).toEqual([])

  const restarted = reopen()
  expect(restarted.getMigrationState()).toEqual(state)
  expect(restarted.listBindings()).toEqual(bindings)
  expect(restarted.listSources({ storeId }).filter((source) => source.kind === 'platform')).toEqual(
    [raw],
  )
})

it('迁移遇到损坏文件进入只读，原文件保留，修复输入后重开可以完成迁移', () => {
  const productPath = join(directory, 'product-knowledge.json')
  const intentPath = join(directory, 'intent-knowledge.json')
  writeFileSync(productPath, originalProduct)
  writeFileSync(intentPath, '{broken')

  const failed = reopen()
  expect(failed.getMigrationState().status).toBe('failed')
  expect(failed.readOnly).toBe(true)
  expect(failed.listBindings()).toEqual([])
  expect(failed.products.list(storeId).items[0]?.title).toBe('棉衬衫')
  expect(() => failed.saveSettings({ dynamicTtlMinutes: 10 })).toThrow('只读')
  expect(readFileSync(productPath, 'utf8')).toBe(originalProduct)
  expect(readFileSync(intentPath, 'utf8')).toBe('{broken')

  writeFileSync(intentPath, JSON.stringify({ version: 1, revision: 1, packs: [] }))
  const recovered = reopen()
  expect(recovered.getMigrationState().status).toBe('complete')
  expect(recovered.readOnly).toBe(false)
  expect(recovered.listBindings()).toHaveLength(1)
})
