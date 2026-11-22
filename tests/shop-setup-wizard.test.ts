import { afterEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus, { ElMessage } from 'element-plus'
import ShopSetupGuide from '../src/modules/shops/components/ShopSetupGuide.vue'
import ShopOpsPanel from '../src/modules/reception/components/ShopOpsPanel.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import {
  profileSchema,
  type CommandInput,
  type ModelProfile,
} from '../src/shared/contracts/backend'
import type { SchedulerRun } from '../src/shared/contracts/scheduler'
import { getDesktop } from '../src/shared/platform/desktop'
const wrappers: ReturnType<typeof mount>[] = []
it('新店售后下一步仅进入确认页，明确确认前不保存政策或显示完成', async () => {
  const { wrapper, runtime, setup } = await fixture()
  const run = vi.spyOn(runtime, 'run')
  setup.onboardingPhase = 'settings'
  setup.step = 4
  await flushPromises()
  await wrapper.find('[data-save]').trigger('click')
  await flushPromises()
  expect(setup.step).toBe(5)
  expect(setup.saved).toBe(false)
  expect(wrapper.text()).toContain('确认并保存')
  expect(wrapper.text()).not.toContain('设置完成')
  expect(run).not.toHaveBeenCalled()
})
it('客服风格提供四种回复间隔，默认随机且保存携带已载入版本', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '已保存', data: {} })
  await wrapper.find('[data-start]').trigger('click')
  const pacing = wrapper.find('.reply-pacing')
  expect(pacing.exists()).toBe(true)
  const select = pacing.findComponent({ name: 'ElSelect' })
  expect(select.props('modelValue')).toBe('random-1-3')
  await select.find('.el-select__wrapper').trigger('click')
  await flushPromises()
  expect(
    [...document.querySelectorAll('.el-select-dropdown__item')].map((option) =>
      option.textContent?.trim(),
    ),
  ).toEqual(['1～3 秒随机（默认）', '2～3 秒随机', '自定义随机范围', '固定 1 秒'])
  expect(pacing.findComponent({ name: 'ElInputNumber' }).exists()).toBe(false)
  const expected = { ...runtime.snapshot.config.reply.pacing }
  select.vm.$emit('update:modelValue', 'random-2-3')
  await flushPromises()
  expect(pacing.find('.pacing-dirty').text()).toBe('未保存')
  expect(runtime.snapshot.config.reply.pacing.mode).toBe('random-1-3')
  await pacing.trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'REPLY_PACING',
    values: { mode: 'random-2-3', customMinSeconds: 1, customMaxSeconds: 3, expected },
  })
  expect(pacing.find('.pacing-current').exists()).toBe(false)
})
it('自定义随机间隔才显示起止输入，保存后显示实际新值', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  const expected = { ...runtime.snapshot.config.reply.pacing }
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    expect(command.values).toEqual({
      mode: 'custom',
      customMinSeconds: 2,
      customMaxSeconds: 6,
      expected,
    })
    runtime.snapshot.config.reply.pacing = {
      mode: 'custom',
      customMinSeconds: 2,
      customMaxSeconds: 6,
    }
    return { status: 'ok', message: '已保存', data: {} }
  })
  await wrapper.find('[data-start]').trigger('click')
  const pacing = wrapper.find('.reply-pacing')
  pacing.findComponent({ name: 'ElSelect' }).vm.$emit('update:modelValue', 'custom')
  await flushPromises()
  const inputs = pacing.findAllComponents({ name: 'ElInputNumber' })
  expect(inputs).toHaveLength(2)
  expect(inputs[0]!.props('min')).toBe(1)
  expect(inputs[1]!.props('max')).toBe(3600)
  inputs[0]!.vm.$emit('update:modelValue', 2)
  inputs[1]!.vm.$emit('update:modelValue', 6)
  await flushPromises()
  expect(runtime.snapshot.config.reply.pacing.mode).toBe('random-1-3')
  await pacing.trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledOnce()
  expect(
    inputs.map((input: { props(name: string): unknown }) => input.props('modelValue')),
  ).toEqual([2, 6])
  expect(pacing.find('.pacing-dirty').exists()).toBe(false)
})

it('非法随机范围即使直接提交表单也不调用保存', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  const run = vi.spyOn(runtime, 'run')
  await wrapper.find('[data-start]').trigger('click')
  const pacing = wrapper.find('.reply-pacing')
  pacing.findComponent({ name: 'ElSelect' }).vm.$emit('update:modelValue', 'custom')
  await flushPromises()
  const inputs = pacing.findAllComponents({ name: 'ElInputNumber' })
  inputs[0]!.vm.$emit('update:modelValue', 10)
  inputs[1]!.vm.$emit('update:modelValue', 3)
  await flushPromises()
  expect(pacing.find('button[type="submit"]').attributes('disabled')).toBeDefined()
  await pacing.trigger('submit')
  await flushPromises()
  expect(run).not.toHaveBeenCalled()
  expect(wrapper.find('[role="alert"]').text()).toContain('下限不能大于上限')
})

