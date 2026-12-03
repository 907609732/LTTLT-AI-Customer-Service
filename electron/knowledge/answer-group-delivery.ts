import path from 'node:path'
import type {
  KnowledgeAsset,
  KnowledgeCitation,
  KnowledgeResolveInput,
} from '../../src/shared/contracts/knowledge'
import type { KnowledgeRepository } from './repository'

export interface MatchedAnswerGroup {
  readonly citation: KnowledgeCitation
  readonly storeId: string
  readonly entryId: string
  readonly entryRevision: number
  readonly answer: string
  readonly imageIds: readonly string[]
}

function questionKey(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/^(?:您好|你好)[，,\s]*/u, '')
    .replace(/^(?:请问一下|想问一下|请问)[，,\s]*/u, '')
    .replace(/[?？!！。．~～\s]+$/u, '')
    .replace(/[呀啊呢嘛]+$/u, '')
    .trim()
}

export function createAnswerGroupDelivery(
  repo: KnowledgeRepository,
  checkStore: (id: string) => void,
) {
  const leases = new WeakMap<MatchedAnswerGroup, KnowledgeCitation>()

  function matchAnswerGroup(input: KnowledgeResolveInput): MatchedAnswerGroup | null {
    checkStore(input.storeId)
    if (repo.readOnly) return null
    const key = questionKey(input.query)
    if (!key) return null
    const result = repo.resolveKnowledge({ ...input, query: key, limit: 50, maxCharacters: 60000 })
    // Free-text retrieval also scores answer text. Only an unambiguous configured question
    // is sufficiently specific to deliver media from a single answer group.
    if (result.omitted) return null
    const matches = result.citations.filter((citation) => {
      const version = repo.getEntry(citation.entryId)?.approved
      return version && [version.question, ...version.keywords].some((v) => questionKey(v) === key)
    })
    if (matches.length !== 1) return null
    const citation = matches[0]!
    if (citation.scope.kind !== 'store' || citation.scope.storeId !== input.storeId) return null
    const imageIds = repo.getEntry(citation.entryId)?.approved?.answerImageIds
    if (!imageIds?.length || !repo.validateCitations([citation]).valid) return null
    const group = Object.freeze({
      storeId: input.storeId,
      entryId: citation.entryId,
      entryRevision: citation.entryRevision,
      answer: citation.answer,
      imageIds: Object.freeze([...imageIds]),
      citation: structuredClone(citation),
    })
    leases.set(group, citation)
    return group
  }

  function answerGroupCurrent(group: MatchedAnswerGroup) {
    try {
      checkStore(group.storeId)
      const citation = leases.get(group)
      return !!citation && !repo.readOnly && repo.validateCitations([citation]).valid
    } catch {
      return false
    }
  }

  function readAnswerGroupImage(group: MatchedAnswerGroup, index: number) {
    if (!answerGroupCurrent(group)) throw Error('问答已更新，请重新匹配')
    const id = group.imageIds[index]
    const asset = id && repo.row<KnowledgeAsset>('assets', id)
    if (!asset || !asset.mimeType.startsWith('image/')) throw Error('问答图片不可用')
    return {
      filename: path.basename(asset.name),
      mimeType: asset.mimeType,
      base64: Buffer.from(repo.readAsset(asset.id)).toString('base64'),
    }
  }
  return { matchAnswerGroup, answerGroupCurrent, readAnswerGroupImage }
}
