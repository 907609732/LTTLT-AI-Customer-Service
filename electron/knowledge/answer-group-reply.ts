import { currentBuyerMessage } from '../current-buyer-message'
import type { ProductReplyInput } from '../product-reply'
import type { SendProposal } from '../review-console'
import type { KnowledgeCitation } from '../../src/shared/contracts/knowledge'
import type { createAnswerGroupDelivery } from './answer-group-delivery'

type Knowledge = ReturnType<typeof createAnswerGroupDelivery> & {
  captureProductTrace(
    id: string,
    citations: KnowledgeCitation[],
    bindings: { id: string; revision: number }[],
  ): void
}
export function answerGroupReply(
  input: ProductReplyInput,
  knowledge: Knowledge,
  isPdd: (storeId: string) => boolean,
) {
  const ctx = input.reviewContext
  const latest = input.thread.filter((message) => message.from === 'buyer').at(-1)
  if (
    ctx?.purpose === 'reply' &&
    ctx.uid &&
    input.traceId &&
    isPdd(ctx.storeId) &&
    latest &&
    (!latest.type || latest.type === 'text')
  ) {
    const match = knowledge.matchAnswerGroup({
      storeId: ctx.storeId,
      query: currentBuyerMessage(ctx) ?? latest.content,
      productId: ctx.productId,
      skuId: ctx.skuId,
    })
    if (match?.imageIds.length) {
      knowledge.captureProductTrace(input.traceId, [match.citation], [])
      return {
        reply: match.answer,
        handoff: false,
        bindAnswerGroup(proposal: SendProposal) {
          const current = proposal.isCurrent.bind(proposal)
          const valid = () =>
            proposal.storeId === ctx.storeId &&
            proposal.uid === ctx.uid &&
            proposal.traceId === input.traceId &&
            knowledge.answerGroupCurrent(match)
          proposal.isCurrent = () => current() && valid()
          proposal.invalidReason = () => (valid() ? '' : '问答或会话已变化，请重新生成')
          proposal.answerImages = {
            count: match.imageIds.length,
            read(index: number) {
              if (!proposal.isCurrent()) throw Error('问答或会话已变化')
              return knowledge.readAnswerGroupImage(match, index)
            },
          }
        },
      }
    }
  }
}
