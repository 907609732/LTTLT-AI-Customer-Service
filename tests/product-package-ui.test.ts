import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import KnowledgeProductPackage from '../src/modules/knowledge/components/KnowledgeProductPackage.vue'
import KnowledgeJobProgress from '../src/modules/knowledge/components/KnowledgeJobProgress.vue'
import KnowledgeProductQuestions from '../src/modules/knowledge/components/KnowledgeProductQuestions.vue'
import {
  productHumanReviewViewSchema,
  type ProductHumanReviewView,
} from '../src/shared/contracts/product-human-review'
import type { KnowledgeJob } from '../src/shared/contracts/knowledge'
import {
  productKnowledgePackageSchema,
  imageLearningResultSchema,
  type ProductImageLearningView,
} from '../src/shared/contracts/product-knowledge'
import { projectProductLearningProgress } from '../src/shared/knowledge/product-learning-progress'
import type {
  ProductPackageView,
  ProductKnowledgeVersion,
} from '../src/shared/contracts/product-knowledge'
import type {
  ProductLearningEstimate,
  ProductOrganizeRead,
} from '../src/shared/contracts/knowledge-pipeline'
import { knowledgePipelineInputSchema } from '../src/shared/contracts/knowledge-pipeline'

/** 合成资料只验证交互与最终文本保全，不作为真实商品语义金标准。 */
function fixture(): ProductPackageView {
  const content = productKnowledgePackageSchema.parse({
    schemaVersion: 1,
    title: '隔离样品',
    coveredSkuIds: ['small'],
    inputs: [
      {
        id: 'input',
        text: '小号12cm；仅室内；禁止浸水；先断电再安装',
        kind: 'static',
        skuIds: ['small'],
        evidence: [{ kind: 'source', sourceId: 'source', revision: 1, fingerprint: 'hash' }],
      },
    ],
    sections: [
      {
        id: 'use',
        title: '使用',
        facts: [
          {
            id: 'fact',
            text: '尺寸12cm',
            skuIds: ['small'],
            inputFactIds: ['input'],
            conditions: ['仅室内'],
            exceptions: ['禁止浸水'],
            steps: ['先断电', '再安装'],
          },
        ],
      },
    ],
    coverage: [{ inputFactId: 'input', disposition: 'used', factIds: ['fact'] }],
  })
  const draft: ProductKnowledgeVersion = {
    id: 'draft',
    bindingId: 'binding',
    storeId: 'shop',
    productId: 'product',
    phase: 'draft',
    inputFingerprint: 'input-hash',
    contentHash: 'content-hash',
    content,
    validation: {
      status: 'passed',
      strategy: 'standard',
      errors: [],
      independentChecks: 1,
      repairs: 0,
      imageRevisits: 0,
    },
    createdAt: 100,
    review: null,
  }
  return {
    state: {
      revision: 1,
      draftVersionId: 'draft',
      publishedVersionId: null,
      authoritative: false,
      withdrawn: false,
    },
    draft,
    published: null,
  }
}
function setup(
  overrides: {
    load?: () => Promise<ProductPackageView>
    save?: () => Promise<ProductPackageView>
    history?: () => Promise<ProductKnowledgeVersion[]>
    unlimitedCalls?: boolean
    autoRetry?: boolean
    images?: () => Promise<ProductImageLearningView[]>
    reviewRead?: () => Promise<ProductHumanReviewView>
    reviewOrganize?: (
      jobId: string,
      input: { expectedReviewRevision: number; sourceFingerprint: string; requestId: string },
    ) => Promise<{ jobId: string; parentJobId: string }>
    reviewOrganizeRead?: (jobId: string) => Promise<ProductOrganizeRead>
    reviewOrganizeSave?: (
      jobId: string,
      input: { expectedJobRevision: number; text: string },
    ) => Promise<{ jobId: string; revision: number }>
    reviewOrganizeApprove?: (jobId: string) => Promise<{
      jobId: string
      publishedVersionId: string
      previousPublishedVersionId: string | null
    }>
    reviewOrganizeWithdraw?: (jobId: string) => Promise<{ jobId: string; withdrawn: true }>
  } = {},
) {
  const view = fixture()
  const load = vi.fn(overrides.load ?? (async () => view))
  const publish = vi.fn(async () => view)
  const start = vi.fn(async () => ({ jobId: 'job' }))
  const withdraw = vi.fn(async () => view)
  const rollback = vi.fn(async () => view)
  const estimate: ProductLearningEstimate = {
    estimateId: 'estimate',
    bindingId: 'binding',
    mode: 'standard',
    inputFingerprint: 'input-hash',
    imagesReused: 2,
    expectedCalls: 2,
    maxCalls: 4,
    cachedResult: false,
    stages: { image: 0, fusion: 1, validation: 1, repair: 2, revisit: 0 },
    warnings: [],
    sources: 2,
    images: 2,
    characters: 100,
    estimatedTokens: 200,
    message: '本地估算，真实费用未知',
    unlimitedCalls: overrides.unlimitedCalls,
    autoRetry: overrides.autoRetry,
  }
  const estimateRequest = vi.fn(async () => estimate)
  const wrapper = mount(KnowledgeProductPackage, {
    props: {
      binding: {
        id: 'binding',
        storeId: 'shop',
        productId: 'product',
        canonicalId: 'canonical',
        skuId: '',
        title: '隔离样品',
        revision: 1,
        active: true,
        updatedAt: 1,
      },
      jobs: [],
      unlimitedCalls: overrides.unlimitedCalls,
      autoRetry: overrides.autoRetry,
      load,
      history: overrides.history ?? (async () => []),
      images: overrides.images ?? (async () => []),
      save: overrides.save ?? (async () => view),
      publish,
      withdraw,
      rollback,
      estimate: estimateRequest,
      start,
      jobAction: async () => undefined,
      reviewRead: overrides.reviewRead,
      reviewOrganize: overrides.reviewOrganize,
      reviewOrganizeRead: overrides.reviewOrganizeRead,
      reviewOrganizeSave: overrides.reviewOrganizeSave,
      reviewOrganizeApprove: overrides.reviewOrganizeApprove,
      reviewOrganizeWithdraw: overrides.reviewOrganizeWithdraw,
    },
  })
  const button = (text: string) => wrapper.findAll('button').find((node) => node.text() === text)!
  return { wrapper, button, view, publish, start, load, withdraw, rollback, estimateRequest }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}
