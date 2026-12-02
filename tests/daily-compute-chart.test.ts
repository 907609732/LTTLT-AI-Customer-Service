import { expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import DailyComputeChart from '../src/modules/shops/components/DailyComputeChart.vue'
import { billingTransportKey } from '../src/modules/billing'
import { emptyManagedSession } from '../src/shared/contracts/managed'

it('plots account consumption by Beijing calendar day and includes zero days in the average', async () => {
  const now = Date.parse('2026-12-01T16:01:00Z')
  const records = Array.from({ length: 30 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 10, 3 + i)).toISOString().slice(0, 10),
    points: i === 29 ? 14 : 0,
  }))
  const request = vi
    .fn()
    .mockResolvedValue({ ready: true, reason: '', plans: [], daily_compute: records })
  const wrapper = mount(DailyComputeChart, {
    props: {
      workspace: 'fixture',
      period: 'week',
      now,
      session: {
        ...emptyManagedSession(),
        status: 'signed_in',
        account: {
          userId: 1,
          displayName: '测试账号',
          trial: { limit: 500, remaining: 107, used: 393, reserved: 0, expiresAt: 2e9 },
        },
      },
    },
    global: { provide: { [billingTransportKey as symbol]: { request } } },
  })
  await flushPromises()
  expect(wrapper.findAll('.slot')).toHaveLength(7)
  expect(wrapper.text()).toContain('日均 2 点')
  expect(wrapper.text()).toContain('合计 14 点')
  await wrapper.setProps({ period: 'yesterday' })
  expect(wrapper.findAll('.slot')).toHaveLength(1)
  expect(wrapper.text()).toContain('合计 0 点')
  request.mockResolvedValue({ ready: true, reason: '', plans: [] })
  await wrapper.setProps({ refreshKey: 1 })
  await flushPromises()
  expect(wrapper.text()).toContain('暂无每日消耗明细')
  expect(wrapper.text()).not.toContain('合计 0 点')
  wrapper.unmount()
})
