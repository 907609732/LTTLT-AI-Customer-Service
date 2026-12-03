import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import KnowledgeProductQuestions from '../src/modules/knowledge/components/KnowledgeProductQuestions.vue'
import KnowledgeSourceImage from '../src/modules/knowledge/components/KnowledgeSourceImage.vue'
import type { KnowledgeJob } from '../src/shared/contracts/knowledge'
import type { KnowledgePipelineInput } from '../src/shared/contracts/knowledge-pipeline'
import {
  productHumanReviewViewSchema,
  type ProductHumanReviewView,
} from '../src/shared/contracts/product-human-review'

/** 合成问题只验证免费保存、版本和付费边界，不作为真实知识正确性证据。 */
function reviewFixture(): ProductHumanReviewView {
  return productHumanReviewViewSchema.parse({
    jobId: 'parent',
    reviewRevision: 3,
    sourceFingerprint: 'source-snapshot',
    phase: 'awaiting-answers',
    collectionComplete: true,
    processedBatches: 13,
    passedBatches: 4,
    totalBatches: 13,
    questions: ['a', 'b'].map((id, index) => ({
      id,
      kind: 'unknown',
      text: `请确认问题${id}`,
      details: ['应折叠的技术校验细节'],
      batchIndexes: [index],
      inputFactIds: [`input-${id}`],
      skuIds: [`sku-${id}`],
      sourceRefs: [
        {
          sourceId: `source-${id}`,
          label: `来源${id}`,
          imagePath: `images/detail_${index}.jpg`,
          imageAssetId: `asset-${id}`,
          excerpt: '原始待核实文字',
        },
      ],
    })),
  })
}
type CompleteInput = {
  expectedReviewRevision: number
  sourceFingerprint: string
  requestId: string
}
function setup(
  overrides: {
    save?: () => Promise<ProductHumanReviewView>
    complete?: (input: CompleteInput) => Promise<{ jobId: string; parentJobId: string }>
    view?: ProductHumanReviewView
    loadAsset?: (id: string) => Promise<string>
    read?: () => Promise<ProductHumanReviewView>
    autoFill?: (input: CompleteInput) => Promise<{ jobId: string; parentJobId: string }>
    jobs?: KnowledgeJob[]
    jobAction?: (input: KnowledgePipelineInput) => Promise<void>
  } = {},
) {
  let current = overrides.view ?? reviewFixture()
  const read = vi.fn(async () => (overrides.read ? overrides.read() : structuredClone(current)))
  const save = vi.fn(
    async (input: {
      expectedReviewRevision: number
      sourceFingerprint: string
      answers: { questionId: string; decision: 'answer' | 'keep-unknown'; text: string }[]
    }) => {
      if (overrides.save) return overrides.save()
      current = {
        ...current,
        reviewRevision: current.reviewRevision + 1,
        questions: current.questions.map((question) => {
          const answer = input.answers.find((answer) => answer.questionId === question.id)
          return answer
            ? { ...question, answer: { ...answer, sourceId: `answer-${question.id}`, savedAt: 10 } }
            : question
        }),
      }
      return structuredClone(current)
    },
  )
  const complete = vi.fn(async (input: CompleteInput) =>
    overrides.complete ? overrides.complete(input) : { jobId: 'child', parentJobId: 'parent' },
  )
  const wrapper = mount(KnowledgeProductQuestions, {
    props: {
      jobId: 'parent',
      revision: 1,
      read,
      save,
      complete,
      loadAsset: overrides.loadAsset,
      autoFill: overrides.autoFill,
      jobs: overrides.jobs,
      jobAction: overrides.jobAction,
    },
  })
  const button = (label: string) =>
    wrapper.findAll('button').find((button) => button.text() === label)!
  return { wrapper, read, save, complete, button }
}
afterEach(() => vi.useRealTimers())
async function answerAll(wrapper: ReturnType<typeof mount>) {
  await wrapper.findAll('select')[0]!.setValue('answer')
  await wrapper.findAll('textarea')[0]!.setValue('人工确认的事实')
  await wrapper.findAll('select')[1]!.setValue('keep-unknown')
}
it('reads named sources/SKU on demand and never calls the model just by displaying questions', async () => {
  const { wrapper, read, save, complete } = setup()
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(1)
  for (const text of [
    '来源a',
    'sku-a',
    'images/detail_0.jpg',
    '请确认问题a',
    '13 / 13',
    '已通过独立校验 4',
  ])
    expect(wrapper.text()).toContain(text)
  expect((wrapper.get('details').element as HTMLDetailsElement).open).toBe(false)
  expect(wrapper.findAll('li')[0]!.text()).toContain('原文：原始待核实文字')
  await wrapper.findAll('li button')[0]!.trigger('click')
  expect(wrapper.emitted('source')).toEqual([['source-a']])
  expect(save).not.toHaveBeenCalled()
  expect(complete).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('直接显示问题对应图片，重复来源保留完整描述并共用一次资产读取', async () => {
  const view = reviewFixture()
  view.questions[0]!.sourceRefs.push({
    ...view.questions[0]!.sourceRefs[0]!,
    excerpt: '同一图片的另一条描述',
  })
  view.questions[1]!.sourceRefs[0]!.imageAssetId = 'asset-a'
  const loadAsset = vi.fn(async () => 'data:image/png;base64,aW1hZ2U=')
  const { wrapper, save, complete } = setup({ view, loadAsset })
  await flushPromises()
  expect(loadAsset.mock.calls).toEqual([['asset-a']])
  expect(wrapper.findAll('.question-source')).toHaveLength(2)
  expect(wrapper.findAll('.question-source img')).toHaveLength(2)
  expect(wrapper.findAll('.question-source')[0]!.text()).toContain('同一图片的另一条描述')
  expect(wrapper.findAll('.question-answer textarea')).toHaveLength(2)
  await wrapper.get('.inline-image-button').trigger('click')
  expect(wrapper.get('[aria-label="来源图片预览"] img').attributes('src')).toContain(
    'data:image/png;',
  )
  expect(save).not.toHaveBeenCalled()
  expect(complete).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('右侧直接填写后按原问题逐项保存，图片读取失败仍保留回答和来源定位', async () => {
  const loadAsset = vi.fn(async () => {
    throw Error('本地图片读取失败')
  })
  const { wrapper, save, complete, button } = setup({ loadAsset })
  await flushPromises()
  expect(wrapper.text()).toContain('本地图片读取失败')
  const fields = wrapper.findAll('.question-answer textarea')
  expect(fields[0]!.attributes('disabled')).toBeUndefined()
  await fields[0]!.setValue('第一张图对应的确认说明')
  await fields[1]!.setValue('第二张图对应的确认说明')
  expect(
    wrapper.findAll('select').map((select) => (select.element as HTMLSelectElement).value),
  ).toEqual(['answer', 'answer'])
  await button('保存回答（不调用AI）').trigger('click')
  await flushPromises()
  expect(save.mock.calls[0]![0].answers).toEqual([
    { questionId: 'a', decision: 'answer', text: '第一张图对应的确认说明' },
    { questionId: 'b', decision: 'answer', text: '第二张图对应的确认说明' },
  ])
  expect(complete).not.toHaveBeenCalled()
  await button('提交已保存回答并AI补全（会计费）').trigger('click')
  await flushPromises()
  expect(complete).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})
it('does not call retained quick-mode batches independently validated in the question panel', async () => {
  const { wrapper } = setup()
  await wrapper.setProps({ mode: 'quick' })
  await flushPromises()
  expect(wrapper.text()).toContain('快速模式未作独立校验')
  expect(wrapper.text()).not.toContain('已通过独立校验')
  wrapper.unmount()
})
it('saves answers for free and only submits the separately confirmed saved revision to paid completion', async () => {
  const { wrapper, save, complete, button } = setup()
  await flushPromises()
  await answerAll(wrapper)
  expect(button('提交已保存回答并AI补全（会计费）').attributes('disabled')).toBeDefined()
  await button('保存回答（不调用AI）').trigger('click')
  await flushPromises()
  expect(save).toHaveBeenCalledWith({
    expectedReviewRevision: 3,
    sourceFingerprint: 'source-snapshot',
    answers: [
      { questionId: 'a', decision: 'answer', text: '人工确认的事实' },
      { questionId: 'b', decision: 'keep-unknown', text: '' },
    ],
  })
  expect(complete).not.toHaveBeenCalled()
  await button('提交已保存回答并AI补全（会计费）').trigger('click')
  await flushPromises()
  expect(complete).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledWith({
    expectedReviewRevision: 4,
    sourceFingerprint: 'source-snapshot',
    requestId: expect.any(String),
  })
  expect(wrapper.text()).toContain('仍须人工审核正式发布')
  expect(button('提交已保存回答并AI补全（会计费）').attributes('disabled')).toBeDefined()
  wrapper.unmount()
})
it('only saves for free when closing or switching tabs and preserves a failed CAS draft', async () => {
  const { wrapper, save, complete } = setup({
    save: async () => {
      throw Error('回答修订或来源已变化')
    },
  })
  await flushPromises()
  await answerAll(wrapper)
  const exposed = wrapper.vm as unknown as { saveBeforeClose(): Promise<void> }
  await expect(exposed.saveBeforeClose()).rejects.toThrow('修订或来源已变化')
  expect((wrapper.findAll('textarea')[0]!.element as HTMLTextAreaElement).value).toBe(
    '人工确认的事实',
  )
  expect(wrapper.get('[role="alert"]').text()).toContain('修订或来源已变化')
  expect(save).toHaveBeenCalledTimes(1)
  expect(complete).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('does not let job polling overwrite edited answers or silently retry network failures', async () => {
  const { wrapper, read, complete, button } = setup({
    complete: async () => {
      throw Error('连接中断，补全结果未知，请先刷新状态')
    },
  })
  await flushPromises()
  await answerAll(wrapper)
  await wrapper.setProps({ revision: 2 })
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(1)
  expect((wrapper.findAll('textarea')[0]!.element as HTMLTextAreaElement).value).toBe(
    '人工确认的事实',
  )
  await button('保存回答（不调用AI）').trigger('click')
  await flushPromises()
  await button('提交已保存回答并AI补全（会计费）').trigger('click')
  await flushPromises()
  expect(complete).toHaveBeenCalledTimes(1)
  expect(wrapper.text()).toContain('补全结果未知')
  const firstRequest = complete.mock.calls[0]![0]
  await button('提交已保存回答并AI补全（会计费）').trigger('click')
  await flushPromises()
  expect(complete.mock.calls[1]![0]).toEqual(firstRequest)
  wrapper.unmount()
})
it('rejects blank affirmed answers and permits explicitly keeping uncertainty', async () => {
  const { wrapper, save, complete, button } = setup()
  await flushPromises()
  await wrapper.findAll('select')[0]!.setValue('answer')
  await wrapper.findAll('textarea')[0]!.setValue('   ')
  await button('保存回答（不调用AI）').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('补充回答不能为空')
  expect(save).not.toHaveBeenCalled()
  expect(complete).not.toHaveBeenCalled()
  await wrapper.findAll('select')[0]!.setValue('keep-unknown')
  await button('保存回答（不调用AI）').trigger('click')
  await flushPromises()
  expect(save).toHaveBeenCalledTimes(1)
  expect(button('提交已保存回答并AI补全（会计费）').attributes('disabled')).toBeDefined()
  wrapper.unmount()
})
it('shares an in-flight free save across repeated close guards without starting AI completion', async () => {
  let resolveSave!: (view: ProductHumanReviewView) => void
  const delayed = new Promise<ProductHumanReviewView>((resolve) => {
    resolveSave = resolve
  })
  const { wrapper, save, complete } = setup({ save: () => delayed })
  await flushPromises()
  await answerAll(wrapper)
  const exposed = wrapper.vm as unknown as { saveBeforeClose(): Promise<void> }
  const first = exposed.saveBeforeClose(),
    second = exposed.saveBeforeClose()
  expect(save).toHaveBeenCalledTimes(1)
  const next = reviewFixture()
  next.reviewRevision++
  resolveSave(next)
  await Promise.all([first, second])
  expect(complete).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('discards late reads from an unmounted store/product session rather than painting them on the next form', async () => {
  let resolveRead!: (view: ProductHumanReviewView) => void
  const delayed = new Promise<ProductHumanReviewView>((resolve) => {
    resolveRead = resolve
  })
  const old = mount(KnowledgeProductQuestions, {
    props: {
      jobId: 'old-job',
      revision: 1,
      read: () => delayed,
      save: async () => reviewFixture(),
      complete: async () => ({ jobId: 'child', parentJobId: 'old-job' }),
    },
  })
  old.unmount()
  const fresh = reviewFixture()
  fresh.questions[0]!.text = '新店商品的问题'
  const next = mount(KnowledgeProductQuestions, {
    props: {
      jobId: 'new-job',
      revision: 1,
      read: async () => fresh,
      save: async () => fresh,
      complete: async () => ({ jobId: 'child', parentJobId: 'new-job' }),
    },
  })
  resolveRead(reviewFixture())
  await flushPromises()
  expect(next.text()).toContain('新店商品的问题')
  expect(next.text()).not.toContain('请确认问题a')
  next.unmount()
})

it('图片来源切换丢弃迟到像素，旧查看图片入口仍按点击读取', async () => {
  let resolveOld!: (value: string) => void
  const old = new Promise<string>((resolve) => {
    resolveOld = resolve
  })
  const load = vi.fn(async (id: string) => (id === 'old' ? old : 'data:image/png;base64,bmV3'))
  const wrapper = mount(KnowledgeSourceImage, { props: { assetId: 'old', load, inline: true } })
  await wrapper.setProps({ assetId: 'new' })
  await flushPromises()
  resolveOld('data:image/png;base64,b2xk')
  await flushPromises()
  expect(wrapper.get('img').attributes('src')).toBe('data:image/png;base64,bmV3')
  wrapper.unmount()
  load.mockClear()
  const legacy = mount(KnowledgeSourceImage, {
    props: { assetId: 'new', load },
    attachTo: document.body,
  })
  expect(load).not.toHaveBeenCalled()
  await legacy.get('button').trigger('click')
  await flushPromises()
  expect(legacy.find('[role="dialog"]').exists()).toBe(true)
  expect(load).toHaveBeenCalledOnce()
  const trigger = legacy.get('button')
  const dialog = () => legacy.get('[role="dialog"]')
  expect(document.activeElement).toBe(dialog().get('header button').element)
  await dialog().get('header button').trigger('keydown', { key: 'Escape' })
  expect(legacy.find('[role="dialog"]').exists()).toBe(false)
  expect(document.activeElement).toBe(trigger.element)
  await trigger.trigger('click')
  await legacy.get('.source-image-preview-backdrop').trigger('click')
  expect(legacy.find('[role="dialog"]').exists()).toBe(false)
  await trigger.trigger('click')
  await dialog().get('header button').trigger('click')
  expect(legacy.find('[role="dialog"]').exists()).toBe(false)
  legacy.unmount()
})

it('does not save AI suggestions as human answers until explicit adoption, and never replaces a stored answer', async () => {
  const view = reviewFixture()
  view.questions[0]!.answer = {
    questionId: 'a',
    decision: 'answer',
    text: '已保存的人类事实',
    sourceId: 'manual-source',
    savedAt: 1,
  }
  view.questions[0]!.suggestion = {
    questionId: 'a',
    decision: 'answer',
    text: '不能覆盖的AI替代答案',
    inputFactIds: ['input-a'],
  }
  view.questions[1]!.suggestion = {
    questionId: 'b',
    decision: 'keep-unknown',
    text: '原资料仍不能确认',
    inputFactIds: ['input-b'],
  }
  const { wrapper, save, complete, button } = setup({ view })
  await flushPromises()
  const exposed = wrapper.vm as unknown as { saveBeforeClose(): Promise<void> }
  await exposed.saveBeforeClose()
  expect(save).not.toHaveBeenCalled()
  const adopt = wrapper.findAll('button').filter((button) => button.text() === '采用此建议')
  expect(adopt[0]!.attributes('disabled')).toBeDefined()
  expect((wrapper.findAll('textarea')[0]!.element as HTMLTextAreaElement).value).toBe(
    '已保存的人类事实',
  )
  await adopt[1]!.trigger('click')
  expect(save).not.toHaveBeenCalled()
  expect((wrapper.findAll('select')[1]!.element as HTMLSelectElement).value).toBe('keep-unknown')
  await button('保存回答（不调用AI）').trigger('click')
  await flushPromises()
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      answers: [
        { questionId: 'a', decision: 'answer', text: '已保存的人类事实' },
        { questionId: 'b', decision: 'keep-unknown', text: '原资料仍不能确认' },
      ],
    }),
  )
  expect(complete).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('requires a loaded clean form, submits only the explicit auto-fill action, and keeps unknown retries idempotent', async () => {
  const autoFill = vi.fn(async (_input: CompleteInput) => {
    throw Error('建立任务响应未知，请先刷新')
  })
  const { wrapper, save, complete } = setup({ autoFill })
  const exposed = wrapper.vm as unknown as { tryAutoFill(): Promise<void> }
  await exposed.tryAutoFill()
  expect(autoFill).not.toHaveBeenCalled()
  await flushPromises()
  await wrapper.findAll('textarea')[0]!.setValue('用户尚未保存的输入')
  await exposed.tryAutoFill()
  expect(autoFill).not.toHaveBeenCalled()
  await wrapper.findAll('textarea')[0]!.setValue('')
  await wrapper.findAll('select')[0]!.setValue('pending')
  await exposed.tryAutoFill()
  expect(autoFill).toHaveBeenCalledTimes(1)
  expect(autoFill).toHaveBeenCalledWith({
    expectedReviewRevision: 3,
    sourceFingerprint: 'source-snapshot',
    requestId: expect.any(String),
  })
  await exposed.tryAutoFill()
  expect(autoFill).toHaveBeenCalledTimes(2)
  expect(autoFill.mock.calls[1]![0]).toEqual(autoFill.mock.calls[0]![0])
  expect(save).not.toHaveBeenCalled()
  expect(complete).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('polls real child progress while preserving newly typed answers and disables adoption/saving until it ends', async () => {
  vi.useFakeTimers()
  let current = reviewFixture()
  const autoFill = vi.fn(async (_input: CompleteInput) => {
    current = {
      ...current,
      autoFill: {
        jobId: 'automatic',
        status: 'running',
        error: '',
        submittedCalls: 1,
        totalBatches: 2,
        completedBatches: 0,
      },
    }
    return { jobId: 'automatic', parentJobId: 'parent' }
  })
  const { wrapper, save, button } = setup({ read: async () => structuredClone(current), autoFill })
  await flushPromises()
  const exposed = wrapper.vm as unknown as {
    tryAutoFill(): Promise<void>
    saveBeforeClose(): Promise<void>
  }
  await exposed.tryAutoFill()
  await flushPromises()
  expect(wrapper.get('[aria-label="AI建议任务进度"]').text()).toContain('已处理 0 / 2 批')
  await wrapper.findAll('textarea')[0]!.setValue('AI等待期间新输入的人工回答')
  expect(button('保存回答（不调用AI）').attributes('disabled')).toBeDefined()
  await expect(exposed.saveBeforeClose()).rejects.toThrow('AI建议任务尚未结束')
  current.autoFill = {
    jobId: 'automatic',
    status: 'succeeded',
    error: '',
    submittedCalls: 2,
    totalBatches: 2,
    completedBatches: 2,
  }
  current.questions[0]!.suggestion = {
    questionId: 'a',
    decision: 'answer',
    text: '不能覆盖新输入',
    inputFactIds: ['input-a'],
  }
  await vi.advanceTimersByTimeAsync(1600)
  await flushPromises()
  expect(wrapper.get('[aria-label="AI建议任务进度"]').text()).toContain('已处理 2 / 2 批')
  expect(wrapper.get('[aria-label="AI建议任务进度"]').text()).toContain('自动补齐累计提交 2 次请求')
  expect((wrapper.findAll('textarea')[0]!.element as HTMLTextAreaElement).value).toBe(
    'AI等待期间新输入的人工回答',
  )
  expect(
    wrapper
      .findAll('button')
      .find((button) => button.text() === '采用此建议')!
      .attributes('disabled'),
  ).toBeDefined()
  expect(save).not.toHaveBeenCalled()
  expect(autoFill).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})
it.each(['paused', 'needs-confirmation'] as const)(
  'keeps auto-fill $status errors and existing child recovery actions separate from the human task',
  async (status) => {
    const view = reviewFixture()
    view.autoFill = {
      jobId: 'automatic',
      status,
      error: '原AI建议任务需要确认',
      submittedCalls: 1,
      totalBatches: 2,
      completedBatches: 0,
    }
    const child: KnowledgeJob = {
      id: 'automatic',
      storeId: 'shop',
      kind: 'learn',
      status,
      revision: 1,
      createdAt: 1,
      updatedAt: 2,
      payload: { automaticFill: { parentJobId: 'parent' } },
      checkpoint: { state: status === 'needs-confirmation' ? 'submitted' : 'ready' },
      progress: { completed: 0, total: 2 },
      error: '原AI建议任务需要确认',
    }
    const jobAction = vi.fn(async (_input: KnowledgePipelineInput) => {})
    const { wrapper } = setup({ view, jobs: [child], jobAction })
    await flushPromises()
    expect(wrapper.get('[aria-label="AI建议任务进度"]').text()).toContain('原AI建议任务需要确认')
    const action = status === 'paused' ? '继续' : '明确重试此调用（可能重复计费）'
    await wrapper
      .findAll('button')
      .find((button) => button.text() === action)!
      .trigger('click')
    await flushPromises()
    expect(jobAction).toHaveBeenCalledWith(
      status === 'paused'
        ? { action: 'resume', storeId: 'shop', jobId: 'automatic' }
        : { action: 'resolve-uncertain', storeId: 'shop', jobId: 'automatic', decision: 'retry' },
    )
    wrapper.unmount()
  },
)

it('shows valid, unknown and unresolved suggestions separately without confirming unresolved answers', async () => {
  const view = reviewFixture()
  view.questions.push({
    ...structuredClone(view.questions[0]!),
    id: 'c',
    text: '第三项仍需人工核对',
    inputFactIds: ['input-c'],
  })
  view.autoFill = {
    jobId: 'automatic',
    status: 'succeeded',
    error: '',
    submittedCalls: 5,
    totalBatches: 3,
    completedBatches: 3,
    answerSuggestions: 1,
    unknownSuggestions: 1,
    unresolvedQuestions: 1,
  }
  view.questions[0]!.suggestion = {
    questionId: 'a',
    decision: 'answer',
    text: '有真实依据的合格建议',
    inputFactIds: ['input-a'],
  }
  view.questions[1]!.suggestion = {
    questionId: 'b',
    decision: 'keep-unknown',
    text: '该能力仍无法确认',
    inputFactIds: [],
  }
  view.questions[2]!.autoFillIssue = {
    questionId: 'c',
    reason: '引用资料不适用于本题SKU',
    batchIndex: 2,
  }
  const { wrapper, save, complete } = setup({ view })
  await flushPromises()
  const progress = wrapper.get('[aria-label="AI建议任务进度"]')
  expect(progress.text()).toContain('自动补齐尝试已结束，部分仍待人工')
  expect(progress.text()).toContain('有效补齐建议 1 项')
  expect(progress.text()).toContain('建议保留未知 1 项')
  expect(progress.text()).toContain('未取得合格建议 1 项')
  expect(progress.text()).toContain('自动补齐累计提交 5 次请求')
  expect(wrapper.get('[aria-label="自动补齐待人工问题"]').text()).toContain(
    '引用资料不适用于本题SKU',
  )
  expect(
    wrapper.findAll('select').map((input) => (input.element as HTMLSelectElement).value),
  ).toEqual(['pending', 'pending', 'pending'])
  const exposed = wrapper.vm as unknown as { saveBeforeClose(): Promise<void> }
  await exposed.saveBeforeClose()
  expect(save).not.toHaveBeenCalled()
  expect(complete).not.toHaveBeenCalled()
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '采用此建议')!
    .trigger('click')
  expect((wrapper.findAll('textarea')[0]!.element as HTMLTextAreaElement).value).toBe(
    '有真实依据的合格建议',
  )
  expect((wrapper.findAll('select')[2]!.element as HTMLSelectElement).value).toBe('pending')
  expect(save).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('keeps zero valid suggestions distinct from legacy unrecorded result counts', async () => {
  const view = reviewFixture()
  view.autoFill = {
    jobId: 'automatic',
    status: 'succeeded',
    error: '',
    submittedCalls: 2,
    totalBatches: 1,
    completedBatches: 1,
    answerSuggestions: 0,
    unknownSuggestions: 0,
    unresolvedQuestions: 2,
  }
  const result = setup({ view })
  await flushPromises()
  expect(result.wrapper.text()).toContain('自动补齐尝试已结束，没有取得合格建议')
  expect(result.wrapper.text()).toContain('有效补齐建议 0 项')
  expect(result.wrapper.get('[aria-label="AI建议任务进度"] strong').text()).not.toContain('待审核')
  result.wrapper.unmount()
  delete view.autoFill.answerSuggestions
  delete view.autoFill.unknownSuggestions
  delete view.autoFill.unresolvedQuestions
  const legacy = setup({ view })
  await flushPromises()
  expect(legacy.wrapper.text()).toContain('有效补齐建议 未记录 项')
  expect(legacy.wrapper.text()).not.toContain('没有取得合格建议')
  legacy.wrapper.unmount()
})

it('retains valid partial suggestions after failure and only explicitly corrects the current child', async () => {
  const view = reviewFixture()
  const referenceError = '自动补齐引用了未知或不适用的原料ID'
  view.autoFill = {
    jobId: 'automatic',
    status: 'failed',
    error: referenceError,
    submittedCalls: 2,
    totalBatches: 2,
    completedBatches: 1,
    answerSuggestions: 1,
    unknownSuggestions: 0,
    unresolvedQuestions: 0,
  }
  view.questions[0]!.suggestion = {
    questionId: 'a',
    decision: 'answer',
    text: '此前已保存的合格AI建议',
    inputFactIds: ['input-a'],
  }
  const child: KnowledgeJob = {
    id: 'automatic',
    storeId: 'shop',
    kind: 'learn',
    status: 'failed',
    revision: 2,
    createdAt: 1,
    updatedAt: 2,
    payload: { automaticFill: { parentJobId: 'parent' } },
    checkpoint: { stage: 'auto-fill', state: 'received', submittedCalls: 2 },
    progress: { completed: 1, total: 2 },
    error: referenceError,
  }
  const jobAction = vi.fn(async (_input: KnowledgePipelineInput) => {})
  const autoFill = vi.fn(async () => ({ jobId: 'new-child', parentJobId: 'parent' }))
  const { wrapper, save, complete, button } = setup({ view, jobs: [child], jobAction, autoFill })
  await flushPromises()
  expect(wrapper.text()).toContain('此前已保存的合格AI建议')
  expect(wrapper.text()).toContain('已处理 1 / 2 批')
  expect(wrapper.text()).toContain('合格不重发')
  expect(jobAction).not.toHaveBeenCalled()
  expect(autoFill).not.toHaveBeenCalled()
  await button('按具体引用约束修正（计费）').trigger('click')
  await flushPromises()
  expect(jobAction).toHaveBeenCalledTimes(1)
  expect(jobAction).toHaveBeenCalledWith({
    action: 'retry-received',
    storeId: 'shop',
    jobId: 'automatic',
  })
  expect(autoFill).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(complete).not.toHaveBeenCalled()
  wrapper.unmount()
})
