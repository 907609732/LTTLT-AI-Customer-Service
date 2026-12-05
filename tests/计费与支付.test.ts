import { afterEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { defineComponent } from 'vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import {
  billingTransportKey,
  createBillingClient,
  type BillingTransport,
} from '../src/modules/billing/services'
import { useBilling } from '../src/modules/billing/use-billing'

enableAutoUnmount(afterEach)

const plan = {
  id: 'usage_1000',
  name: '模拟套餐',
  currency: 'cny' as const,
  amount: 990,
  calls: 1000,
  valid_days: 365,
}
const catalog = {
  ready: true,
  reason: '',
  plans: [plan],
  channels: [
    { id: 'alipay', ready: true, reason: '' },
    { id: 'wechat', ready: true, reason: '' },
  ],
}
const paid = {
  order: { id: 'fixture-order', plan, state: 'paid', channel: 'alipay', created_at: 1, paid_at: 2 },
  checkout_url: '',
}

function fixture(respond: BillingTransport['request']) {
  const pinia = createPinia()
  const runtime = useRuntimeStore(pinia)
  runtime.snapshot.managed.active.mode = 'managed'
  runtime.snapshot.managed.session.status = 'signed_in'
  runtime.snapshot.managed.session.account = {
    userId: 1,
    displayName: '模拟账号',
    trial: { limit: 0, used: 0, reserved: 0, remaining: 0, expiresAt: 0 },
  }
  const sync = vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  const openCheckout = vi.fn<BillingTransport['openCheckout']>().mockResolvedValue(undefined)
  const request = vi.fn<BillingTransport['request']>((method, path, body) =>
    method === 'GET' && path === '/api/client/billing'
      ? Promise.resolve(catalog)
      : respond(method, path, body),
  )
  let billing!: ReturnType<typeof useBilling>
  mount(
    defineComponent({
      setup() {
        billing = useBilling()
        return () => null
      },
    }),
    {
      global: {
        plugins: [pinia],
        provide: { [billingTransportKey as symbol]: { request, openCheckout } },
      },
    },
  )
  return { billing, runtime, request, sync, openCheckout }
}

it('建单结果未知时禁止换渠道，原渠道复用请求号，查到已付款后同步账本', async () => {
  const respond = vi
    .fn<BillingTransport['request']>()
    .mockRejectedValueOnce(new Error('模拟网路中断'))
    .mockResolvedValueOnce(paid)
  const { billing, openCheckout, sync } = fixture(respond)
  await billing.refreshCatalog()
  await billing.checkout(plan, 'alipay')
  await billing.checkout(plan, 'wechat')
  expect(respond).toHaveBeenCalledOnce()
  expect(billing.checkoutError.value).toContain('原订单状态尚未核实')
  await billing.checkout(plan, 'alipay')

  expect(respond.mock.calls).toHaveLength(2)
  expect(respond.mock.calls[0][2]?.request_id).toBeTruthy()
  expect(respond.mock.calls[0][2]).toEqual(respond.mock.calls[1][2])
  expect(openCheckout).not.toHaveBeenCalled()
  expect(billing.activePayment.value?.order.state).toBe('paid')
  expect(sync).toHaveBeenCalledWith(expect.objectContaining({ action: 'managed-refresh' }))
})

it('账号切换后旧的 Stripe 建单响应不能恢复订单或打开收银台', async () => {
  let finish!: (value: unknown) => void
  const deferred = new Promise<unknown>((resolve) => {
    finish = resolve
  })
  const { billing, runtime, request, openCheckout } = fixture(() => deferred)
  await billing.refreshCatalog()
  const pending = billing.checkout(plan)
  expect(request).toHaveBeenCalledWith('POST', '/api/client/billing/orders', expect.anything())
  runtime.snapshot.managed.session.account = {
    ...runtime.snapshot.managed.session.account!,
    userId: 2,
  }
  finish({
    order: { ...paid.order, state: 'pending', channel: 'stripe' },
    checkout_url: 'https://checkout.stripe.com/c/pay_fixture',
  })
  await pending
  expect(billing.catalog.value).toBeNull()
  expect(billing.activePayment.value).toBeNull()
  expect(openCheckout).not.toHaveBeenCalled()
})

it('陌生收银台域名和不合法订单号都在调用传输层之前被拒绝', async () => {
  const request = vi.fn<BillingTransport['request']>()
  const openCheckout = vi.fn<BillingTransport['openCheckout']>()
  const client = createBillingClient({ request, openCheckout })
  await expect(client.order('../fixture')).rejects.toThrow()
  await expect(
    client.openCheckout('https://checkout.stripe.com.example.invalid/'),
  ).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  expect(openCheckout).not.toHaveBeenCalled()
})
