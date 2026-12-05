import { createKnowledgeTestDirectory } from './helpers/knowledge-harness'
import { rmSync } from 'node:fs'

import { expect, it } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { createAnswerGroupDelivery } from '../electron/knowledge/answer-group-delivery'

it.each([
  ['second.png', 'first.png'],
  ['后图.png', '前图.png'],
])('FAQ 按原始图片顺序 %s/%s 发送，错店与过期审批均拒绝', (second, first) => {
  const directory = createKnowledgeTestDirectory('faq-media-test-')
  const repo = createKnowledgeRepository({ directory, workspaceId: 'isolated-fixture' })
  try {
    const media = createAnswerGroupDelivery(repo, () => {})
    const image = (name: string) =>
      repo.addAsset(Buffer.from(name), { name, mimeType: 'image/png' })
    const images = [image(second), image(first)]
    const draft = {
      scope: { kind: 'store' as const, storeId: 'pdd-test' },
      question: '从哪里发货？',
      keywords: ['仓库在哪里'],
      answer: '从广东发货。',
      answerImageIds: images.map((v) => v.id),
    }
    const initial = repo.saveDraft(draft)
    expect(media.matchAnswerGroup({ storeId: 'pdd-test', query: '仓库在哪里' })).toBeNull()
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
      second,
      first,
    ])
    expect(media.readAnswerGroupImage(match, 0).base64).toBe(Buffer.from(second).toString('base64'))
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
