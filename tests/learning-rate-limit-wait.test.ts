import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import LearningRateLimitWait from '../src/modules/knowledge/components/LearningRateLimitWait.vue'
import type { KnowledgeJob } from '../src/shared/contracts/knowledge'

it('counts down the current wait, adopts a later deadline and stops when paused', async () => {
  vi.useFakeTimers()
  const job = {
    status: 'running',
    checkpoint: { rateLimitRetryAt: Date.now() + 3000 },
  } satisfies Pick<KnowledgeJob, 'status' | 'checkpoint'>
  const view = mount(LearningRateLimitWait, { props: { job } })
  try {
    expect(view.text()).toContain('服务限流，3 秒后自动继续')
    await vi.advanceTimersByTimeAsync(1000)
    expect(view.text()).toContain('2 秒后自动继续')
    await view.setProps({ job: { ...job, checkpoint: { rateLimitRetryAt: Date.now() + 5000 } } })
    expect(view.text()).toContain('5 秒后自动继续')
    await view.setProps({ job: { ...job, status: 'paused' } })
    expect(view.text()).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    view.unmount()
    vi.useRealTimers()
  }
})