it('并发更新保留间隔草稿，明确重新载入才替换', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  vi.spyOn(runtime, 'run').mockRejectedValue(
    new Error('回复间隔配置已更新，请载入已保存设置后再修改'),
  )
  await wrapper.find('[data-start]').trigger('click')
  const pacing = wrapper.find('.reply-pacing')
  const select = pacing.findComponent({ name: 'ElSelect' })
  select.vm.$emit('update:modelValue', 'custom')
  await flushPromises()
  const inputs = pacing.findAllComponents({ name: 'ElInputNumber' })
  inputs[0]!.vm.$emit('update:modelValue', 2)
  inputs[1]!.vm.$emit('update:modelValue', 5)
  await flushPromises()
  await pacing.trigger('submit')
  await flushPromises()
  runtime.snapshot.config.reply.pacing = {
    mode: 'fixed-1',
    customMinSeconds: 8,
    customMaxSeconds: 9,
  }
  await flushPromises()
  expect(select.props('modelValue')).toBe('custom')
  expect(
    inputs.map((input: { props(name: string): unknown }) => input.props('modelValue')),
  ).toEqual([2, 5])
  expect(runtime.snapshot.config.reply.pacing.mode).toBe('fixed-1')
  await wrapper.get('button[aria-label="重新载入已保存设置"]').trigger('click')
  await flushPromises()
  expect(select.props('modelValue')).toBe('fixed-1')
  expect(pacing.findAllComponents({ name: 'ElInputNumber' })).toHaveLength(0)
  expect(wrapper.find('.pacing-error').exists()).toBe(false)
})

it('客服风格统一编辑自定义回复要求和字数上限，不触发真实请求', async () => {
  const { wrapper, setup, runtime } = await fixture()
  const run = vi.spyOn(runtime, 'run')
  await wrapper.find('[data-start]').trigger('click')
  await wrapper.get('textarea[aria-label="客服回复要求"]').setValue('请简洁回答，先说明兼容型号')
  expect(setup.draft.customPrompt).toBe('请简洁回答，先说明兼容型号')
  expect(wrapper.find('[aria-label="回复字数上限"]').exists()).toBe(true)
  expect(run).not.toHaveBeenCalled()
})