it('shows all conditions, exceptions, units, ordered steps and SKU in the shared runtime preview', async () => {
  const { wrapper } = setup()
  await flushPromises()
  const text = wrapper.get('[data-testid="package-preview"]').text()
  for (const expected of ['12cm', '仅室内', '禁止浸水', 'small', '1. 先断电', '2. 再安装'])
    expect(text).toContain(expected)
  expect(text).not.toContain('input-hash')
  expect(text).not.toContain('content-hash')
  wrapper.unmount()
})
it('does not submit paid learning until its actual call budget is explicitly confirmed', async () => {
  const { wrapper, button, start } = setup()
  await flushPromises()
  expect(start).not.toHaveBeenCalled()
  await button('重新训练…').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('最多 4 次')
  expect(wrapper.text()).toContain('本地估算')
  expect(start).not.toHaveBeenCalled()
  await button('确认预算并开始').trigger('click')
  await flushPromises()
  expect(start).toHaveBeenCalledTimes(1)
  expect(start).toHaveBeenCalledWith('estimate')
  wrapper.unmount()
})
it('keeps old estimates finite and freezes explicit unlimited/retry choices for new learning', async () => {
  const parsed = knowledgePipelineInputSchema.parse({
    action: 'product-estimate',
    storeId: 'shop',
    bindingId: 'binding',
  })
  expect(parsed).toMatchObject({ unlimitedCalls: false, autoRetry: false })
  const { wrapper, button, start, estimateRequest } = setup({
    unlimitedCalls: true,
    autoRetry: true,
  })
  await flushPromises()
  await button('重新训练…').trigger('click')
  await flushPromises()
  expect(estimateRequest).toHaveBeenCalledWith('standard', false, {
    unlimitedCalls: true,
    autoRetry: true,
    collectQuestions: true,
  })
  expect(wrapper.text()).toContain('不限制调用次数')
  expect(wrapper.text()).toContain('JSON语法或字段结构错误会带具体约束自动纠正1次，再错反馈')
  expect(wrapper.text()).toContain('其他明确返回异常按安全策略最多3次')
  expect(wrapper.text()).toContain('已知截断只在有安全扩容空间时重试，无空间不原样重发')
  expect(wrapper.text()).not.toContain('明确格式或返回错误最多重试3次')
  expect(wrapper.text()).toContain('连接中断、结果未知不自动重发')
  expect(wrapper.text()).not.toContain('最多 4 次')
  expect(start).not.toHaveBeenCalled()
  await button('确认预算并开始').trigger('click')
  await flushPromises()
  expect(start).toHaveBeenCalledTimes(1)
  expect(start).toHaveBeenCalledWith('estimate')
  wrapper.unmount()
})
it('labels first-time product training clearly and still requires budget confirmation', async () => {
  const view = fixture()
  view.draft = null
  view.state.draftVersionId = null
  const { wrapper, button, start } = setup({ load: async () => view })
  await flushPromises()
  expect(button('开始商品训练…').exists()).toBe(true)
  expect(wrapper.text()).toContain('确认预算后才开始训练')
  expect(start).not.toHaveBeenCalled()
  await button('开始商品训练…').trigger('click')
  await flushPromises()
  expect(wrapper.find('[aria-label="确认学习预算"]').exists()).toBe(true)
  expect(start).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('requires a separate content review action before publishing and cannot provide a forged certificate', async () => {
  const { wrapper, button, publish } = setup()
  await flushPromises()
  await button('审核整包…').trigger('click')
  expect(publish).not.toHaveBeenCalled()
  await button('确认人工审核并发布').trigger('click')
  await flushPromises()
  expect(publish).toHaveBeenCalledTimes(1)
  expect(publish).toHaveBeenCalledWith('draft', 1, false)
  wrapper.unmount()
})
it('keeps edited knowledge when saving fails and propagates failure to the window close guard', async () => {
  const { wrapper } = setup({
    save: async () => {
      throw Error('来源已变化')
    },
  })
  await flushPromises()
  await wrapper.get('textarea').setValue('人工整理12cm')
  const exposed = wrapper.vm as unknown as { saveBeforeClose(): Promise<void> }
  await expect(exposed.saveBeforeClose()).rejects.toThrow('来源已变化')
  expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('人工整理12cm')
  wrapper.unmount()
})
it('locks editing during a delayed button save and makes close guards await the same CAS request', async () => {
  const request = deferred<ProductPackageView>()
  const save = vi.fn(() => request.promise)
  const { wrapper, button } = setup({ save })
  await flushPromises()
  await wrapper.get('textarea').setValue('人工整理12cm')
  await button('保存新草稿').trigger('click')
  const exposed = wrapper.vm as unknown as { saveBeforeClose(): Promise<void> }
  let closed = false
  const closing = exposed.saveBeforeClose().then(() => (closed = true))
  const anotherClosing = exposed.saveBeforeClose()
  await flushPromises()
  expect(save).toHaveBeenCalledTimes(1)
  expect(closed).toBe(false)
  expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined()
  for (const control of wrapper.findAll('fieldset textarea, fieldset input'))
    expect(control.element.matches(':disabled')).toBe(true)
  expect(button('重新训练…').attributes('disabled')).toBeDefined()
  const saved = fixture()
  saved.state.revision = 2
  saved.draft!.content.sections[0]!.facts[0]!.text = '人工整理12cm'
  request.resolve(saved)
  await Promise.all([closing, anotherClosing])
  await flushPromises()
  expect(closed).toBe(true)
  expect(save).toHaveBeenCalledTimes(1)
  expect(wrapper.get('fieldset').attributes('disabled')).toBeUndefined()
  expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('人工整理12cm')
  await wrapper.setProps({ readOnly: true })
  expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined()
  wrapper.unmount()
})
it('locks editing for a direct close save and keeps the draft after its shared delayed failure', async () => {
  const request = deferred<ProductPackageView>()
  const save = vi.fn(() => request.promise)
  const { wrapper, button } = setup({ save })
  await flushPromises()
  await wrapper.get('textarea').setValue('保存失败仍保留12cm')
  const exposed = wrapper.vm as unknown as { saveBeforeClose(): Promise<void> }
  const closing = exposed.saveBeforeClose()
  const anotherClosing = exposed.saveBeforeClose()
  const failed = expect(closing).rejects.toThrow('延迟保存失败')
  const anotherFailed = expect(anotherClosing).rejects.toThrow('延迟保存失败')
  await flushPromises()
  expect(save).toHaveBeenCalledTimes(1)
  expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined()
  expect(button('保存新草稿').attributes('disabled')).toBeDefined()
  request.reject(Error('延迟保存失败'))
  await Promise.all([failed, anotherFailed])
  await flushPromises()
  expect(wrapper.get('fieldset').attributes('disabled')).toBeUndefined()
  expect(button('保存新草稿').attributes('disabled')).toBeUndefined()
  expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('保存失败仍保留12cm')
  wrapper.unmount()
})
it('keeps dirty knowledge before withdrawal or historical restore, including synthetic handler calls', async () => {
  const view = fixture()
  view.published = structuredClone(view.draft!)
  view.published.id = 'published'
  view.published.phase = 'published'
  view.state.publishedVersionId = view.published.id
  const previous = structuredClone(view.published)
  previous.id = 'previous'
  const { wrapper, button, withdraw, rollback } = setup({
    load: async () => view,
    history: async () => [previous],
  })
  await flushPromises()
  await button('历史版本').trigger('click')
  await flushPromises()
  await button('撤回正式包…').trigger('click')
  await wrapper.get('textarea').setValue('仍需保留的人工草稿12cm')
  for (const label of ['撤回正式包…', '确认撤回', '核验来源并恢复为新正式版本'])
    expect(button(label).attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('请先保存当前草稿，再撤回或恢复正式版本')
  // 程序派发事件可绕过浏览器禁用态，处理函数仍须独立保护未保存内容。
  for (const label of ['确认撤回', '核验来源并恢复为新正式版本']) {
    button(label).element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
  }
  expect(withdraw).not.toHaveBeenCalled()
  expect(rollback).not.toHaveBeenCalled()
  expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe(
    '仍需保留的人工草稿12cm',
  )
  wrapper.unmount()
})
it('shows protected condition changes and requires explicit review for a newly learned draft too', async () => {
  const view = fixture()
  view.published = structuredClone(view.draft!)
  view.published.id = 'published'
  view.published.phase = 'published'
  view.published.content.sections[0]!.facts[0]!.protected = true
  view.published.content.sections[0]!.facts[0]!.conditions = ['仅12V']
  view.draft!.content.sections[0]!.facts[0]!.protected = true
  view.draft!.content.sections[0]!.facts[0]!.conditions = ['仅24V']
  view.state.publishedVersionId = 'published'
  const { wrapper, button, publish } = setup({ load: async () => view })
  await flushPromises()
  const differences = wrapper.get('[aria-label="冲突与失效"]').text()
  for (const expected of ['人工保护', '数值', '仅12V', '仅24V', '禁止浸水', '步骤1：先断电'])
    expect(differences).toContain(expected)
  await button('审核整包…').trigger('click')
  expect(button('确认人工审核并发布').attributes('disabled')).toBeDefined()
  expect(publish).not.toHaveBeenCalled()
  await wrapper.get('.package-confirm input[type="checkbox"]').setValue(true)
  await button('确认人工审核并发布').trigger('click')
  await flushPromises()
  expect(publish).toHaveBeenCalledWith('draft', 1, true)
  wrapper.unmount()
})
it('keeps legacy answer-learning tasks separate from package learning state', async () => {
  const { wrapper } = setup()
  await flushPromises()
  const legacyJob = {
    id: 'legacy',
    storeId: 'shop',
    kind: 'learn' as const,
    status: 'failed' as const,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    payload: { bindingIds: ['binding'] },
    checkpoint: {},
    progress: { completed: 0, total: 36 },
    error: '旧问答失败',
  }
  await wrapper.setProps({ jobs: [legacyJob] })
  expect(wrapper.text()).toContain('待审核')
  expect(wrapper.text()).not.toContain('学习失败')
  expect(wrapper.find('.knowledge-job-progress').exists()).toBe(false)
  await wrapper.setProps({
    jobs: [
      {
        ...legacyJob,
        id: 'package',
        status: 'running',
        payload: { ...legacyJob.payload, productLearning: true },
        checkpoint: { stage: 'image' },
      },
    ],
  })
  expect(wrapper.text()).toContain('图片学习中')
  wrapper.unmount()
})
it.each(['failed', 'cancelled'] as const)(
  'keeps the full-package %s task selected after a newer successful image-only review',
  async (status) => {
    const { wrapper } = setup()
    await flushPromises()
    const full: KnowledgeJob = {
      id: 'full-package',
      kind: 'learn',
      storeId: 'shop',
      status,
      revision: 2,
      createdAt: 1,
      updatedAt: 2,
      payload: { productLearning: true, bindingId: 'binding' },
      checkpoint: { stage: 'fusion', state: 'received', submittedCalls: 40, totalRetries: 7 },
      progress: { completed: 33, total: null },
      error: '整件任务未完成',
    }
    const single: KnowledgeJob = {
      ...full,
      id: 'image-only',
      status: 'succeeded',
      revision: 3,
      payload: { ...full.payload, imagesOnly: true },
      checkpoint: { stage: 'done', submittedCalls: 1, totalRetries: 0 },
      createdAt: 3,
      updatedAt: 4,
      error: '',
    }
    await wrapper.setProps({ jobs: [single, full] })
    await flushPromises()
    expect(wrapper.getComponent(KnowledgeJobProgress).props('job').id).toBe('full-package')
    const header = wrapper.get('.product-package > header').text()
    expect(header).toContain(status === 'cancelled' ? '学习已取消' : '学习失败')
    expect(header).not.toContain('待审核')
    expect(header).not.toContain('图片学习完成')
    expect(wrapper.text()).toContain('图片完成表示模型处理完成，语义仍须审核')
    wrapper.unmount()
  },
)
it('shows image-only results without declaring a full package ready for review', async () => {
  const view = fixture()
  view.draft = null
  view.state.draftVersionId = null
  const result = {
    ...imageLearningResultSchema.parse({
      schemaVersion: 1,
      id: 'only-pixels',
      cacheKey: 'a'.repeat(64),
      contentHash: 'b'.repeat(64),
      assetId: 'asset',
      promptVersion: 'prompt',
      preprocessingVersion: 'tiles',
      modelFingerprint: 'model',
      status: 'complete',
      finishReason: 'stop',
      rawResponse: '{}',
      result: { facts: [{ text: '仍需核对的品牌文字', kind: 'visible' }], unknowns: [] },
      createdAt: 1,
    }),
    displaySources: [
      { sourceId: 'source', imagePath: 'images/carousel_01.jpg', label: 'carousel:1:', skuIds: [] },
    ],
  }
  const { wrapper } = setup({ load: async () => view, images: async () => [result] })
  await flushPromises()
  await wrapper.setProps({
    jobs: [
      {
        id: 'single',
        kind: 'learn',
        storeId: 'shop',
        status: 'succeeded',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
        payload: { productLearning: true, bindingId: 'binding', imagesOnly: true },
        checkpoint: { stage: 'done' },
        progress: { completed: 1, total: 1 },
        error: '',
      },
    ],
  })
  await flushPromises()
  expect(wrapper.get('.product-package > header').text()).toContain('未学习')
  expect(wrapper.findComponent(KnowledgeJobProgress).exists()).toBe(false)
  expect(wrapper.get('.package-image-result summary').text()).toContain('轮播图 1')
  expect(wrapper.get('.package-image-result').text()).toContain('仍需核对的品牌文字')
  wrapper.unmount()
})
it.each([
  { status: 'needs-confirmation', label: '学习等待确认', state: 'submitted' },
  { status: 'paused', label: '学习已暂停', state: 'ready' },
  { status: 'failed', label: '学习失败', state: 'received' },
] as const)('shows $label instead of an image stage for a $status job at 3/32', async (state) => {
  const view = fixture()
  view.draft = null
  view.state.draftVersionId = null
  const { wrapper } = setup({ load: async () => view })
  await flushPromises()
  const job: KnowledgeJob = {
    id: 'product-learning',
    storeId: 'shop',
    kind: 'learn',
    status: state.status,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    payload: { productLearning: true, bindingId: 'binding' },
    checkpoint: { stage: 'image', state: state.state },
    progress: { completed: 3, total: 32 },
    error:
      state.status === 'failed'
        ? '已收到模型响应元数据，但没有有效正文（结束状态：length；输出4096 token）'
        : 'ai_empty_content',
  }
  await wrapper.setProps({ jobs: [job] })
  await flushPromises()
  const header = wrapper.get('.product-package > header').text()
  expect(header).toContain(state.label)
  expect(header).not.toContain('未学习')
  expect(header).not.toContain('图片学习中')
  expect(wrapper.get('.progress-heading strong').text()).toBe(state.label)
  expect(wrapper.get('.progress-heading').text()).toContain('3 / 32')
  expect(wrapper.get('.knowledge-job-progress').text()).toContain(job.error)
  expect(wrapper.find('.progress-spinner').exists()).toBe(false)
  const compact = mount(KnowledgeJobProgress, { props: { job, pending: false, compact: true } })
  expect(compact.get('.progress-heading strong').text()).toBe(state.label)
  expect(compact.find('.progress-spinner').exists()).toBe(false)
  compact.unmount()
  wrapper.unmount()
})
it('shows actual submissions and retries for unlimited jobs without an estimated hard cap', () => {
  const job: KnowledgeJob = {
    id: 'unlimited',
    storeId: 'shop',
    kind: 'learn',
    status: 'running',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    payload: { productLearning: true, unlimitedCalls: true, autoRetry: true },
    checkpoint: { stage: 'image', submittedCalls: 41, totalRetries: 3 },
    progress: { completed: 21, total: null },
    error: '',
  }
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.get('.progress-heading').text()).toContain('已提交 41 次')
  expect(wrapper.get('.progress-heading').text()).toContain('自动重试 3 次')
  expect(wrapper.get('.progress-heading').text()).toContain('不限次数')
  expect(wrapper.get('.progress-heading').text()).not.toContain('21 /')
  expect(wrapper.get('progress').attributes('value')).toBeUndefined()
  wrapper.unmount()
})
it('shows preserved named 27/33 image results separately from failed fusion and unfinished review', async () => {
  const images = Array.from({ length: 27 }, (_, index) => ({
    sourceId: `source-${index}`,
    imagePath: `images/carousel_${index + 1}.jpg`,
    skuIds: [] as string[],
    cacheKey: (index + 1).toString(16).padStart(64, '0'),
    contentHash: (index + 1).toString(16).padStart(64, '0'),
    tileAssetIds: ['tile'],
  }))
  const locations = [
    ...images,
    ...images.slice(0, 6).map((image, index) => ({
      ...image,
      sourceId: `extra-${index}`,
      imagePath: `images/sku_${index}.jpg`,
      skuIds: [`sku-${index}`],
    })),
  ]
  const results = images.map((image, index) => ({
    ...imageLearningResultSchema.parse({
      schemaVersion: 1,
      id: `result-${index}`,
      cacheKey: image.cacheKey,
      contentHash: image.contentHash,
      assetId: `asset-${index}`,
      promptVersion: 'prompt',
      preprocessingVersion: 'tiles',
      modelFingerprint: 'model',
      status: 'complete',
      finishReason: 'stop',
      rawResponse: '完整识别返回',
      result: { facts: [{ kind: 'visible', text: `第${index + 1}张的保留事实` }], unknowns: [] },
      createdAt: 1,
    }),
    displaySources: locations
      .filter((location) => location.cacheKey === image.cacheKey)
      .map((location) => ({ ...location, label: '当前来源' })),
  }))
  const job: KnowledgeJob = {
    id: 'job',
    kind: 'learn',
    storeId: 'shop',
    status: 'failed',
    revision: 1,
    createdAt: 1,
    updatedAt: 2,
    payload: {
      productLearning: true,
      bindingId: 'binding',
      mode: 'standard',
      unlimitedCalls: true,
      images,
      imageBindings: locations,
      batchInputIds: Array.from({ length: 11 }, () => ['input']),
    },
    checkpoint: {
      stage: 'fusion',
      state: 'received',
      image: { imageIndex: 27, tileIndex: 0 },
      submittedCalls: 40,
      totalRetries: 7,
      modelElapsedMs: 1355000,
      responseOutputTokens: 4096,
      batchIndex: 0,
      batches: [],
      independentChecks: 0,
    },
    progress: { completed: 33, total: null },
    error: 'length',
  }
  job.productLearningProgress = projectProductLearningProgress(job, results, locations)!
  const { wrapper } = setup({ images: async () => results })
  await flushPromises()
  await wrapper.setProps({ jobs: [job] })
  await flushPromises()
  const progress = wrapper.get('.knowledge-job-progress').text()
  for (const text of [
    '27 / 27',
    '33 个来源位置',
    '复用 6 个位置',
    '第 1 / 11 批',
    '尚未到待审核',
    '已提交 40 次',
    '自动重试 7 次',
    '22分35秒',
  ])
    expect(progress).toContain(text)
  expect(wrapper.findAll('.learning-stages > div')[2]!.text()).toContain('未开始')
  const cards = wrapper.findAll('.package-image-result')
  expect(cards).toHaveLength(27)
  expect(cards[0]!.get('summary').text()).toContain('轮播图 1')
  expect(cards[0]!.get('summary').text()).toContain('图片学习完成')
  expect((cards[0]!.element as HTMLDetailsElement).open).toBe(false)
  expect(cards[0]!.text()).toContain('images/carousel_1.jpg')
  expect(cards[0]!.text()).toContain('第1张的保留事实')
  expect(cards[0]!.text()).toContain('images/sku_0.jpg')
  wrapper.unmount()
})
it('keeps malformed legacy checkpoints readable without starting a retry or crashing', () => {
  const job: KnowledgeJob = {
    id: 'legacy-null',
    kind: 'learn',
    storeId: 'shop',
    status: 'needs-confirmation',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    payload: { productLearning: true },
    checkpoint: null as unknown as Record<string, unknown>,
    progress: { completed: 0, total: null },
    error: '历史检查点异常',
  }
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.text()).toContain('学习等待确认')
  expect(wrapper.emitted('action')).toBeUndefined()
  wrapper.unmount()
})

/** 当前批恢复只改变明确动作说明；手动计数由真正提交的主进程检查点提供。 */
function correctionJob(stage = 'validation', mode = 'standard'): KnowledgeJob {
  const job: KnowledgeJob = {
    id: 'manual-correction',
    kind: 'learn',
    storeId: 'shop',
    status: 'failed',
    revision: 1,
    createdAt: 1,
    updatedAt: 2,
    payload: {
      productLearning: true,
      unlimitedCalls: true,
      images: [],
      imageBindings: [],
      mode,
      batchInputIds: [['first'], ['second'], ['third'], ['current']],
    },
    checkpoint: {
      stage,
      state: 'received',
      batchIndex: 3,
      batches: [{}, {}, {}],
      content: stage === 'validation' ? { title: '待修正本批' } : undefined,
      submittedCalls: 40,
      totalRetries: 7,
      manualRegenerations: 2,
    },
    progress: { completed: 20, total: null },
    error: 'SKU适用范围仍需修正',
  }
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  return job
}
it.each(['fusion', 'repair', 'validation'])(
  'explains paid batch correction for failed %s and keeps manual/automatic counts separate',
  async (stage) => {
    const job = correctionJob(stage)
    const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: true } })
    const button = wrapper
      .findAll('button')
      .find((node) => node.text() === '修正并重新生成本批（会计费）')!
    expect(button.exists()).toBe(true)
    expect(button.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('已完成的图片和此前已完成批次会保留')
    expect(wrapper.text()).toContain('生成与独立校验两个模型请求')
    expect(wrapper.text()).toContain(
      'JSON语法或字段结构错误会带具体约束自动纠正1次，纠正请求会计费，再错反馈',
    )
    expect(wrapper.text()).toContain('其他明确返回异常按安全策略最多3次')
    expect(wrapper.text()).toContain('不保证一次通过，不会自动发布')
    expect(wrapper.get('.progress-heading').text()).toContain('已提交 40 次')
    expect(wrapper.get('.progress-heading').text()).toContain('自动重试 7 次')
    expect(wrapper.get('.progress-heading').text()).toContain('手动修正 2 次')
    expect(wrapper.emitted('action')).toBeUndefined()
    await wrapper.setProps({ pending: false })
    await button.trigger('click')
    expect(wrapper.emitted('action')).toEqual([
      [{ action: 'retry-received', storeId: 'shop', jobId: 'manual-correction' }],
    ])
    expect(wrapper.get('.progress-heading').text()).toContain('手动修正 2 次')
    wrapper.unmount()
  },
)
it('keeps quick correction, image fragments, global checking and old learning actions distinct', async () => {
  const job = correctionJob('fusion', 'quick')
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.text()).not.toContain('生成与独立校验两个模型请求')
  job.payload.imagesOnly = true
  job.checkpoint.stage = 'image'
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  await wrapper.setProps({ job: { ...job } })
  expect(wrapper.text()).toContain('重新生成本片段（会计费）')
  expect(wrapper.text()).not.toContain('修正并重新生成本批')
  job.payload.imagesOnly = false
  job.checkpoint.stage = 'validation'
  job.checkpoint.batchIndex = 4
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  await wrapper.setProps({ job: { ...job } })
  expect(wrapper.text()).toContain('重新校验（会计费）')
  expect(wrapper.text()).toContain('只重新运行跨批独立校验，不重新生成已完成批次')
  expect(wrapper.text()).not.toContain('修正并重新生成本批')
  job.payload = {}
  delete job.productLearningProgress
  await wrapper.setProps({ job: { ...job }, compact: true })
  expect(wrapper.text()).toContain('重试（计费）')
  expect(wrapper.text()).not.toContain('手动修正')
  expect(wrapper.emitted('action')).toBeUndefined()
  wrapper.unmount()
})
it('keeps unknown submissions outside paid batch correction and defaults old manual counts to zero', async () => {
  const job = correctionJob()
  delete job.checkpoint.manualRegenerations
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.get('.progress-heading').text()).toContain('新版手动修正 0 次')
  job.status = 'needs-confirmation'
  job.checkpoint.state = 'submitted'
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  await wrapper.setProps({ job: { ...job } })
  expect(wrapper.findAll('button').some((button) => button.text().includes('重新生成本批'))).toBe(
    false,
  )
  expect(wrapper.emitted('action')).toBeUndefined()
  wrapper.unmount()
})
it.each([5, 13])(
  'labels the failed fifth candidate and four passed batches separately out of %i',
  (total) => {
    const job = correctionJob()
    job.payload.batchInputIds = Array.from({ length: total }, (_, index) => [`input-${index}`])
    job.checkpoint.batchIndex = 4
    job.checkpoint.batches = [{}, {}, {}, {}]
    job.checkpoint.independentChecks = 7
    job.checkpoint.submittedCalls = 18
    job.productLearningProgress = projectProductLearningProgress(job, [])!
    const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
    const stages = wrapper.findAll('.learning-stages > div')
    expect(stages[1]!.text()).toContain(`第 5 / ${total} 批 · 已停止`)
    expect(stages[1]!.text()).toContain(`已生成候选 5 / ${total} 批`)
    expect(stages[1]!.text()).not.toContain('已完成')
    expect(stages[2]!.text()).toContain(`已通过独立校验 4 / ${total} 批`)
    expect(stages[2]!.text()).toContain('已记录 7 次检查，不代表通过或模型请求总数')
    expect(stages[3]!.text()).toContain('尚未到待审核')
    expect(wrapper.get('.progress-heading').text()).toContain('已提交 18 次')
    expect(wrapper.emitted('action')).toBeUndefined()
    wrapper.unmount()
  },
)
it('does not label quick or missing old batch evidence as independently validated', async () => {
  const job = correctionJob('fusion', 'quick')
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.text()).toContain('快速模式未作独立校验')
  expect(wrapper.text()).not.toContain('已通过独立校验')
  job.payload.mode = 'standard'
  delete job.checkpoint.batches
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  await wrapper.setProps({ job: { ...job } })
  expect(wrapper.text()).toContain('已通过批次未记录')
  expect(wrapper.text()).not.toContain('已通过独立校验 0')
  wrapper.unmount()
})
it.each(['fusion', 'repair'])(
  'explains using the existing received result for the old unclear failure at %s without promising success',
  async (stage) => {
    const job = correctionJob(stage)
    job.error = '图片待核实限制未按unclear保留：原图待核实限制尚须核对'
    job.productLearningProgress = projectProductLearningProgress(job, [])!
    const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
    const button = wrapper.findAll('button').find((node) => node.text() === '使用已返回结果继续')!
    expect(button.exists()).toBe(true)
    expect(wrapper.text()).toContain('在本机整理已有返回，不重复生成本批')
    expect(wrapper.text()).toContain('本机核验不通过会停止')
    expect(wrapper.text()).toContain('后续独立校验及剩余批次仍会计费，未通过不能发布')
    expect(wrapper.text()).not.toContain('修正并重新生成本批')
    expect(wrapper.findAll('.learning-stages > div')[3]!.text()).toContain('尚未到待审核')
    expect(wrapper.emitted('action')).toBeUndefined()
    await button.trigger('click')
    expect(wrapper.emitted('action')).toEqual([
      [{ action: 'retry-received', storeId: 'shop', jobId: 'manual-correction' }],
    ])
    expect(wrapper.get('.progress-heading').text()).toContain('新版手动修正 2 次')
    wrapper.unmount()
  },
)
it('never offers reuse of an unknown submitted response even if the old unclear error text remains', () => {
  const job = correctionJob('fusion')
  job.status = 'needs-confirmation'
  job.checkpoint.state = 'submitted'
  job.error = '图片待核实限制未按unclear保留：旧错误不授权重放未知提交'
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.findAll('button').some((button) => button.text() === '使用已返回结果继续')).toBe(
    false,
  )
  expect(wrapper.emitted('action')).toBeUndefined()
  wrapper.unmount()
})
it('offers explicit old-job collection upgrade instead of repeatedly retrying the old candidate, but never for unknown submissions', async () => {
  const job = correctionJob('validation')
  job.checkpoint.responseMetadata = { finishReason: 'stop' }
  job.error = '独立校验仍未通过，已停止自动修订：机器hash与字段细节'
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  const upgrade = wrapper
    .findAll('button')
    .find((button) => button.text() === '继续处理剩余资料，最后统一补充')!
  expect(upgrade.exists()).toBe(true)
  expect(wrapper.text()).not.toContain('修正并重新生成本批（会计费）')
  expect(
    wrapper
      .findAll('p.progress-note')
      .some((note) => note.text().includes('本批疑问已保留，可继续处理其余资料')),
  ).toBe(true)
  const detail = wrapper
    .findAll('details')
    .find((detail) => detail.text().includes('查看本批校验细节'))!
  expect((detail.element as HTMLDetailsElement).open).toBe(false)
  expect(detail.text()).toContain(job.error)
  expect(wrapper.findAll('progress')).toHaveLength(1)
  expect(wrapper.get('progress').attributes('value')).toBe('0')
  expect(wrapper.emitted('action')).toBeUndefined()
  await upgrade.trigger('click')
  expect(wrapper.emitted('action')).toEqual([
    [{ action: 'product-collect-questions', storeId: 'shop', jobId: job.id, expectedRevision: 1 }],
  ])
  job.checkpoint.collectQuestions = true
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  await wrapper.setProps({ job: { ...job } })
  expect(
    wrapper.findAll('button').some((button) => button.text().includes('继续处理剩余资料')),
  ).toBe(false)
  job.status = 'needs-confirmation'
  job.checkpoint.state = 'submitted'
  await wrapper.setProps({ job: { ...job } })
  expect(
    wrapper.findAll('button').some((button) => button.text().includes('继续处理剩余资料')),
  ).toBe(false)
  wrapper.unmount()
})
it('keeps technical errors visible even when a legacy task has a received stop response', () => {
  const job = correctionJob('validation')
  job.checkpoint.responseMetadata = { finishReason: 'stop' }
  job.error = 'ai_bad_json:返回不是JSON，来源校验尚未完成'
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.findAll('p.progress-note').some((note) => note.text() === job.error)).toBe(true)
  expect(
    wrapper.findAll('details').some((detail) => detail.text().includes('查看本批校验细节')),
  ).toBe(false)
  wrapper.unmount()
})
it('shows collection progress and human waiting separately from validation and preserves technical faults', async () => {
  const job = correctionJob('fusion')
  job.payload.collectQuestions = true
  job.payload.previousSubmittedCalls = 19
  job.payload.humanRound = 1
  job.status = 'running'
  job.checkpoint.submittedCalls = 2
  job.checkpoint.batchIndex = 3
  job.checkpoint.batchResults = [{ batchIndex: 0 }, { batchIndex: 1 }, { batchIndex: 2 }]
  job.checkpoint.humanReview = {
    schemaVersion: 1,
    revision: 1,
    sourceFingerprint: 'fingerprint',
    phase: 'collecting',
    round: 1,
    questions: [],
    answers: [],
  }
  job.error = '不能逐批冒充商家问题的长机器错误'
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.text()).toContain('资料处理 3 / 4 批，处理不代表校验通过')
  expect(wrapper.text()).toContain('先处理全部资料，结束后统一补充')
  expect(wrapper.text()).not.toContain(job.error)
  expect(wrapper.get('.progress-heading').text()).toContain(
    '本轮已提交 2 次 · 此前 19 次 · 累计 21 次',
  )
  job.status = 'paused'
  job.checkpoint.stage = 'human'
  job.checkpoint.batchIndex = 4
  job.checkpoint.humanReview = {
    ...(job.checkpoint.humanReview as Record<string, unknown>),
    phase: 'awaiting-answers',
  }
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  await wrapper.setProps({ job: { ...job } })
  expect(wrapper.get('.progress-heading strong').text()).toBe('资料处理完成，待人工补充')
  expect(wrapper.findAll('button').some((button) => button.text() === '继续')).toBe(false)
  job.status = 'failed'
  job.checkpoint.stage = 'fusion'
  job.error = 'ai_http_401:连接鉴权失败'
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  await wrapper.setProps({ job: { ...job } })
  expect(wrapper.text()).toContain(job.error)
  wrapper.unmount()
})
it('does not open a collecting question panel for a successfully reused whole package without human review', async () => {
  const { wrapper } = setup()
  await flushPromises()
  const job = correctionJob('done')
  job.status = 'succeeded'
  job.payload.collectQuestions = true
  job.payload.reusedVersionId = 'existing-whole-package'
  job.payload.bindingId = 'binding'
  delete job.payload.batchInputIds
  delete job.checkpoint.batchInputIds
  delete job.checkpoint.batchResults
  delete job.checkpoint.humanReview
  job.checkpoint.batches = []
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  const reviewRead = vi.fn(async () => {
    throw Error('成功整包复用不应请求问题正文')
  })
  await wrapper.setProps({ jobs: [job], reviewRead })
  await flushPromises()
  expect(wrapper.find('[aria-label="集中人工补充"]').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('仍在处理资料')
  expect(reviewRead).not.toHaveBeenCalled()
  wrapper.unmount()
})
it.each(
  ['模型返回JSON不符合结构契约：字段类型错误', '模型未返回完整严格JSON，响应已保留'].flatMap(
    (error) => [
      { error, stage: 'fusion', label: '纠正本批返回格式（会计费）' },
      { error, stage: 'validation', label: '纠正校验返回格式（会计费）' },
    ],
  ),
)(
  'explains exactly one paid corrective request for an old received JSON/schema error at $stage: $error',
  async ({ error, stage, label }) => {
    const job = correctionJob(stage)
    job.error = error
    job.checkpoint.submittedCalls = 24
    job.checkpoint.totalRetries = 3
    job.productLearningProgress = projectProductLearningProgress(job, [])!
    const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
    expect(wrapper.text()).toContain('本次仅提交1个带具体约束的JSON或字段结构纠正请求，会计费')
    expect(wrapper.text()).toContain('仍有返回异常则停止反馈，不追加纠正循环')
    expect(wrapper.text()).not.toContain('可能包含生成与独立校验两个模型请求')
    expect(wrapper.get('.progress-heading').text()).toContain('已提交 24 次')
    expect(wrapper.get('.progress-heading').text()).toContain('自动重试 3 次')
    const button = wrapper.findAll('button').find((button) => button.text() === label)!
    expect(button.exists()).toBe(true)
    expect(wrapper.text()).not.toContain('修正并重新生成本批（会计费）')
    await button.trigger('click')
    expect(wrapper.emitted('action')).toEqual([
      [{ action: 'retry-received', storeId: 'shop', jobId: job.id }],
    ])
    job.status = 'needs-confirmation'
    job.checkpoint.state = 'submitted'
    await wrapper.setProps({ job: { ...job } })
    expect(wrapper.text()).not.toContain('本次仅提交1个带具体约束')
    wrapper.unmount()
  },
)

it('puts explicit auto-fill to the right of cancel only after questions load, while retaining the main human job', async () => {
  const { wrapper } = setup()
  await flushPromises()
  const job = correctionJob('human')
  job.id = 'parent'
  job.status = 'paused'
  job.payload.bindingId = 'binding'
  job.payload.collectQuestions = true
  job.checkpoint.state = 'ready'
  job.checkpoint.batchIndex = 4
  job.checkpoint.humanReview = {
    schemaVersion: 1,
    revision: 3,
    sourceFingerprint: 'snapshot',
    phase: 'awaiting-answers',
    questions: [],
    answers: [],
  }
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  const automatic = {
    ...job,
    id: 'automatic',
    createdAt: 10,
    status: 'succeeded' as const,
    payload: { ...job.payload, automaticFill: { parentJobId: 'parent' } },
  }
  const view = productHumanReviewViewSchema.parse({
    jobId: 'parent',
    reviewRevision: 3,
    sourceFingerprint: 'snapshot',
    phase: 'awaiting-answers',
    collectionComplete: true,
    processedBatches: 4,
    passedBatches: 3,
    totalBatches: 4,
    questions: [
      {
        id: 'q',
        kind: 'unknown',
        text: '请确认实际型号',
        batchIndexes: [0],
        inputFactIds: ['input'],
        skuIds: [],
        sourceRefs: [],
      },
    ],
  })
  const loading = deferred<typeof view>()
  const reviewAutoFill = vi.fn(async () => ({ jobId: 'automatic', parentJobId: 'parent' }))
  const reviewSave = vi.fn(async () => view),
    reviewComplete = vi.fn(async () => ({ jobId: 'child', parentJobId: 'parent' }))
  await wrapper.setProps({
    jobs: [automatic, job],
    reviewRead: () => loading.promise,
    reviewSave,
    reviewComplete,
    reviewAutoFill,
  })
  await flushPromises()
  expect(wrapper.getComponent(KnowledgeJobProgress).props('job').id).toBe('parent')
  const progress = wrapper.getComponent(KnowledgeJobProgress)
  const button = progress.findAll('button').find((button) => button.text() === '尝试自动补齐')!
  expect(button.attributes('disabled')).toBeDefined()
  loading.resolve(view)
  await flushPromises()
  const labels = progress.findAll('.progress-actions button').map((button) => button.text())
  expect(labels.slice(-2)).toEqual(['取消', '尝试自动补齐'])
  expect(button.attributes('disabled')).toBeUndefined()
  const questions = wrapper.getComponent(KnowledgeProductQuestions)
  await questions.get('textarea').setValue('未保存的人类输入')
  expect(button.attributes('disabled')).toBeDefined()
  await questions.get('textarea').setValue('')
  await questions.get('select').setValue('pending')
  await button.trigger('click')
  await flushPromises()
  expect(reviewAutoFill).toHaveBeenCalledTimes(1)
  expect(reviewAutoFill).toHaveBeenCalledWith('parent', {
    expectedReviewRevision: 3,
    sourceFingerprint: 'snapshot',
    requestId: expect.any(String),
  })
  expect(reviewSave).not.toHaveBeenCalled()
  expect(reviewComplete).not.toHaveBeenCalled()
  expect(wrapper.getComponent(KnowledgeJobProgress).props('job').id).toBe('parent')
  wrapper.unmount()
})
it('hides auto-fill when the capability is absent or the parent submission result is unknown', () => {
  const job = correctionJob('human')
  job.status = 'paused'
  job.checkpoint.state = 'ready'
  job.checkpoint.humanReview = {
    schemaVersion: 1,
    revision: 1,
    sourceFingerprint: 'snapshot',
    phase: 'awaiting-answers',
    questions: [],
    answers: [],
  }
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.findAll('button').some((button) => button.text() === '尝试自动补齐')).toBe(false)
  wrapper.unmount()
  job.status = 'needs-confirmation'
  job.checkpoint.state = 'submitted'
  const unknown = mount(KnowledgeJobProgress, { props: { job, pending: false, canAutoFill: true } })
  expect(unknown.findAll('button').some((button) => button.text() === '尝试自动补齐')).toBe(false)
  unknown.unmount()
})

