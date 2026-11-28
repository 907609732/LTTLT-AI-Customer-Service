import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import KnowledgeJobProgress from '../src/modules/knowledge/components/KnowledgeJobProgress.vue'
import { projectProductLearningProgress } from '../src/shared/knowledge/product-learning-progress'
import type { KnowledgeJob } from '../src/shared/contracts/knowledge'

/** 只验证已由main确认的DTO展示，不把本模拟标记当真实商品校验证据。 */
function fixture() {
  const job: KnowledgeJob = {
    id: 'reuse-job',
    kind: 'learn',
    storeId: 's',
    status: 'succeeded',
    revision: 1,
    payload: {
      productLearning: true,
      bindingId: 'b',
      mode: 'standard',
      images: [],
      imageBindings: [],
      batchInputIds: [['i1'], ['i2']],
      reusedVersionId: 'actual-version',
      unlimitedCalls: true,
    },
    checkpoint: {
      stage: 'done',
      state: 'ready',
      draftId: 'actual-version',
      submittedCalls: 0,
      batches: [],
      batchIndex: 0,
      independentChecks: 0,
      usage: { actualCalls: 0, unknownCalls: 0 },
    },
    progress: { completed: 0, total: null },
    error: '',
    createdAt: 1,
    updatedAt: 2,
  }
  const proof = {
    id: 'actual-version',
    phase: 'draft' as const,
    strategy: 'standard' as const,
    independentChecks: 3,
  }
  job.productLearningProgress = projectProductLearningProgress(job, [], [], proof)!
  return { job, proof }
}

it('零调用复用展示明确历史校验，不再显示本次0/2批或伪造3次新检查', () => {
  const { job } = fixture(),
    before = JSON.stringify(job)
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.get('[data-testid="learning-reused-result"]').text()).toBe(
    '复用已校验版本，本任务未重新融合/校验，新增请求0',
  )
  expect(wrapper.text()).toContain('原版本独立校验 3 次（历史记录）')
  expect(wrapper.text()).not.toContain('已生成候选 0 / 2')
  expect(wrapper.text()).not.toContain('已通过独立校验 0 / 2')
  expect(wrapper.text()).not.toContain('已记录 3 次检查')
  expect(wrapper.emitted('action')).toBeUndefined()
  expect(JSON.stringify(job)).toBe(before)
  wrapper.unmount()
})

it('没有主进程真实标记或draft不匹配不能显示复用成功或已有草稿', () => {
  for (const mismatch of [false, true]) {
    const { job, proof } = fixture()
    if (mismatch) job.checkpoint.draftId = 'wrong'
    job.productLearningProgress = projectProductLearningProgress(
      job,
      [],
      [],
      mismatch ? proof : undefined,
    )!
    const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
    expect(wrapper.find('[data-testid="learning-reused-result"]').exists()).toBe(false)
    expect(wrapper.get('.progress-heading').text()).toContain('复用结果待核实')
    expect(wrapper.text()).not.toContain('已有草稿，待审核')
    wrapper.unmount()
  }
})

it('正常新学习仍按实际候选/校验批次显示，不进入复用分支', () => {
  const { job } = fixture()
  delete job.payload.reusedVersionId
  delete job.checkpoint.draftId
  job.status = 'running'
  job.checkpoint.stage = 'fusion'
  job.productLearningProgress = projectProductLearningProgress(job, [])!
  const wrapper = mount(KnowledgeJobProgress, { props: { job, pending: false } })
  expect(wrapper.text()).toContain('第 1 / 2 批')
  expect(wrapper.text()).toContain('已生成候选 0 / 2 批')
  expect(wrapper.find('[data-testid="learning-reused-result"]').exists()).toBe(false)
  wrapper.unmount()
})
