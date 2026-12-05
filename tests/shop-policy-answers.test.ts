import { platformFixtureRoot } from './helpers/platform-isolation'
import { isolatePlatformCases } from './helpers/platform-isolation'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { syncShopPolicyAnswers } from '../electron/knowledge/shop-policy-answers'
import { createBlankSetupDraft } from '../src/modules/shops/setup-rules'

it('backfills store policy, updates only the changed topic, and keeps withdrawal and reactivation on the same entry', () => {
  const directory = mkdtempSync(join(platformFixtureRoot(), 'shop-policy-'))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'test' })
  try {
    const policy = { ...createBlankSetupDraft(), origins: ['广东'] }
    expect(syncShopPolicyAnswers(repo, 'a', null)).toBe(false)
    expect(syncShopPolicyAnswers(repo, 'a', policy)).toBe(true)
    const query = (status?: 'withdrawn') =>
      repo.listEntries({ storeId: 'a', search: '从哪里发货', status }).items[0]!
    const original = query()
    expect(original.approved?.answer).toBe(original.draft.answer)
    expect(
      repo
        .resolveKnowledge({ storeId: 'a', query: '仓库在哪里' })
        .citations.some((row) => row.answer.includes('广东')),
    ).toBe(true)
    expect(original.draft.answer).toContain('广东')
    expect(original.draft.keywords.length).toBeGreaterThan(1)
    expect(original.draft.origin).toBe('setup')
    expect(syncShopPolicyAnswers(repo, 'a', policy)).toBe(false)
    const manual = repo.saveDraft({
      scope: { kind: 'store', storeId: 'a' },
      question: '问候',
      answer: '你好',
    })
    syncShopPolicyAnswers(repo, 'b', { ...policy, origins: ['广西'] })
    syncShopPolicyAnswers(repo, 'a', { ...policy, origins: ['浙江'] })
    expect(query().id).toBe(original.id)
    expect(query().approved?.answer).toContain('浙江')
    expect(query().draft.answer).toContain('浙江')
    expect(repo.getEntry(manual.id)?.draft.answer).toBe('你好')
    expect(repo.listEntries({ storeId: 'b', search: '广西' }).total).toBe(1)
    syncShopPolicyAnswers(repo, 'a', null)
    expect(query('withdrawn')).toMatchObject({ id: original.id, status: 'withdrawn' })
    expect(repo.listEntries({ storeId: 'a', search: '从哪里发货' }).items).toEqual([])
    syncShopPolicyAnswers(repo, 'a', policy)
    expect(query().id).toBe(original.id)
    expect(repo.listEntries({ storeId: 'a', search: '从哪里发货' }).total).toBe(1)
  } finally {
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('rejects knowledge editing, withdrawal and forged origins for setup-generated answers', () => {
  const directory = mkdtempSync(join(platformFixtureRoot(), 'shop-policy-protection-'))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'test' })
  try {
    const policy = { ...createBlankSetupDraft(), origins: ['广东'] }
    syncShopPolicyAnswers(repo, 'a', policy)
    const entry = repo.listEntries({ storeId: 'a', search: '从哪里发货' }).items[0]!
    const draft = {
      id: entry.id,
      expectedRevision: entry.revision,
      scope: entry.draft.scope,
      question: '从哪个仓库发出',
      answer: '手写答案',
    }
    expect(() => repo.execute({ type: 'save-draft', draft })).toThrow('基础设置')
    expect(() =>
      repo.execute({
        type: 'publish',
        review: {
          entryId: entry.id,
          expectedDraftRevision: entry.revision,
          expectedSourceRevisions: {},
        },
      }),
    ).toThrow('基础设置')
    expect(() =>
      repo.execute({
        type: 'withdraw',
        entryId: entry.id,
        expectedRevision: entry.revision,
      }),
    ).toThrow('基础设置')
    expect(() =>
      repo.execute({
        type: 'save-draft',
        draft: {
          scope: draft.scope,
          question: draft.question,
          answer: draft.answer,
          origin: 'setup',
        },
      }),
    ).toThrow('基础设置')
    expect(repo.getEntry(entry.id)).toEqual(entry)
  } finally {
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('repairs a withdrawn, edited or restored setup answer from current settings while keeping history', () => {
  const directory = mkdtempSync(join(platformFixtureRoot(), 'shop-policy-repair-'))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'test' })
  try {
    const policy = { ...createBlankSetupDraft(), origins: ['广东'] }
    syncShopPolicyAnswers(repo, 'a', policy)
    const entry = repo.listEntries({ storeId: 'a', search: '从哪里发货' }).items[0]!
    // Simulate pre-upgrade writes directly through the internal repository.
    const altered = repo.saveDraft({
      id: entry.id,
      expectedRevision: entry.revision,
      scope: entry.draft.scope,
      question: '改过的问题',
      answer: '改过的答案',
      matchEnabled: false,
    })
    repo.withdraw(entry.id, altered.revision)
    const duplicate = repo.saveDraft({
      scope: entry.draft.scope,
      question: entry.draft.question,
      answer: '旧备份答案',
      origin: 'setup',
    })
    repo.publish({
      entryId: duplicate.id,
      expectedDraftRevision: duplicate.revision,
      expectedSourceRevisions: {},
    })
    expect(syncShopPolicyAnswers(repo, 'a', policy)).toBe(true)
    expect(repo.getEntry(entry.id)?.approved).toMatchObject({
      question: entry.draft.question,
      answer: entry.draft.answer,
      matchEnabled: true,
      origin: 'setup',
    })
    expect(
      repo.entryVersions(entry.id).some(({ version }) => version.answer === '改过的答案'),
    ).toBe(true)
    expect(repo.getEntry(duplicate.id)?.status).toBe('withdrawn')
    expect(syncShopPolicyAnswers(repo, 'a', policy)).toBe(false)
    expect(
      repo
        .resolveKnowledge({ storeId: 'a', query: '从哪里发货' })
        .citations.map((item) => item.entryId),
    ).toContain(entry.id)
    const manual = repo.saveDraft({
      scope: entry.draft.scope,
      question: entry.draft.question,
      answer: '自定义同题',
    })
    repo.publish({
      entryId: manual.id,
      expectedDraftRevision: manual.revision,
      expectedSourceRevisions: {},
    })
    expect(repo.resolveKnowledge({ storeId: 'a', query: '从哪里发货' }).citations[0]?.entryId).toBe(
      entry.id,
    )
    expect(repo.getEntry(manual.id)?.approved?.answer).toBe('自定义同题')
  } finally {
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each(['\u5e7f\u4e1c', '\u6c5f\u82cf'])(
  'does not let a legacy cross-store draft overwrite generated policy or get retired by another store %s',
  (origin) => {
    const directory = mkdtempSync(join(platformFixtureRoot(), 'shop-policy-store-scope-'))
    const repo = createKnowledgeRepository({ directory, workspaceId: 'test' })
    try {
      const policy = { ...createBlankSetupDraft(), origins: [origin] }
      syncShopPolicyAnswers(repo, 'a', policy)
      const entry = repo.listEntries({ storeId: 'a' }).items[0]!
      repo.saveDraft({
        id: entry.id,
        expectedRevision: entry.revision,
        scope: { kind: 'store', storeId: 'b' },
        question: 'B 店旧手写草稿',
        answer: '草稿',
      })
      expect(syncShopPolicyAnswers(repo, 'a', policy)).toBe(true)
      expect(repo.getEntry(entry.id)?.draft.answer).toBe('草稿')
      expect(syncShopPolicyAnswers(repo, 'b', null)).toBe(true)
      expect(repo.getEntry(entry.id)?.status).toBe('withdrawn')
      const saved = repo.listEntries({ storeId: 'b', status: 'draft' }).items[0]!
      expect(saved.draft.answer).toBe('草稿')
      expect(saved.id).not.toBe(entry.id)
      expect(repo.entryVersions(entry.id).some(({ version }) => version.origin === 'setup')).toBe(
        true,
      )
      expect(syncShopPolicyAnswers(repo, 'b', null)).toBe(false)
      expect(
        repo.execute({
          type: 'save-draft',
          draft: {
            id: saved.id,
            expectedRevision: saved.revision,
            scope: saved.draft.scope,
            question: saved.draft.question,
            answer: '新的手写答案',
          },
        }),
      ).toMatchObject({ answer: '新的手写答案' })
      const cited = repo.resolveKnowledge({ storeId: 'a', query: '从哪里发货' }).citations
      expect(cited[0]?.answer).toBe('\u4ece' + origin + '\u53d1\u8d27\u3002')
      expect(cited[0]?.entryId).not.toBe(entry.id)
    } finally {
      repo.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

isolatePlatformCases()
