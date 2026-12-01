import type { ModelMessages } from '../../electron/context-compression'
import type { ProductKnowledgePackage } from '../../src/shared/contracts/product-knowledge'

interface DraftQaRequest {
  id: string
  messages: ModelMessages
  estimatedInputTokens: number
  messageBytes: number
  requiredTool?: string
}

interface DraftQaPlan {
  requests: DraftQaRequest[]
  localRubrics: { acceptance: string }[]
  formalFirstRequestVerified: boolean
  sourceFreshnessChecked: boolean
  windowBasis: string
  contextWindowTokens: number
  renderedText: string
  blocked: boolean
}

interface CompletionMetadata {
  finishReason: string
  usage?: { inputTokens: number; outputTokens: number }
}

interface DraftQaRecord {
  caseId: string
  status: string
  automatedFlags: string[]
  semanticAcceptance: string
  metadata?: CompletionMetadata
  rawResponse?: string
}

/** 历史实验与离线测试之间实际使用的接口，原始题目和金标随验证器提供。 */
export interface DraftQaHarness {
  DRAFT_QA_SYSTEM: string
  prepareDraftQa(input: {
    content: ProductKnowledgePackage
    identity: {
      storeId: string
      productId: string
      sourceId: string
      sourceKind: 'draft'
      singleSkuId: string
      doubleSkuId: string
    }
    verifiedContextWindowTokens?: number
  }): DraftQaPlan
  runPreparedDraftQa(
    plan: DraftQaPlan,
    callbacks: {
      beforeSubmit(request: DraftQaRequest): void
      complete(input: {
        messages: ModelMessages
        onCompletionMetadata(metadata: CompletionMetadata): void
      }): Promise<string>
      record?(record: DraftQaRecord): void
    },
  ): Promise<{ records: DraftQaRecord[]; formalFirstRequestVerified: boolean }>
}