it('点击步骤直接修改并保留草稿，保存和载入期间禁止跳转', async () => {
  const { wrapper, setup, runtime } = await fixture()
  const run = vi.spyOn(runtime, 'run')
  const steps = wrapper.findAll('button.wizard-step')
  expect(steps).toHaveLength(6)
  expect(steps[5]!.attributes('disabled')).toBeDefined()
  await steps[2]!.trigger('click')
  expect(setup.step).toBe(2)
  setup.draft.origins = ['浙江']
  await steps[4]!.trigger('click')
  expect(setup.step).toBe(4)
  await steps[2]!.trigger('click')
  expect(setup.draft.origins).toEqual(['浙江'])
  for (const state of ['loading', 'saving'] as const) {
    setup[state] = true
    await flushPromises()
    await steps[1]!.trigger('click')
    expect(setup.step).toBe(2)
    setup[state] = false
  }
  setup.saved = true
  setup.step = 5
  await flushPromises()
  await steps[4]!.trigger('click')
  expect(setup.step).toBe(4)
  expect(setup.saved).toBe(false)
  expect(run).not.toHaveBeenCalled()
})
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})
async function fixture() {
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.snapshot.workspaceId = 'wizard-workspace'
  runtime.snapshot.stores = [
    {
      id: 'shop-a',
      storeName: '测试店',
      platform: 'pdd-web',
      group: '',
      aiEnabled: false,
      runtime: { open: true, online: true },
    },
  ]
  runtime.snapshot.products.byStore['shop-a'] = 3
  const setup = useShopSetupStore()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  await router.push('/')
  setup.open('shop-a')
  const wrapper = mount(ShopSetupGuide, {
    attachTo: document.body,
    global: { plugins: [ElementPlus, router] },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return { wrapper, runtime, setup }
}
it('按参考图展示整页六步引导和真实商品数量，不伪造学习进度', async () => {
  const { wrapper, runtime } = await fixture()
  const run = vi.spyOn(runtime, 'run')
  expect(wrapper.find('.shop-setup-page').exists()).toBe(true)
  expect(wrapper.findAll('.wizard-step')).toHaveLength(6)
  expect(wrapper.find('[data-product-count]').text()).toBe('3')
  expect(wrapper.text()).not.toContain('正在后台学习')
  await wrapper.find('[data-start]').trigger('click')
  expect(wrapper.find('[data-style="practical"]').attributes('aria-checked')).toBe('true')
  await wrapper.find('[data-style="professional"]').trigger('click')
  expect(wrapper.find('.conversation-preview').text()).toContain('示例')
  expect(run).not.toHaveBeenCalled()
})
it('物流至少填发货地、快递和指定快递选择；前后步骤保留填写值', async () => {
  const { wrapper, setup } = await fixture()
  await wrapper.find('[data-start]').trigger('click')
  await wrapper.find('[data-next]').trigger('click')
  expect(setup.step).toBe(2)
  await wrapper.find('[data-next]').trigger('click')
  expect(setup.step).toBe(2)
  expect(wrapper.text()).toContain('请至少选择一个发货地')
  setup.draft.origins = ['浙江']
  setup.draft.carriers = ['圆通快递', '申通快递']
  setup.draft.designatedCourier = false
  await wrapper.find('[data-next]').trigger('click')
  expect(setup.step).toBe(2)
  expect(wrapper.text()).toContain('请选择或填写通常的发货时间')
  setup.draft.dispatchTime = '48小时内'
  setup.draft.freightInsurance = true
  await wrapper.find('[data-next]').trigger('click')
  expect(setup.step).toBe(2)
  expect(wrapper.text()).toContain('请选择运费险超额部分承担方')
  setup.draft.insuranceExcessPayer = 'merchant'
  await wrapper.find('[data-next]').trigger('click')
  expect(setup.step).toBe(3)
  await wrapper.find('[data-back]').trigger('click')
  expect(setup.draft.carriers).toEqual(['圆通快递', '申通快递'])
})
it('保存失败不显示完成，不开启AI', async () => {
  const { wrapper, setup, runtime } = await fixture()
  setup.step = 4
  vi.spyOn(setup, 'saveRules').mockImplementation(async () => {
    setup.error = '保存失败'
    return false
  })
  await flushPromises()
  await wrapper.find('[data-save]').trigger('click')
  await flushPromises()
  expect(setup.step).toBe(4)
  expect(wrapper.text()).toContain('保存失败')
  expect(runtime.snapshot.stores[0]?.aiEnabled).toBe(false)
})
it('载入期间工作区变化时，不回填旧店规则或保留旧加载状态', async () => {
  const { setup, runtime } = await fixture()
  let done!: (value: { status: 'ok'; message: string; data: Record<string, unknown> }) => void
  vi.spyOn(runtime, 'run').mockImplementation(
    () =>
      new Promise((resolve) => {
        done = resolve
      }),
  )
  const job = setup.loadRules()
  runtime.snapshot.workspaceId = 'new-workspace'
  done({
    status: 'ok',
    message: '',
    data: { revision: 0, profiles: [], bindings: {}, globalPrompt: '', globalMaxReplyChars: 200 },
  })
  await job
  expect(setup.storeId).toBe('')
  expect(setup.loading).toBe(false)
  expect(setup.loaded).toBe(false)
})
it('保存期间表单禁用，成功后摘要使用实际填写内容', async () => {
  const { wrapper, setup } = await fixture()
  setup.step = 4
  setup.saving = true
  await flushPromises()
  expect(wrapper.find('fieldset.wizard-fields').attributes('disabled')).toBeDefined()
  setup.saving = false
  setup.draft.origins = ['浙江']
  setup.draft.carriers = ['圆通快递']
  setup.draft.dispatchTime = '48小时内'
  vi.spyOn(setup, 'saveRules').mockImplementation(async () => {
    setup.saved = true
    return true
  })
  await flushPromises()
  await wrapper.find('[data-save]').trigger('click')
  await flushPromises()
  expect(setup.step).toBe(5)
  expect(wrapper.text()).toContain('48小时内')
  expect(wrapper.text()).toContain('圆通快递')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '重新修改')!
    .trigger('click')
  expect(setup.saved).toBe(false)
  setup.draft.style = 'gentle'
  setup.dismiss()
  setup.open('shop-a')
  expect(setup.draft.style).toBe('gentle')
})
it('稍后配置保留当前工作区临时草稿，工作区切换后清除', async () => {
  const { setup, runtime } = await fixture()
  setup.step = 2
  setup.draft.origins = ['浙江']
  setup.dismiss()
  setup.open('shop-a')
  expect(setup.step).toBe(2)
  expect(setup.draft.origins).toEqual(['浙江'])
  setup.dismiss()
  runtime.snapshot.workspaceId = 'new-workspace'
  setup.open('shop-a')
  expect(setup.draft.origins).toEqual([])
})
it('恢复草稿后保存成功，再次打开以已保存规则为准', async () => {
  const { setup, runtime } = await fixture()
  let revision = 0
  const profiles: ModelProfile[] = [],
    bindings: Record<string, string> = {}
  vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    if (command.action === 'list-model-profiles')
      return {
        status: 'ok',
        message: '',
        data: {
          revision,
          profiles: profiles.map((p) => ({ ...p })),
          bindings: { ...bindings },
          globalPrompt: '',
          globalMaxReplyChars: 200,
        },
      }
    if (command.action === 'save-model-profile') {
      const profile = profileSchema.parse({ id: 'profile-a', version: 1, ...command.values })
      profiles.push(profile)
      revision++
      return { status: 'ok', message: '', data: { ...profile } }
    }
    if (command.action === 'bind-model-profile') {
      bindings[command.storeId!] = String(command.values?.profileId)
      revision++
      return { status: 'ok', message: '', data: {} }
    }
    throw Error('非预期业务命令')
  })
  Object.assign(setup.draft, {
    origins: ['浙江'],
    carriers: ['圆通快递'],
    designatedCourier: false,
    dispatchTime: '24小时内',
    freightInsurance: false,
    exchangeSupported: false,
    returnSupported: false,
    cashbackSupported: false,
    compensationSupported: false,
  })
  setup.dismiss()
  setup.open('shop-a')
  await setup.loadRules()
  setup.draft.style = 'cool'
  expect(await setup.saveRules()).toBe(true)
  setup.dismiss()
  setup.open('shop-a')
  await setup.loadRules()
  expect(setup.draft.style).toBe('cool')
  expect(setup.step).toBe(0)
})

