import { describe, expect, it } from 'vitest'
import { knowledgePipelineInputSchema } from '../src/shared/contracts/knowledge-pipeline'
import { productHumanAnswerSchema } from '../src/shared/contracts/product-human-review'

/** 人工补充只允许写回答；来源、范围和正式审核身份不能从渲染层混入。 */
describe('集中人工补充的受信请求边界', () => {
  it('免费保存和付费补全是两项独立动作，完成请求只能引用已保存版本', () => {
    const identity = { storeId: 'store', jobId: 'job' }
    const version = { expectedReviewRevision: 2, sourceFingerprint: 'original-source-fingerprint' }
    expect(
      knowledgePipelineInputSchema.parse({
        action: 'product-review-save',
        ...identity,
        ...version,
        answers: [{ questionId: 'q1', decision: 'answer', text: '实际为单支装' }],
      }).action,
    ).toBe('product-review-save')
    const complete = {
      action: 'product-review-complete',
      ...identity,
      ...version,
      requestId: 'explicit-completion-request',
    }
    expect(knowledgePipelineInputSchema.parse(complete).action).toBe('product-review-complete')
    expect(
      knowledgePipelineInputSchema.safeParse({ ...complete, answers: [{ text: '未保存的回答' }] })
        .success,
    ).toBe(false)
  })
  it.each(['sourceRefs', 'skuIds', 'passed', 'reviewer', 'reviewCertificate'])(
    '回答不能伪造%s',
    (field) => {
      expect(
        knowledgePipelineInputSchema.safeParse({
          action: 'product-review-save',
          storeId: 'store',
          jobId: 'job',
          expectedReviewRevision: 0,
          sourceFingerprint: 'fingerprint',
          answers: [
            { questionId: 'q1', decision: 'answer', text: '人工原文', [field]: 'fabricated' },
          ],
        }).success,
      ).toBe(false)
    },
  )
  it('明确仍未知不是空的肯定回答，也不是发布批准', () => {
    expect(
      productHumanAnswerSchema.parse({ questionId: 'q', decision: 'keep-unknown', text: '' }),
    ).toMatchObject({ decision: 'keep-unknown' })
    expect(
      productHumanAnswerSchema.safeParse({ questionId: 'q', decision: 'answer', text: '   ' })
        .success,
    ).toBe(false)
  })
  it('旧任务启用新流程需要真实任务版本，不能用问答补充动作代替未知重试', () => {
    expect(
      knowledgePipelineInputSchema.safeParse({
        action: 'product-collect-questions',
        storeId: 'store',
        jobId: 'job',
      }).success,
    ).toBe(false)
    expect(
      knowledgePipelineInputSchema.parse({
        action: 'product-collect-questions',
        storeId: 'store',
        jobId: 'job',
        expectedRevision: 3,
      }).action,
    ).toBe('product-collect-questions')
  })
})