it.each([0, 2])(
  'does not call an ended auto-fill attempt completed knowledge with %i unresolved items',
  (issues) => {
    const job = correctionJob('auto-fill')
    job.status = 'succeeded'
    job.payload.automaticFill = { parentJobId: 'parent' }
    job.checkpoint.state = 'ready'
    job.checkpoint.autoFillIssueCount = issues
    const wrapper = mount(KnowledgeJobProgress, {
      props: { job, pending: false, suggestionsOnly: true, compact: true },
    })
    expect(wrapper.text()).toContain(
      issues ? '自动补齐尝试结束，部分待人工' : '自动补齐尝试已结束，建议待人工确认',
    )
    expect(wrapper.text()).not.toContain('待审核')
    expect(wrapper.text()).not.toContain('学习完成')
    wrapper.unmount()
  },
)

it.each([
  '自动补齐引用了未知或不适用的原料ID',
  '未知限制不能作为自动肯定答复的依据',
  '自动补齐引用契约未通过：引用不适用',
])('only explicitly corrects received auto-fill references: %s', async (error) => {
  const job = correctionJob('auto-fill')
  job.error = error
  job.payload.automaticFill = { parentJobId: 'parent' }
  const wrapper = mount(KnowledgeJobProgress, {
    props: { job, pending: false, suggestionsOnly: true, compact: true },
  })
  const correction = wrapper
    .findAll('button')
    .find((button) => button.text() === '按具体引用约束修正（计费）')!
  expect(correction.attributes('title')).toContain('合格不重发')
  expect(wrapper.text()).toContain('仅提交1次带具体引用约束')
  expect(wrapper.emitted('action')).toBeUndefined()
  await correction.trigger('click')
  expect(wrapper.emitted('action')).toEqual([
    [{ action: 'retry-received', storeId: 'shop', jobId: job.id }],
  ])
  job.status = 'needs-confirmation'
  job.checkpoint.state = 'submitted'
  await wrapper.setProps({ job: { ...job } })
  expect(wrapper.text()).not.toContain('按具体引用约束修正（计费）')
  expect(wrapper.text()).toContain('明确重试此调用（可能重复计费）')
  wrapper.unmount()
})