it('恢复步骤点击和固定1秒选项，保存时锁定跳转', async () => {
  const { wrapper, setup, runtime } = await fixture()
  const steps = wrapper.findAll('button.wizard-step')
  expect(steps).toHaveLength(6)
  expect(steps[5]!.attributes('disabled')).toBeDefined()
  await steps[2]!.trigger('click')
  setup.draft.origins = ['浙江']
  await steps[1]!.trigger('click')
  expect(setup.step).toBe(1)
  expect(setup.draft.origins).toEqual(['浙江'])
  const pacing = wrapper.find('.reply-pacing')
  const select = pacing.findComponent({ name: 'ElSelect' })
  expect(select.props('modelValue')).toBe('random-1-3')
  const expected = { ...runtime.snapshot.config.reply.pacing }
  runtime.available = true
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '已保存', data: {} })
  select.vm.$emit('update:modelValue', 'fixed-1')
  await flushPromises()
  await pacing.trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'REPLY_PACING',
    values: { mode: 'fixed-1', customMinSeconds: 1, customMaxSeconds: 3, expected },
  })
  setup.saving = true
  await flushPromises()
  await steps[4]!.trigger('click')
  expect(setup.step).toBe(1)
})

it('物流与发货政策同页填写，下一步进入接待设置', async () => {
  const { wrapper, setup } = await fixture()
  await wrapper.findAll('.wizard-step')[2]!.trigger('click')
  expect(wrapper.findAll('.wizard-step')[2]!.text()).toContain('物流与发货政策')
  for (const label of [
    '发货地',
    '常用快递',
    '支持指定快递',
    '发货时效',
    '提供运费险',
    '其他发货说明',
  ])
    expect(wrapper.find(`[aria-label="${label}"]`).exists()).toBe(true)
  expect(wrapper.text()).toContain('填写进度 40%')
  Object.assign(setup.draft, {
    origins: ['浙江'],
    carriers: ['圆通快递'],
    designatedCourier: false,
    dispatchTime: '24小时内',
    freightInsurance: false,
  })
  await wrapper.find('[data-next]').trigger('click')
  expect(wrapper.text()).toContain('接待设置')
  expect(wrapper.findAllComponents({ name: 'ShopOpsPanel' })).toHaveLength(2)
  expect(
    wrapper.findAllComponents({ name: 'ShopOpsPanel' }).map((p) => p.props('storeId')),
  ).toEqual(['shop-a', 'shop-a'])
  await wrapper.find('[data-next]').trigger('click')
  expect(wrapper.text()).toContain('售后政策设置')
  expect(wrapper.find('[data-save]').exists()).toBe(true)
  await wrapper.find('[data-back]').trigger('click')
  await wrapper.find('[data-back]').trigger('click')
  expect(setup.draft.dispatchTime).toBe('24小时内')
})

it('接待设置始终保存向导店铺，移除配置中心两个菜单入口', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  runtime.selectedStoreId = 'another-shop'
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '已保存', data: {} })
  const panels = wrapper.findAllComponents({ name: 'ShopOpsPanel' })
  expect(wrapper.find('.runtime-store-select').exists()).toBe(false)
  const inherit = panels[0]!
    .findAllComponents({ name: 'ElSwitch' })
    .find((control) => control.classes().includes('store-inherit-switch'))!
  inherit.vm.$emit('update:modelValue', false)
  inherit.vm.$emit('change', false)
  await panels[1]!.get('textarea[aria-label="文字欢迎语"]').setValue('欢迎光临')
  await panels[1]!.find('form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'save-store-handoff', storeId: 'shop-a' }),
  )
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'save-welcome',
      storeId: 'shop-a',
      values: expect.objectContaining({ text: '欢迎光临' }),
    }),
  )
  const { navGroups } = await import('../src/app/navigation')
  const children = navGroups.flatMap((g) => g.items).find((i) => i.key === 'shops')!.children!
  expect(children.map((i) => i.key)).toEqual(['auto', 'image'])
}, 15_000)

