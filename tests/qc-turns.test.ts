import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createKnowledgeRepository } from '../electron/knowledge'
import { QuestionHandling } from '../electron/question-handling'
import { turnKey, turnQuestion } from '../src/shared/contracts/qc-turns'

describe('逐轮质检', () => {
  it('保留实际发言、支持恢复与版本检查，按商品事务保存并回查撤回', () => {
    const directory = mkdtempSync(join(tmpdir(), 'qc-turns-'))
    const repo = createKnowledgeRepository({ directory, workspaceId: 'qc' })
    try {
      const service = new QuestionHandling(repo),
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
      expect(new QuestionHandling(repo).details(store, 'q').turns[key].saves.at(-1)?.removed).toBe(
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

it('质检与待学共用草稿，审核后只解决有来源且未再次出现的缺口', () => {
  const directory = mkdtempSync(join(tmpdir(), 'question-handling-'))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'questions' })
  try {
    const service = new QuestionHandling(repo)
    const store = 'shop'
    const question = '1.5 毫米有货吗？'
    const miss = repo.recordMiss({ storeId: store, question, conversationId: 'buyer' })
    const other = repo.recordMiss({ storeId: 'other-shop', question, conversationId: 'buyer' })
    const messages = [
      { from: 'buyer', content: question, ts: 1 },
      { from: 'seller', content: '规格是 1.5 毫米', ts: 2 },
    ]
    const reply = messages[1]
    const key = turnKey(reply)
    service.change(
      store,
      'qc',
      messages,
      {
        key,
        original: reply.content,
        revision: 0,
        operation: { kind: 'save', question, scope: 'store', bindings: [] },
      },
      new Map(),
      'buyer',
    )
    const record = service.details(store, 'qc').turns[key].saves[0]
    expect(record.reviewStatus).toBe('pending')
    expect(repo.getEntry(record.entryId)?.approved).toBeNull()
    const draft = service.saveMissAnswer(miss, {
      scope: { kind: 'store', storeId: store },
      question,
      answer: reply.content,
      origin: 'manual',
    })
    expect(draft.id).toBe(record.entryId)
    expect(repo.rows('entries')).toHaveLength(1)
    expect(repo.getMiss(miss.id)?.status).toBe('open')
    const publish = (entryId: string, revision: number) =>
      service.publish({
        type: 'publish',
        review: { entryId, expectedDraftRevision: revision, expectedSourceRevisions: {} },
      })
    publish(draft.id, draft.revision)
    expect(repo.getMiss(miss.id)?.status).toBe('resolved')
    expect(repo.getMiss(other.id)?.status).toBe('open')
    expect(service.details(store, 'qc').turns[key].saves[0].reviewStatus).toBe('published')

    const later = repo.recordMiss({ storeId: store, question: '需要配件吗？' })
    const laterDraft = service.saveMissAnswer(later, {
      scope: { kind: 'store', storeId: store },
      question: later.question,
      answer: '需要配件',
      origin: 'manual',
    })
    repo.recordMiss({ storeId: store, question: later.question })
    publish(laterDraft.id, laterDraft.revision)
    expect(repo.getMiss(later.id)?.status).toBe('open')

    const product = repo.saveCanonical({ title: '规格测试商品' })
    const root = repo.bindProduct({ storeId: store, productId: 'p', canonicalId: product.id })
    const sku = repo.bindProduct({
      storeId: store,
      productId: 'p',
      skuId: 'small',
      canonicalId: product.id,
    })
    const skuMiss = repo.recordMiss({
      storeId: store,
      question,
      conversationId: 'buyer',
      productId: 'p',
      skuId: 'small',
    })
    expect(service.missAnswerBinding(skuMiss)?.id).toBe(sku.id)
    service.change(
      store,
      'qc',
      messages,
      {
        key,
        original: reply.content,
        revision: 1,
        operation: { kind: 'save', question, scope: 'products', bindings: [root.id] },
      },
      new Map(),
      'buyer',
    )
    const productAnswer = service.details(store, 'qc').turns[key].saves.at(-1)!
    publish(productAnswer.entryId, productAnswer.revision)
    expect(repo.getMiss(skuMiss.id)?.status).toBe('open')
    const skuDraft = service.saveMissAnswer(skuMiss, {
      scope: { kind: 'binding', bindingId: sku.id },
      question,
      answer: reply.content,
      origin: 'manual',
    })
    publish(skuDraft.id, skuDraft.revision)
    expect(repo.getMiss(skuMiss.id)?.status).toBe('resolved')

    expect(() =>
      service.saveMissAnswer(other, {
        scope: { kind: 'store', storeId: store },
        question,
        answer: reply.content,
        origin: 'manual',
      }),
    ).toThrow('当前店铺')
  } finally {
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})