/** 待人工补充的父任务与问题视图；整理按钮只在此状态下出现。 */
function awaitingReview() {
  const job = correctionJob('human')
  job.id = 'parent'
  job.status = 'paused'
  job.payload.bindingId = 'binding'
  job.payload.collectQuestions = true
  job.checkpoint.state = 'ready'
  job.checkpoint.humanReview = {
    schemaVersion: 1,
    revision: 3,
    sourceFingerprint: 'snapshot',
    phase: 'awaiting-answers',
    questions: [],
    answers: [],
  }
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  const view = productHumanReviewViewSchema.parse({
    jobId: 'parent',
    reviewRevision: 3,
    sourceFingerprint: 'snapshot',
    phase: 'awaiting-answers',
    collectionComplete: true,
    processedBatches: 4,
    passedBatches: 3,
    totalBatches: 4,
    questions: [
      {
        id: 'q',
        kind: 'unknown',
        text: '请确认实际型号',
        batchIndexes: [0],
        inputFactIds: ['input'],
        skuIds: [],
        sourceRefs: [],
      },
    ],
  })
  return { job, view }
}
function organizeChild(status: KnowledgeJob['status'], submittedCalls = 1): KnowledgeJob {
  return {
    id: 'organized',
    kind: 'learn',
    storeId: 'shop',
    status,
    revision: 1,
    createdAt: 10,
    updatedAt: 10,
    payload: { productLearning: true, organize: { parentJobId: 'parent' } },
    checkpoint: { stage: 'organize', submittedCalls },
    progress: { completed: 0, total: 2 },
    error: '',
  }
}
it('offers the paid organize action after auto-fill only when the question panel is ready', async () => {
  const { job } = awaitingReview()
  const wrapper = mount(KnowledgeJobProgress, {
    props: { job, pending: false, canAutoFill: true, canOrganize: true },
  })
  const labels = wrapper.findAll('.progress-actions button').map((node) => node.text())
  expect(labels.slice(-2)).toEqual(['尝试自动补齐', '开始整理知识库'])
  const organize = wrapper.findAll('button').find((node) => node.text() === '开始整理知识库')!
  expect(organize.classes()).toContain('primary')
  expect(organize.attributes('title')).toContain('计费')
  expect(wrapper.text()).toContain('结果只显示在输入框，不保存回答、不改变或发布知识')
  const thinking = wrapper.get('select[aria-label="思考范围"]')
  expect(thinking.findAll('option').map((node) => node.text())).toEqual(['高', '最大', '关闭'])
  expect((thinking.element as HTMLSelectElement).value).toBe('off')
  await thinking.setValue('high')
  expect(wrapper.emitted('organize')).toBeUndefined()
  await organize.trigger('click')
  expect(wrapper.emitted('organize')).toEqual([['high']])
  await wrapper.setProps({ canOrganize: false })
  expect(organize.attributes('disabled')).toBeDefined()
  await wrapper.setProps({ canOrganize: true, organizePending: true })
  expect(organize.attributes('disabled')).toBeDefined()
  await wrapper.setProps({ canOrganize: true, organizePending: false })
  expect(organize.attributes('disabled')).toBeUndefined()
  // 未接入整理能力时不出现入口，商品卡等其它用法不受影响。
  await wrapper.setProps({ canOrganize: undefined })
  expect(wrapper.findAll('button').some((node) => node.text() === '开始整理知识库')).toBe(false)
  expect(wrapper.find('select[aria-label="思考范围"]').exists()).toBe(false)
  wrapper.unmount()
})
it('shows the active organize task, disables a second start and forwards cancel to the real child', async () => {
  const { job, view } = awaitingReview()
  const jobAction = vi.fn(async () => undefined)
  const organize = vi.fn(async () => ({ jobId: 'organized', parentJobId: 'parent' }))
  const wrapper = mount(KnowledgeProductQuestions, {
    props: {
      jobId: 'parent',
      revision: 3,
      mode: 'standard',
      read: async () => view,
      save: async () => view,
      complete: async () => ({ jobId: 'child', parentJobId: 'parent' }),
      organize,
      organizeRead: async () => ({
        jobId: 'organized',
        status: 'running',
        text: '',
        error: '',
        approved: false,
        publishedVersionId: null,
        revision: 1,
      }),
      jobs: [job, organizeChild('running')],
      jobAction,
    },
  })
  await flushPromises()
  const progress = wrapper.get('[aria-label="知识库整理任务"]')
  expect(progress.text()).toContain('知识库整理 · 进行中')
  expect(progress.text()).toContain('已提交 1 次模型请求。')
  const cancel = wrapper.findAll('button').find((node) => node.text() === '取消整理')!
  expect(cancel.attributes('disabled')).toBeUndefined()
  await cancel.trigger('click')
  await flushPromises()
  expect(jobAction).toHaveBeenCalledWith({ action: 'cancel', storeId: 'shop', jobId: 'organized' })
  expect(organize).not.toHaveBeenCalled()
  // 活动整理任务期间入口不可用，也不能自动再提交一次付费任务。
  const states = wrapper.emitted('organizeState')!
  expect(states.at(-1)![0]).toEqual({ enabled: false, pending: true, thinking: 'off' })
  expect(wrapper.findAll('button').some((node) => node.text() === '开始整理知识库')).toBe(false)
  wrapper.unmount()
})
it('通过审核把整理稿发布为正式知识，撤回后不再算已审核', async () => {
  const { job, view } = awaitingReview()
  const saved = '# 知识库\n\n⚠️ 待核实'
  const reviewOrganizeRead = vi.fn(
    async (): Promise<ProductOrganizeRead> => ({
      jobId: 'organized',
      status: 'succeeded',
      text: saved,
      error: '',
      approved: false,
      publishedVersionId: null,
      revision: 1,
    }),
  )
  const reviewOrganizeApprove = vi.fn(async () => ({
    jobId: 'organized',
    publishedVersionId: 'version-1',
    previousPublishedVersionId: null,
  }))
  const reviewOrganizeWithdraw = vi.fn(async () => ({
    jobId: 'organized',
    withdrawn: true as const,
  }))
  const mounted = setup({
    reviewRead: async () => view,
    reviewOrganizeRead,
    reviewOrganizeApprove,
    reviewOrganizeWithdraw,
  })
  await flushPromises()
  await mounted.wrapper.setProps({
    jobs: [job, organizeChild('succeeded')],
    reviewSave: async () => view,
    reviewComplete: async () => ({ jobId: 'child', parentJobId: 'parent' }),
  })
  await flushPromises()
  expect(mounted.wrapper.text()).toContain('尚未通过审核')
  const approve = mounted.button('通过审核')
  expect(approve.classes()).toContain('primary')
  expect(approve.attributes('disabled')).toBeUndefined()
  await approve.trigger('click')
  await flushPromises()
  expect(reviewOrganizeApprove).toHaveBeenCalledWith('parent')
  expect(mounted.button('撤回审核').exists()).toBe(true)
  expect(mounted.wrapper.text()).toContain('已通过审核并发布为正式商品知识')
  expect(mounted.wrapper.find('textarea[aria-label="AI整理的商品知识库"]').exists()).toBe(true)
  await mounted.button('撤回审核').trigger('click')
  await flushPromises()
  expect(reviewOrganizeWithdraw).toHaveBeenCalledWith('parent')
  expect(mounted.button('通过审核').exists()).toBe(true)
  expect(mounted.wrapper.text()).toContain('已撤回本次整理正式包')
  mounted.wrapper.unmount()
  // 读取到已审核状态时直接显示撤回入口，且未调用真实模型。
  const approvedRead = setup({
    reviewRead: async () => view,
    reviewOrganizeRead: async () => ({
      jobId: 'organized',
      status: 'succeeded',
      text: saved,
      error: '',
      approved: true,
      publishedVersionId: 'version-1',
      revision: 2,
    }),
  })
  await flushPromises()
  await approvedRead.wrapper.setProps({
    jobs: [job, organizeChild('succeeded')],
    reviewSave: async () => view,
    reviewComplete: async () => ({ jobId: 'child', parentJobId: 'parent' }),
  })
  await flushPromises()
  expect(approvedRead.button('撤回审核').exists()).toBe(true)
  // 未接入审核动作时不静默假装成功。
  await approvedRead.wrapper.setProps({ readOnly: true })
  expect(approvedRead.button('撤回审核').attributes('disabled')).toBeDefined()
  approvedRead.wrapper.unmount()
})
it('编辑整理稿后先保存修改，再通过审核；保存内容在重开后恢复', async () => {
  const { job, view } = awaitingReview()
  const saved = '# 知识库\n\n⚠️ 待核实'
  const edited = '# 知识库\n\n已核实并改写'
  let stored = saved
  let revision = 1
  const reviewOrganizeRead = vi.fn(
    async (): Promise<ProductOrganizeRead> => ({
      jobId: 'organized',
      status: 'succeeded',
      text: stored,
      error: '',
      approved: false,
      publishedVersionId: null,
      revision,
    }),
  )
  const reviewOrganizeSave = vi.fn(
    async (
      _jobId: string,
      input: { expectedJobRevision: number; text: string },
    ): Promise<{ jobId: string; revision: number }> => {
      expect(input.expectedJobRevision).toBe(revision)
      stored = input.text
      revision += 1
      return { jobId: 'organized', revision }
    },
  )
  const reviewOrganize = vi.fn(async () => ({ jobId: 'organized', parentJobId: 'parent' }))
  const overrides = {
    reviewRead: async () => view,
    reviewOrganize,
    reviewOrganizeRead,
    reviewOrganizeSave,
  }
  const open = async () => {
    const mounted = setup(overrides)
    await flushPromises()
    await mounted.wrapper.setProps({
      jobs: [job, organizeChild('succeeded')],
      reviewSave: async () => view,
      reviewComplete: async () => ({ jobId: 'child', parentJobId: 'parent' }),
    })
    await flushPromises()
    return mounted
  }
  const first = await open()
  const area = first.wrapper.get('textarea[aria-label="AI整理的商品知识库"]')
  expect((area.element as HTMLTextAreaElement).value).toBe(saved)
  expect(first.wrapper.text()).toContain('修改后先保存')
  await first.wrapper.vm.$nextTick()
  await first.button('返回知识包').trigger('click')
  await flushPromises()
  expect(first.wrapper.find('textarea[aria-label="AI整理的商品知识库"]').exists()).toBe(false)
  expect(first.wrapper.get('.product-package > header').text()).toContain('商品综合知识包')
  // 整理子任务不能被当成整商品学习任务。
  expect(first.wrapper.getComponent(KnowledgeJobProgress).props('job').id).toBe('parent')
  // 同一整理任务再次回传（子组件重挂载）不得自动弹回输入框。
  first.wrapper.getComponent(KnowledgeProductQuestions).vm.$emit('organized', {
    jobId: 'organized',
    text: saved,
    approved: false,
    publishedVersionId: null,
    revision: 1,
  })
  await flushPromises()
  expect(first.wrapper.find('textarea[aria-label="AI整理的商品知识库"]').exists()).toBe(false)
  // 未保存的编辑只在本次会话内保留；有未保存修改时不能直接通过审核。
  await first.button('查看整理结果').trigger('click')
  await first.wrapper.get('textarea[aria-label="AI整理的商品知识库"]').setValue(edited)
  await first.button('返回知识包').trigger('click')
  await first.button('查看整理结果').trigger('click')
  expect(
    (first.wrapper.get('textarea[aria-label="AI整理的商品知识库"]').element as HTMLTextAreaElement)
      .value,
  ).toBe(edited)
  expect(first.button('保存修改').attributes('disabled')).toBeUndefined()
  expect(first.button('通过审核').attributes('disabled')).toBeDefined()
  await first.button('保存修改').trigger('click')
  await flushPromises()
  expect(reviewOrganizeSave).toHaveBeenCalledWith('parent', {
    expectedJobRevision: 1,
    text: edited,
  })
  expect(first.wrapper.text()).toContain('已保存修改；尚未发布')
  expect(first.button('通过审核').attributes('disabled')).toBeUndefined()
  expect(first.button('保存修改').attributes('disabled')).toBeDefined()
  await first.button('返回知识包').trigger('click')
  await flushPromises()
  // 新任务回传才切换显示内容。
  first.wrapper.getComponent(KnowledgeProductQuestions).vm.$emit('organized', {
    jobId: 'organized-2',
    text: '新的整理结果',
    approved: false,
    publishedVersionId: null,
    revision: 3,
  })
  await flushPromises()
  expect(
    (first.wrapper.get('textarea[aria-label="AI整理的商品知识库"]').element as HTMLTextAreaElement)
      .value,
  ).toBe('新的整理结果')
  first.wrapper.unmount()
  // 重新挂载整个面板后读取到的是已保存的人工修改，不是AI原稿。
  const second = await open()
  expect(
    (second.wrapper.get('textarea[aria-label="AI整理的商品知识库"]').element as HTMLTextAreaElement)
      .value,
  ).toBe(edited)
  expect(reviewOrganize).not.toHaveBeenCalled()
  second.wrapper.unmount()
})