it('接待草稿在前后步骤及关闭重开后保留，换工作区后清除', async () => {
  const { wrapper, setup, runtime } = await fixture()
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  await wrapper.get('textarea[aria-label="文字欢迎语"]').setValue('未保存的欢迎语')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '添加媒体')!
    .trigger('click')
  await wrapper
    .get('.reception-rules input[type="url"]')
    .setValue('https://example.com/welcome.png')
  await wrapper.get('textarea[aria-label="全局人工处理关键词"]').setValue('未保存的关键词')
  await wrapper.find('[data-next]').trigger('click')
  await wrapper.find('[data-back]').trigger('click')
  expect(
    (wrapper.get('textarea[aria-label="文字欢迎语"]').element as HTMLTextAreaElement).value,
  ).toBe('未保存的欢迎语')
  expect(
    (wrapper.get('.reception-rules input[type="url"]').element as HTMLInputElement).value,
  ).toBe('https://example.com/welcome.png')
  setup.dismiss()
  await flushPromises()
  setup.open('shop-a')
  await flushPromises()
  expect(
    (wrapper.get('textarea[aria-label="全局人工处理关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('未保存的关键词')
  expect(
    (wrapper.get('textarea[aria-label="文字欢迎语"]').element as HTMLTextAreaElement).value,
  ).toBe('未保存的欢迎语')
  setup.dismiss()
  await flushPromises()
  runtime.snapshot.workspaceId = 'another-workspace'
  setup.open('shop-a')
  await flushPromises()
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  expect(
    (wrapper.get('textarea[aria-label="文字欢迎语"]').element as HTMLTextAreaElement).value,
  ).toBe('')
})

it('接待保存期间禁止离开步骤，完成后恢复最新版本', async () => {
  const { wrapper, setup, runtime } = await fixture()
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  runtime.available = true
  let complete!: () => void
  vi.spyOn(runtime, 'run').mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = () => {
          runtime.snapshot.welcomeByStore['shop-a'] = {
            text: '保存中的欢迎语',
            enabled: false,
            version: 1,
          }
          resolve({
            status: 'ok',
            message: '已保存',
            data: { ...runtime.snapshot.welcomeByStore['shop-a'] },
          })
        }
      }),
  )
  await wrapper.get('textarea[aria-label="文字欢迎语"]').setValue('保存中的欢迎语')
  await wrapper.findAllComponents({ name: 'ShopOpsPanel' })[1]!.find('form').trigger('submit')
  expect(wrapper.get('[data-next]').attributes('disabled')).toBeDefined()
  expect(wrapper.get('[data-dismiss]').attributes('disabled')).toBeDefined()
  await wrapper.get('[data-next]').trigger('click')
  expect(setup.step).toBe(3)
  complete()
  await flushPromises()
  await wrapper.get('[data-next]').trigger('click')
  await wrapper.get('[data-back]').trigger('click')
  expect(wrapper.text()).not.toContain('配置已更新，当前草稿仍保留')
  expect(
    (wrapper.get('textarea[aria-label="文字欢迎语"]').element as HTMLTextAreaElement).value,
  ).toBe('保存中的欢迎语')
})
it('未编辑的全局关键词不作为旧草稿恢复', async () => {
  const { wrapper, runtime } = await fixture()
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  await wrapper.get('[data-next]').trigger('click')
  runtime.snapshot.config.safety.handoffKeywords = ['最新关键词']
  await wrapper.get('[data-back]').trigger('click')
  expect(
    (wrapper.get('textarea[aria-label="全局人工处理关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('最新关键词')
})

it('保存期间工作区失效后，新向导不会保留旧的忙碌锁', async () => {
  const { wrapper, setup, runtime } = await fixture()
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const panel = wrapper.findAllComponents({ name: 'ShopOpsPanel' })[0]!
  panel.vm.$emit('busy', true)
  await flushPromises()
  expect(wrapper.get('[data-next]').attributes('disabled')).toBeDefined()
  runtime.snapshot.workspaceId = 'replacement-workspace'
  await flushPromises()
  setup.open('shop-a')
  await flushPromises()
  await wrapper.get('[data-start]').trigger('click')
  expect(wrapper.get('[data-next]').attributes('disabled')).toBeUndefined()
})

it('全局与客服接管关键词并排等宽、等高的紧凑输入区，不再提供转接保存按钮', async () => {
  const { wrapper, setup, runtime } = await fixture()
  runtime.available = true
  setup.step = 3
  await flushPromises()
  const grid = wrapper.get('.reception-keyword-settings')
  expect(grid.findAll('.keyword-setting-card')).toHaveLength(2)
  expect(grid.findAll('.keyword-setting-card .el-textarea__inner')).toHaveLength(2)
  expect(
    grid.findAll('.keyword-setting-card textarea').map((input) => input.attributes('rows')),
  ).toEqual(['3', '3'])
  const buttonTexts = wrapper
    .findAllComponents({ name: 'ShopOpsPanel' })[0]!
    .findAll('button')
    .map((button) => button.text())
  expect(buttonTexts).not.toContain('保存配置')
  expect(buttonTexts).not.toContain('保存全局关键词')
  expect(buttonTexts).not.toContain('保存客服接管关键词')
  expect(wrapper.find('.keyword-switch-handoff').exists()).toBe(true)
  expect(wrapper.find('.keyword-switch-manual').exists()).toBe(true)
})

it('非延后保存的继承开关和本店关键词也即时自动保存', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '已保存', data: {} })
  const inherit = wrapper
    .findAllComponents({ name: 'ElSwitch' })
    .find((control) => control.classes().includes('store-inherit-switch'))!
  inherit.vm.$emit('update:modelValue', false)
  inherit.vm.$emit('change', false)
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-store-handoff',
    storeId: 'shop-a',
    values: { mode: 'custom', keywords: [] },
  })
  const input = wrapper.get('textarea[aria-label="本店关键词"]')
  await input.setValue('本店转人工')
  await input.trigger('blur')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-store-handoff',
    storeId: 'shop-a',
    values: { mode: 'custom', keywords: ['本店转人工'] },
  })
  inherit.vm.$emit('update:modelValue', true)
  inherit.vm.$emit('change', true)
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-store-handoff',
    storeId: 'shop-a',
    values: { mode: 'inherit' },
  })
})

