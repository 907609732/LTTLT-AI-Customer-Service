import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createKnowledgeRepository } from '../electron/knowledge'
import { QcTurnRepository } from '../electron/qc-turns'
import { turnKey, turnQuestion } from '../src/shared/contracts/qc-turns'

describe('逐轮质检', () => {
  it('保留实际发言、支持恢复与版本检查，按商品事务保存并回查撤回', () => {
    const directory = mkdtempSync(join(tmpdir(), 'qc-turns-'))
    const repo = createKnowledgeRepository({ directory, workspaceId: 'qc' })
    try {
      const service = new QcTurnRepository(repo),
        store = 'shop'
      const messages = [
        { from: 'buyer', content: '有红色吗', ts: 1 },
        { from: 'seller', content: '有的', ts: 2 },
      ]
      const reply = messages[1],
        key = turnKey(reply)
      const change = (revision: number, operation: unknown) =>
        service.change(store, 'q', messages, { revision, operation, key, original: reply.content })
      change(0, { kind: 'edit', answer: '有红色可选' })
      expect(service.details(store, 'q').turns[key].edit).toBe('有红色可选')
      expect(reply.content).toBe('有的')
      expect(() => change(0, { kind: 'restore' })).toThrow('更新')
      change(1, { kind: 'restore' })
      expect(service.details(store, 'q').turns[key].edit).toBeUndefined()
      const canonical = repo.saveCanonical({ title: '颜色' })
      const bindings = ['a', 'b'].map(
        (productId) =>
          repo.bindProduct({
            storeId: store,
            canonicalId: canonical.id,
            productId,
            title: productId,
          }).id,
      )
      const save = (revision: number, ids: string[], question = '有红色吗') =>
        change(revision, { kind: 'save', question, scope: 'products', bindings: ids })
      expect(() => save(2, [bindings[0], 'other'])).toThrow('商品已变化')
      expect(repo.rows('entries')).toHaveLength(0)
      save(2, bindings)
      save(3, bindings, '红色现货吗')
      save(4, bindings)
      const history = service.details(store, 'q').turns[key].saves
      expect(history.map((h) => h.outcome)).toEqual([
        '新增',
        '新增',
        '新增问法',
        '新增问法',
        '已存在',
        '已存在',
      ])
      expect(repo.rows('entries')).toHaveLength(2)
      expect(service.details('other', 'q').turns).toEqual({})
      expect(service.summaries(store).get('q')).toBe('saved')
      const saved = history.at(-1)!
      repo.withdraw(saved.entryId, repo.getEntry(saved.entryId)!.revision)
      expect(new QcTurnRepository(repo).details(store, 'q').turns[key].saves.at(-1)?.removed).toBe(
        true,
      )
      expect(() =>
        service.change(store, 'q', [...messages, reply], {
          key,
          original: reply.content,
          revision: 5,
          operation: { kind: 'restore' },
        }),
      ).toThrow('原对话')
      expect(turnQuestion([...messages, reply], { ...reply })).toBe('')
      const catalogSave = {
        key,
        original: reply.content,
        revision: 5,
        operation: {
          kind: 'save',
          question: '有红色吗',
          scope: 'products',
          bindings: [],
          catalogProductIds: ['new'],
        },
      }
      expect(() => service.change(store, 'q', messages, catalogSave)).toThrow('不在本店目录')
      service.change(store, 'q', messages, catalogSave, new Map([['new', '新商品']]))
      expect(service.details(store, 'q').products.some((p) => p.productId === 'new')).toBe(true)
      expect(service.details(store, 'q').turns[key].saves.at(-1)?.label).toBe('新商品')
      service.clear(store)
      expect(service.details(store, 'q').turns).toEqual({})
    } finally {
      repo.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
