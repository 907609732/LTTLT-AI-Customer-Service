import { routes } from '../src/app/router'
import { describe, expect, it, vi, afterEach } from 'vitest'
import { defineComponent } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { useBilling } from '../src/modules/billing/use-billing'
import { billingTransportKey } from '../src/modules/billing/services'
import BillingDashboard from '../src/modules/billing/components/BillingDashboard.vue'
import ShopAccountPanel from '../src/modules/billing/components/ShopAccountPanel.vue'
import ShopRechargeView from '../src/modules/billing/components/ShopRechargeView.vue'
import { createRouter, createMemoryHistory } from 'vue-router'
import { createBillingClient, type BillingTransport } from '../src/modules/billing/services'

describe('billing transport boundary', () => {
  it.each(['orders', 'usage'] as const)(
    '登录弹窗的%s详情只读取相关账本，不拉套餐或创建支付',
    async (section) => {
      const pinia = createPinia()
      setActivePinia(pinia)
      const runtime = useRuntimeStore()
      runtime.snapshot.managed.active.mode = 'managed'
      runtime.snapshot.managed.session.status = 'signed_in'
      runtime.snapshot.managed.session.account = {
        userId: 'account',
        displayName: '测试账号',
        trial: { limit: 100, used: 20, reserved: 3, remaining: 77, expiresAt: 1800000000 },
      }
      const run = vi
        .spyOn(runtime, 'run')
        .mockResolvedValue({ status: 'ok', message: '', data: {} })
      const paths: string[] = []
      const openCheckout = vi.fn(async () => {})
      const transport: BillingTransport = {
        request: async (_method, path) => {
          paths.push(path)
          return { orders: [] }
        },
        openCheckout,
      }
      const wrapper = mount(BillingDashboard, {
        props: { section, compact: true },
        global: {
          plugins: [pinia],
          provide: { [billingTransportKey as symbol]: transport },
          stubs: {
            ElAlert: { props: ['title'], template: '<p>{{ title }}</p>' },
            ElButton: true,
            ElEmpty: true,
            ElDialog: true,
            ElTable: true,
            ElTableColumn: true,
          },
        },
      })
      await flushPromises()
      expect(run).toHaveBeenCalledWith({ action: 'managed-refresh' })
      expect(paths.every((path) => path.endsWith('/orders'))).toBe(true)
      expect(paths.length).toBe(section === 'orders' ? 1 : 0)
      expect(openCheckout).not.toHaveBeenCalled()
      expect(wrapper.text()).not.toContain('支持套餐')
      wrapper.unmount()
    },
  )
  it('retains an actionable expired-login state when the account snapshot expires', () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const runtime = useRuntimeStore()
    runtime.snapshot.managed.active.mode = 'managed'
    runtime.snapshot.managed.session.status = 'expired'
    const wrapper = mount(BillingDashboard, {
      global: {
        plugins: [pinia],
        stubs: {
          ElAlert: { props: ['title'], template: '<p>{{ title }}</p>' },
          ElButton: true,
          ElEmpty: true,
          ElDialog: true,
          ElTable: true,
          ElTableColumn: true,
        },
      },
    })
    expect(wrapper.text()).toContain('登录已过期')
    expect(wrapper.text()).toContain('主页登录入口')
    wrapper.unmount()
  })
  it('renders recharge inside the same main layout as the workbench', () => {
    const router = createRouter({ history: createMemoryHistory(), routes })
    expect(router.resolve('/shop/recharge').matched[0]).toBe(router.resolve('/').matched[0])
    const wrapper = mount(ShopRechargeView, { global: { stubs: { BillingDashboard: true } } })
    expect(wrapper.findComponent({ name: 'BillingDashboard' }).exists()).toBe(true)
    expect(wrapper.find('button').exists()).toBe(false)
    wrapper.unmount()
  })
  it('loads the ledger and recharge orders even if the catalog route is not deployed', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const runtime = useRuntimeStore()
    runtime.snapshot.managed.active.mode = 'managed'
    runtime.snapshot.managed.session.status = 'signed_in'
    runtime.snapshot.managed.session.account = {
      userId: 1,
      displayName: 'A',
      trial: { limit: 10, used: 0, reserved: 0, remaining: 10, expiresAt: 2000000000 },
    }
    const refreshLedger = vi
      .spyOn(runtime, 'run')
      .mockResolvedValue({ status: 'ok', message: '', data: {} })
    const transport: BillingTransport = {
      request: async (_method, path) => {
        if (path.endsWith('/orders')) return { orders: [] }
        throw Object.assign(
          new Error(
            "Error invoking remote method 'managed:business-request': Error: request failed",
          ),
          { status: 404, code: 'service_not_deployed' },
        )
      },
      openCheckout: async () => {},
    }
    const wrapper = mount(BillingDashboard, {
      props: { section: 'plans' },
      global: {
        plugins: [pinia],
        provide: { [billingTransportKey as symbol]: transport },
        stubs: {
          ElAlert: { props: ['title'], template: '<p role="alert">{{ title }}</p>' },
          ElButton: { template: '<button><slot /></button>' },
          ElDialog: true,
          ElEmpty: { props: ['description'], template: '<p>{{ description }}</p>' },
          ElTable: true,
          ElTableColumn: true,
        },
      },
    })
    await flushPromises()
    expect(refreshLedger).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('计费接口未部署')
    expect(wrapper.text()).not.toContain('Error invoking remote method')
    expect(wrapper.text()).not.toContain('暂无已发布套餐')
    expect(wrapper.text()).toContain('充值订单')
    wrapper.unmount()
  })
  it('uses the existing account entry to render the actual order and usage components', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { template: '<div />' } }],
    })
    const wrapper = mount(ShopAccountPanel, {
      props: { viewKey: 'orders' },
      global: {
        plugins: [createPinia(), router],
        stubs: { OrdersPanel: true, UsagePanel: true, RuntimePanel: true, ElButton: true },
      },
    })
    expect(wrapper.find('orders-panel-stub').exists()).toBe(true)
    await wrapper.setProps({ viewKey: 'usage' })
    expect(wrapper.find('usage-panel-stub').exists()).toBe(true)
    expect(wrapper.find('orders-panel-stub').exists()).toBe(false)
    wrapper.unmount()
  })
  it('does not open a delayed checkout after the user leaves the page', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const runtime = useRuntimeStore()
    runtime.snapshot.managed.active.mode = 'managed'
    runtime.snapshot.managed.session.status = 'signed_in'
    runtime.snapshot.managed.session.account = {
      userId: 1,
      displayName: 'A',
      trial: { limit: 0, used: 0, reserved: 0, remaining: 0, expiresAt: 2000000000 },
    }
    let release: ((value: unknown) => void) | undefined
    const openCheckout = vi.fn(async () => {})
    const transport: BillingTransport = {
      request: () =>
        new Promise((resolve) => {
          release = resolve
        }),
      openCheckout,
    }
    let controller: ReturnType<typeof useBilling> | undefined
    const wrapper = mount(
      defineComponent({
        setup() {
          controller = useBilling()
          return () => null
        },
      }),
      { global: { plugins: [pinia], provide: { [billingTransportKey as symbol]: transport } } },
    )
    if (!controller) throw new Error('controller unavailable')
    const plan = {
      id: 'p',
      name: 'P',
      currency: 'cny' as const,
      amount: 100,
      calls: 10,
      valid_days: 1,
    }
    controller.catalog.value = { ready: true, reason: '', plans: [plan] }
    const operation = controller.checkout(plan)
    wrapper.unmount()
    if (!release) throw new Error('response unavailable')
    release({
      order: { id: 'o', plan, state: 'pending', created_at: 1, paid_at: 0 },
      checkout_url: 'https://checkout.stripe.com/c/pay/test',
    })
    await operation
    expect(openCheckout).not.toHaveBeenCalled()
  })
  it('does not retain a late order response after the account changes', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const runtime = useRuntimeStore()
    runtime.snapshot.managed.active.mode = 'managed'
    runtime.snapshot.managed.session.status = 'signed_in'
    runtime.snapshot.managed.session.account = {
      userId: 1,
      displayName: 'A',
      trial: { limit: 10, used: 0, reserved: 0, remaining: 10, expiresAt: 2000000000 },
    }
    vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
    let release: ((value: unknown) => void) | undefined
    const transport: BillingTransport = {
      request: async (_method, path) =>
        path.endsWith('/orders')
          ? new Promise((resolve) => {
              release = resolve
            })
          : { ready: false, reason: 'payment_not_configured', plans: [] },
      openCheckout: async () => {},
    }
    let controller: ReturnType<typeof useBilling> | undefined
    const harness = defineComponent({
      setup() {
        controller = useBilling()
        return () => null
      },
    })
    const wrapper = mount(harness, {
      global: { plugins: [pinia], provide: { [billingTransportKey as symbol]: transport } },
    })
    if (!controller) throw new Error('controller unavailable')
    const refresh = controller.refresh()
    await flushPromises()
    runtime.snapshot.managed.session.account.userId = 2
    if (!release) throw new Error('response unavailable')
    release({
      orders: [
        {
          id: 'o',
          plan: { id: 'p', name: 'P', currency: 'cny', amount: 100, calls: 10, valid_days: 1 },
          state: 'paid',
          created_at: 1,
          paid_at: 2,
        },
      ],
    })
    await refresh
    expect(controller.orders.value).toEqual([])
    expect(controller.catalog.value).toBeNull()
    expect(runtime.run).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('renders an honest local-key state with no invented package or payment success', () => {
    const pinia = createPinia()
    const wrapper = mount(BillingDashboard, {
      props: { section: 'plans' },
      global: {
        plugins: [pinia],
        stubs: {
          ElAlert: { props: ['title'], template: '<p>{{ title }}</p>' },
          ElButton: { template: '<button><slot /></button>' },
          ElEmpty: true,
          ElDialog: true,
          ElTable: true,
          ElTableColumn: true,
        },
      },
    })
    expect(wrapper.text()).toContain('本机 Key 的费用由模型服务商管理')
    expect(wrapper.text()).not.toContain('充值成功')
    expect(wrapper.text()).not.toContain('40,000')
    expect(wrapper.findAll('.billing-plan')).toHaveLength(0)
    wrapper.unmount()
  })
  it('rejects invented prices, fractional amounts and untrusted checkout URLs', async () => {
    const transport: BillingTransport = {
      request: async () => ({
        ready: true,
        reason: '',
        plans: [{ id: 'p', name: 'P', currency: 'cny', amount: 1.5, calls: 10, valid_days: 1 }],
      }),
      openCheckout: async () => {},
    }
    await expect(createBillingClient(transport).catalog()).rejects.toThrow()
    transport.request = async () => ({
      order: {
        id: 'o',
        plan: { id: 'p', name: 'P', currency: 'cny', amount: 100, calls: 10, valid_days: 1 },
        state: 'pending',
        created_at: 1,
        paid_at: 0,
      },
      checkout_url: 'https://evil.example/pay',
    })
    await expect(createBillingClient(transport).checkout('p', 'request')).rejects.toThrow()
  })
  it.each(['p', 'another-plan'])('checkout %s only sends server plan identity', async (planId) => {
    const calls: unknown[] = []
    const transport: BillingTransport = {
      request: async (...args) => {
        calls.push(args)
        return {
          order: {
            id: 'o',
            plan: { id: 'p', name: 'P', currency: 'cny', amount: 100, calls: 10, valid_days: 1 },
            state: 'pending',
            created_at: 1,
            paid_at: 0,
          },
          checkout_url: 'https://checkout.stripe.com/c/pay/test',
        }
      },
      openCheckout: async (url) => {
        calls.push(url)
      },
    }
    const result = await createBillingClient(transport).checkout(planId, 'request')
    expect(result.order.state).toBe('pending')
    expect(calls).toEqual([
      ['POST', '/api/client/billing/orders', { plan_id: planId, request_id: 'request' }],
    ])
  })
})

// Unmount even when an assertion fails, releasing watchers and polling timers.
enableAutoUnmount(afterEach)