it('客服接管关键词在失焦后自动保存，成功才显示保存成功，未修改的失焦不请求', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const area = wrapper.get('.reception-manual')
  expect(area.text()).toContain('客服接管关键词')
  expect(area.text()).toContain('全局')
  expect(area.text()).toContain('客服发出后暂停当前会话 AI')
  const input = area.get('textarea[aria-label="客服接管关键词"]')
  expect((input.element as HTMLTextAreaElement).value).toBe('')
  const run = vi.spyOn(runtime, 'run').mockResolvedValue({
    status: 'ok',
    message: '客服接管关键词已保存',
    data: {},
  })
  const success = vi.spyOn(ElMessage, 'success')
  await input.trigger('blur')
  expect(run).not.toHaveBeenCalled()
  await input.setValue(' 我来接待 \n\n转人工 \n我来接待')
  await input.trigger('blur')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'RECEPTION_KEYWORDS',
    values: {
      kind: 'manual',
      mode: 'keywords',
      keywords: ['我来接待', '转人工'],
      expectedKeywords: [],
    },
  })
  expect(run).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'save-store-handoff' }))
  expect(success).toHaveBeenCalledWith('保存成功')
})

it('关键词开关即时保存且保留原文，运行时快照仍保存原始关键词', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    const values = command.values ?? {}
    if (values.mode === 'keywords') {
      runtime.snapshot.config.safety.handoffKeywords = [...(values.keywords as string[])]
      return { status: 'ok', message: '已保存', data: {} }
    }
    runtime.snapshot.config.safety.handoffKeywordsEnabled = Boolean(values.enabled)
    return { status: 'ok', message: '已保存', data: {} }
  })
  const success = vi.spyOn(ElMessage, 'success')
  const input = wrapper.get('textarea[aria-label="全局人工处理关键词"]')
  await input.setValue('投诉')
  await input.trigger('blur')
  await flushPromises()
  const switchControl = wrapper
    .findAllComponents({ name: 'ElSwitch' })
    .find((control) => control.classes().includes('keyword-switch-handoff'))!
  switchControl.vm.$emit('update:modelValue', false)
  switchControl.vm.$emit('change', false)
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'RECEPTION_KEYWORDS',
    values: {
      kind: 'handoff',
      mode: 'enabled',
      enabled: false,
      expectedEnabled: true,
    },
  })
  expect((input.element as HTMLTextAreaElement).value).toBe('投诉')
  expect(runtime.snapshot.config.safety.handoffKeywords).toEqual(['投诉'])
  expect(success).toHaveBeenCalledWith('保存成功')
})

it('关键词开关保存失败时回退开关并保留文本草稿', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const input = wrapper.get('textarea[aria-label="客服接管关键词"]')
  await input.setValue('保留的草稿')
  vi.spyOn(runtime, 'run').mockRejectedValue(new Error('开关保存失败'))
  const success = vi.spyOn(ElMessage, 'success')
  const control = wrapper
    .findAllComponents({ name: 'ElSwitch' })
    .find((item) => item.classes().includes('keyword-switch-manual'))!
  control.vm.$emit('update:modelValue', false)
  control.vm.$emit('change', false)
  await flushPromises()
  expect(control.props('modelValue')).toBe(true)
  expect(wrapper.text()).toContain('开关保存失败')
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('保留的草稿')
  expect(success).not.toHaveBeenCalled()
})

it('客服接管关键词草稿在步骤和关闭重开后保留，切换工作区后清除', async () => {
  const { wrapper, setup, runtime } = await fixture()
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const input = wrapper.get('textarea[aria-label="客服接管关键词"]')
  await input.setValue('未保存的客服接管关键词')
  await wrapper.find('[data-next]').trigger('click')
  await wrapper.find('[data-back]').trigger('click')
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('未保存的客服接管关键词')
  setup.dismiss()
  await flushPromises()
  setup.open('shop-a')
  await flushPromises()
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('未保存的客服接管关键词')
  setup.dismiss()
  await flushPromises()
  runtime.snapshot.workspaceId = 'another-workspace'
  setup.open('shop-a')
  await flushPromises()
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('')
})

it('客服接管关键词保存失败显示错误并保留草稿，不伪造成功', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const input = wrapper.get('textarea[aria-label="客服接管关键词"]')
  await input.setValue('需要保留的关键词')
  vi.spyOn(runtime, 'run').mockRejectedValue(new Error('客服接管关键词保存失败'))
  const success = vi.spyOn(ElMessage, 'success')
  await input.trigger('blur')
  await flushPromises()
  expect(wrapper.text()).toContain('客服接管关键词保存失败')
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('需要保留的关键词')
  expect(success).not.toHaveBeenCalled()
})

