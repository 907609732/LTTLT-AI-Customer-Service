import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { createAnswerGroupDelivery } from '../electron/knowledge/answer-group-delivery'

it('uses the store FAQ variant, retains image order and rejects a stale approval', () => {
  const directory = mkdtempSync(join(tmpdir(), 'faq-media-test-'))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'isolated-fixture' })
  try {
    const media = createAnswerGroupDelivery(repo, () => {})
    const image = (name: string) =>
      repo.addAsset(Buffer.from(name), { name, mimeType: 'image/png' })
    const images = [image('second.png'), image('first.png')]
    const draft = {
      scope: { kind: 'store' as const, storeId: 'pdd-test' },
      question: '从哪里发货？',
      keywords: ['仓库在哪里'],
      answer: '从广东发货。',
      answerImageIds: images.map((v) => v.id),
    }
    const initial = repo.saveDraft(draft)
    repo.publish({
      entryId: initial.id,
      expectedDraftRevision: initial.revision,
      expectedSourceRevisions: {},
    })
    const query = '您好，请问仓库在哪里呀？'
    const match = media.matchAnswerGroup({ storeId: 'pdd-test', query })!
    expect(match.answer).toBe(draft.answer)
    expect(match.citation.entryId).toBe(match.entryId)
    expect(media.matchAnswerGroup({ storeId: 'other-store', query })).toBeNull()
    expect(media.matchAnswerGroup({ storeId: 'pdd-test', query: '广东' })).toBeNull()
    expect(match.imageIds.map((_, i) => media.readAnswerGroupImage(match, i).filename)).toEqual([
      'second.png',
      'first.png',
    ])
    expect(media.readAnswerGroupImage(match, 0).base64).toBe(
      Buffer.from('second.png').toString('base64'),
    )
    const updated = repo.saveDraft({
      ...draft,
      id: match.entryId,
      expectedRevision: match.entryRevision,
      matchEnabled: false,
    })
    repo.publish({
      entryId: updated.id,
      expectedDraftRevision: updated.revision,
      expectedSourceRevisions: {},
    })
    expect(media.answerGroupCurrent(match)).toBe(false)
    expect(() => media.readAnswerGroupImage(match, 1)).toThrow()
    expect(media.matchAnswerGroup({ storeId: 'pdd-test', query })).toBeNull()
  } finally {
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})