it('提交等待期间继续编辑并失焦时排队保存，不丢失较新的草稿', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const input = wrapper.get('textarea[aria-label="客服接管关键词"]')
  const requests: {
    command: CommandInput
    resolve: () => void
  }[] = []
  vi.spyOn(runtime, 'run').mockImplementation(
    (command) =>
      new Promise((resolve) => {
        requests.push({
          command,
          resolve: () => {
            runtime.snapshot.config.safety.manualReplyKeywords = [
              ...((command.values?.keywords as string[]) ?? []),
            ]
            resolve({ status: 'ok', message: '已保存', data: {} })
          },
        })
      }),
  )
  await input.setValue('已提交甲')
  await input.trigger('blur')
  await flushPromises()
  expect(requests).toHaveLength(1)
  await input.setValue('等待期间新输入乙')
  await input.trigger('blur')
  await flushPromises()
  expect(requests).toHaveLength(1)
  requests[0]!.resolve()
  await flushPromises()
  expect(requests).toHaveLength(2)
  expect(requests[1]!.command.values).toEqual({
    kind: 'manual',
    mode: 'keywords',
    keywords: ['等待期间新输入乙'],
    expectedKeywords: ['已提交甲'],
  })
  requests[1]!.resolve()
  await flushPromises()
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('等待期间新输入乙')
})

it('切店后迟到的客服接管关键词保存不提示成功也不回填新页面', async () => {
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.snapshot.workspaceId = 'panel-workspace'
  runtime.snapshot.stores = [
    {
      id: 'shop-a',
      storeName: '甲店',
      platform: 'pdd-web',
      group: '',
      aiEnabled: false,
      runtime: { open: true, online: true },
    },
    {
      id: 'shop-b',
      storeName: '乙店',
      platform: 'pdd-web',
      group: '',
      aiEnabled: false,
      runtime: { open: true, online: true },
    },
  ]
  runtime.available = true
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  await router.push('/')
  const wrapper = mount(ShopOpsPanel, {
    props: { storeId: 'shop-a', viewKey: 'transfer' },
    global: { plugins: [ElementPlus, router] },
  })
  wrappers.push(wrapper)
  await flushPromises()
  const success = vi.spyOn(ElMessage, 'success')
  const input = wrapper.get('textarea[aria-label="客服接管关键词"]')
  await input.setValue('甲店草稿')
  let complete!: (value: { status: 'ok'; message: string; data: Record<string, unknown> }) => void
  vi.spyOn(runtime, 'run').mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  await input.trigger('blur')
  await flushPromises()
  await wrapper.setProps({ storeId: 'shop-b' })
  await flushPromises()
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('')
  complete({ status: 'ok', message: '客服接管关键词已保存', data: {} })
  await flushPromises()
  expect(success).not.toHaveBeenCalled()
})

it('组件卸载后迟到保存不提示成功也不回填', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const input = wrapper.get('textarea[aria-label="客服接管关键词"]')
  await input.setValue('卸载前草稿')
  let complete!: (value: { status: 'ok'; message: string; data: Record<string, unknown> }) => void
  vi.spyOn(runtime, 'run').mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  const success = vi.spyOn(ElMessage, 'success')
  await input.trigger('blur')
  await flushPromises()
  wrapper.unmount()
  wrappers.splice(wrappers.indexOf(wrapper), 1)
  complete({ status: 'ok', message: '已保存', data: {} })
  await flushPromises()
  expect(success).not.toHaveBeenCalled()
})

it('外部更新客服接管关键词后，旧草稿仍用载入时的 expected 提交', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  const input = wrapper.get('textarea[aria-label="客服接管关键词"]')
  await input.setValue('甲草稿')
  runtime.snapshot.config.safety.manualReplyKeywords = ['乙先保存']
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '客服接管关键词已保存', data: {} })
  await input.trigger('blur')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'RECEPTION_KEYWORDS',
    values: {
      kind: 'manual',
      mode: 'keywords',
      keywords: ['甲草稿'],
      expectedKeywords: [],
    },
  })
})

it('未保存的客服接管草稿重挂后保留载入时的 expected', async () => {
  const { wrapper, setup, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  await wrapper.get('textarea[aria-label="客服接管关键词"]').setValue('甲草稿')
  runtime.snapshot.config.safety.manualReplyKeywords = ['乙先保存']
  setup.loaded = true
  setup.dismiss()
  await flushPromises()
  setup.open('shop-a')
  await flushPromises()
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('甲草稿')
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '客服接管关键词已保存', data: {} })
  await wrapper.get('textarea[aria-label="客服接管关键词"]').trigger('blur')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'RECEPTION_KEYWORDS',
    values: {
      kind: 'manual',
      mode: 'keywords',
      keywords: ['甲草稿'],
      expectedKeywords: [],
    },
  })
})

it('未保存的全局关键词草稿重挂后也保留载入时的 expected', async () => {
  const { wrapper, setup, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  await wrapper.get('textarea[aria-label="全局人工处理关键词"]').setValue('全局甲')
  runtime.snapshot.config.safety.handoffKeywords = ['外部乙']
  setup.loaded = true
  setup.dismiss()
  await flushPromises()
  setup.open('shop-a')
  await flushPromises()
  expect(
    (wrapper.get('textarea[aria-label="全局人工处理关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('全局甲')
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '已保存', data: {} })
  await wrapper.get('textarea[aria-label="全局人工处理关键词"]').trigger('blur')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'RECEPTION_KEYWORDS',
    values: {
      kind: 'handoff',
      mode: 'keywords',
      keywords: ['全局甲'],
      expectedKeywords: [],
    },
  })
})

it('冲突载入最新关键词只替换本字段，不覆盖其他未保存草稿', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  await wrapper.get('textarea[aria-label="客服接管关键词"]').setValue('甲草稿')
  await wrapper.get('textarea[aria-label="全局人工处理关键词"]').setValue('买家人工草稿')
  await wrapper.get('textarea[aria-label="文字欢迎语"]').setValue('欢迎草稿')
  runtime.snapshot.config.safety.manualReplyKeywords = ['最新关键词']
  await flushPromises()
  const run = vi.spyOn(runtime, 'run')
  const button = wrapper.findAll('button').find((item) => item.text() === '载入最新关键词')
  expect(button).toBeTruthy()
  await button!.trigger('click')
  await flushPromises()
  expect(
    (wrapper.get('textarea[aria-label="客服接管关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('最新关键词')
  expect(
    (wrapper.get('textarea[aria-label="全局人工处理关键词"]').element as HTMLTextAreaElement).value,
  ).toBe('买家人工草稿')
  expect(
    (wrapper.get('textarea[aria-label="文字欢迎语"]').element as HTMLTextAreaElement).value,
  ).toBe('欢迎草稿')
  expect(run).not.toHaveBeenCalled()
})

it('全局人工关键词与平台接待规则常驻展开，编辑不触发保存', async () => {
  const { wrapper, setup, runtime } = await fixture()
  runtime.available = true
  const run = vi.spyOn(runtime, 'run')
  setup.step = 3
  await flushPromises()
  const summaries = wrapper.findAll('summary').map((node) => node.text())
  expect(summaries.some((text) => text.includes('全局人工关键词'))).toBe(false)
  expect(summaries.some((text) => text.includes('平台接待规则与能力'))).toBe(false)
  const input = wrapper.get('textarea[aria-label="全局人工处理关键词"]')
  expect(input.element.closest('details')).toBeNull()
  const globalTitle = wrapper.findAll('h3').find((node) => node.text().includes('全局人工关键词'))
  expect(globalTitle).toBeTruthy()
  expect(globalTitle!.element.closest('details')).toBeNull()
  const rulesTitle = wrapper
    .findAll('h3')
    .find((node) => node.text().includes('平台接待规则与能力'))
  expect(rulesTitle).toBeTruthy()
  expect(rulesTitle!.element.closest('details')).toBeNull()
  expect(wrapper.find('.reception-rules').exists()).toBe(true)
  await input.setValue('退款争议\n需要人工')
  expect(wrapper.get('textarea[aria-label="全局人工处理关键词"]').element).toBe(input.element)
  expect((input.element as HTMLTextAreaElement).value).toBe('退款争议\n需要人工')
  expect(run).not.toHaveBeenCalled()
  await input.trigger('blur')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'RECEPTION_KEYWORDS',
    values: {
      kind: 'handoff',
      mode: 'keywords',
      keywords: ['退款争议', '需要人工'],
      expectedKeywords: [],
    },
  })
})

it('历史平台操作仍保留折叠', async () => {
  const previous = window.yunduoDesktop
  const now = Date.now()
  const run: SchedulerRun = {
    id: 'history-run',
    taskId: 'rule',
    storeId: 'shop-a',
    uid: 'buyer',
    occurrence: now,
    action: { kind: 'welcome-text', text: '历史内容' },
    state: 'confirmed',
    reason: '已确认执行',
    createdAt: now,
    expiresAt: now + 600000,
  }
  window.yunduoDesktop = {
    ...getDesktop(),
    isElectron: true,
    receptionSnapshot: async (workspaceId) => ({
      workspaceId,
      rules: [],
      runs: [run],
      facts: [],
    }),
    receptionExecute: async (command) => ({
      workspaceId: command.workspaceId,
      rules: [],
      runs: [run],
      facts: [],
    }),
  }
  try {
    setActivePinia(createPinia())
    const runtime = useRuntimeStore()
    runtime.snapshot.workspaceId = 'panel-workspace'
    runtime.snapshot.stores = [
      {
        id: 'shop-a',
        storeName: '甲店',
        platform: 'pdd-web',
        group: '',
        aiEnabled: false,
        runtime: { open: true, online: true },
      },
    ]
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { template: '<div />' } }],
    })
    await router.push('/')
    const wrapper = mount(ShopOpsPanel, {
      props: { storeId: 'shop-a', viewKey: 'transfer', embedded: true },
      global: { plugins: [ElementPlus, router] },
    })
    wrappers.push(wrapper)
    await flushPromises()
    const details = wrapper
      .findAll('details')
      .find((node) => node.get('summary').text().includes('历史平台操作'))
    expect(details).toBeTruthy()
    expect(details!.element.open).toBe(false)
  } finally {
    if (previous) window.yunduoDesktop = previous
    else delete window.yunduoDesktop
  }
})
