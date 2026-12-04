import { afterEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus, { ElMessage } from 'element-plus'
import ReplyPacingSettings from '../src/modules/settings/components/ReplyPacingSettings.vue'
import ShopSetupGuide from '../src/modules/shops/components/ShopSetupGuide.vue'
import ShopOpsPanel from '../src/modules/reception/components/ShopOpsPanel.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { useShopSetupStore } from '../src/modules/shops/setup-store'
import {
  defaultReplyPacing,
  profileSchema,
  replyPacingSchema,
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
it('回复间隔自动保存最新选择，以已确认的回执推进版本，只对最终选项提示成功', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  const success = vi.spyOn(ElMessage, 'success')
  const resolvers: Array<() => void> = []
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    const value = replyPacingSchema.parse(command.values)
    await new Promise<void>((resolve) => resolvers.push(resolve))
    runtime.snapshot.pacingByStore[command.storeId!] = value
    return { status: 'ok', message: '已保存', data: { pacing: value } }
  })
  await wrapper.find('[data-start]').trigger('click')
  const pacing = wrapper.get('.reply-pacing')
  const select = pacing.getComponent({ name: 'ElSelect' })
  expect(select.props('modelValue')).toBe('random-1-3')
  await select.get('.el-select__wrapper').trigger('click')
  await flushPromises()
  expect(
    [...document.querySelectorAll('.el-select-dropdown__item')].map((el) => el.textContent?.trim()),
  ).toEqual(['1～3 秒随机（默认）', '2～3 秒随机', '3～6 秒随机', '自定义随机范围', '固定 1 秒'])
  expect(pacing.find('button[type="submit"]').exists()).toBe(false)
  select.vm.$emit('update:modelValue', 'random-2-3')
  await flushPromises()
  expect(wrapper.get('[data-next]').attributes('disabled')).toBeDefined()
  expect(pacing.element.closest('fieldset')?.disabled).toBe(false)
  expect(success).not.toHaveBeenCalled()
  select.vm.$emit('update:modelValue', 'fixed-1')
  select.vm.$emit('update:modelValue', 'random-3-6')
  await flushPromises()
  expect(run).toHaveBeenCalledTimes(1)
  resolvers.shift()!()
  await flushPromises()
  expect(select.props('modelValue')).toBe('random-3-6')
  expect(success).not.toHaveBeenCalled()
  expect(run.mock.calls[1]![0]).toMatchObject({
    screenId: 'REPLY_PACING',
    storeId: 'shop-a',
    values: { mode: 'random-3-6', expected: { ...defaultReplyPacing, mode: 'random-2-3' } },
  })
  resolvers.shift()!()
  await flushPromises()
  expect(success).toHaveBeenCalledOnce()
  expect(pacing.get('.pacing-current').attributes('title')).toContain('3～6 秒随机')
})

it('自定义范围合法时自动保存，非法期间不发出保存', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    const value = replyPacingSchema.parse(command.values)
    runtime.snapshot.pacingByStore[command.storeId!] = value
    return { status: 'ok', message: '已保存', data: { pacing: value } }
  })
  await wrapper.find('[data-start]').trigger('click')
  const pacing = wrapper.get('.reply-pacing')
  pacing.getComponent({ name: 'ElSelect' }).vm.$emit('update:modelValue', 'custom')
  await flushPromises()
  expect(run).toHaveBeenCalledOnce()
  const inputs = pacing.findAllComponents({ name: 'ElInputNumber' })
  inputs[0]!.vm.$emit('update:modelValue', 5)
  await flushPromises()
  expect(run).toHaveBeenCalledOnce()
  expect(wrapper.get('.pacing-error').text()).toContain('下限不能大于上限')
  inputs[1]!.vm.$emit('update:modelValue', 9)
  await flushPromises()
  expect(run.mock.calls[1]![0].values).toEqual({
    mode: 'custom',
    customMinSeconds: 5,
    customMaxSeconds: 9,
    expected: { ...defaultReplyPacing, mode: 'custom' },
  })
  expect(pacing.get('.pacing-current').attributes('title')).toContain('5～9 秒随机')
})

it('复用来源间隔仅预览，手动选择后立即按目标店铺的旧值保存', async () => {
  const { runtime } = await fixture()
  runtime.available = true
  const target = { ...defaultReplyPacing, mode: 'fixed-1' as const }
  const source = { ...defaultReplyPacing, mode: 'random-2-3' as const }
  runtime.snapshot.pacingByStore['shop-a'] = target
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    const value = replyPacingSchema.parse(command.values)
    runtime.snapshot.pacingByStore[command.storeId!] = value
    return { status: 'ok', message: '已保存', data: { pacing: value } }
  })
  const component = mount(ReplyPacingSettings, {
    props: { storeId: 'shop-a', deferred: source, deferredBaseline: target },
    global: { plugins: [ElementPlus] },
  })
  wrappers.push(component)
  const select = component.getComponent({ name: 'ElSelect' })
  expect(select.props('modelValue')).toBe(source.mode)
  expect(run).not.toHaveBeenCalled()
  select.vm.$emit('update:modelValue', 'random-3-6')
  await flushPromises()
  const next = { ...target, mode: 'random-3-6' }
  expect(run.mock.calls[0]![0]).toMatchObject({
    storeId: 'shop-a',
    values: { ...next, expected: target },
  })
  expect(component.emitted('confirmed')).toEqual([[next, true]])
})

it.each(['切店', '卸载'])(
  '%s 后仍保存原店最后选择，新界面不会收到旧店的成功提示',
  async (event) => {
    const { runtime } = await fixture()
    runtime.available = true
    const success = vi.spyOn(ElMessage, 'success')
    let deliver = () => {}
    const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
      await new Promise<void>((resolve) => {
        deliver = resolve
      })
      return {
        status: 'ok',
        message: '',
        data: { pacing: replyPacingSchema.parse(command.values) },
      }
    })
    const component = mount(ReplyPacingSettings, {
      props: { storeId: 'shop-a' },
      global: { plugins: [ElementPlus] },
    })
    const select = component.getComponent({ name: 'ElSelect' })
    select.vm.$emit('update:modelValue', 'random-2-3')
    await flushPromises()
    select.vm.$emit('update:modelValue', 'random-3-6')
    if (event === '切店') {
      wrappers.push(component)
      await component.setProps({ storeId: 'shop-b' })
    } else {
      component.unmount()
    }
    deliver()
    await flushPromises()
    expect(run.mock.calls[1]![0]).toMatchObject({
      storeId: 'shop-a',
      values: { mode: 'random-3-6', expected: { mode: 'random-2-3' } },
    })
    deliver()
    await flushPromises()
    expect(success).not.toHaveBeenCalled()
    expect(component.emitted('confirmed')).toBeUndefined()
    if (event === '切店') expect(select.props('modelValue')).toBe(defaultReplyPacing.mode)
  },
)

it('本店 CAS 回执成功时即提示保存，快照可以稍后同步', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  const success = vi.spyOn(ElMessage, 'success')
  vi.spyOn(runtime, 'run').mockImplementation(async (command) => ({
    status: 'ok',
    message: '',
    data: { pacing: replyPacingSchema.parse(command.values) },
  }))
  await wrapper.find('[data-start]').trigger('click')
  const select = wrapper.get('.reply-pacing').getComponent({ name: 'ElSelect' })
  select.vm.$emit('update:modelValue', 'random-3-6')
  await flushPromises()
  expect(select.props('modelValue')).toBe('random-3-6')
  expect(success).toHaveBeenCalledOnce()
  expect(wrapper.find('.pacing-error').exists()).toBe(false)
})

it('未收到本店对应的保存回执不提示成功', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.available = true
  const success = vi.spyOn(ElMessage, 'success')
  vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  await wrapper.find('[data-start]').trigger('click')
  wrapper
    .get('.reply-pacing')
    .getComponent({ name: 'ElSelect' })
    .vm.$emit('update:modelValue', 'fixed-1')
  await flushPromises()
  expect(success).not.toHaveBeenCalled()
  expect(wrapper.get('.pacing-error').text()).toContain('未能确认')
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
  runtime.snapshot.pacingByStore[useShopSetupStore().storeId] = {
    mode: 'fixed-1',
    customMinSeconds: 8,
    customMaxSeconds: 9,
  }
  await flushPromises()
  expect(select.props('modelValue')).toBe('custom')
  expect(
    inputs.map((input: { props(name: string): unknown }) => input.props('modelValue')),
  ).toEqual([2, 5])
  expect(pacing.find('.pacing-current').attributes('title')).toContain('固定 1 秒')
  await wrapper.get('button[aria-label="重新载入已保存设置"]').trigger('click')
  await flushPromises()
  expect(select.props('modelValue')).toBe('fixed-1')
  expect(pacing.findAllComponents({ name: 'ElInputNumber' })).toHaveLength(0)
  expect(wrapper.find('.pacing-error').exists()).toBe(false)
})

it('客服风格通过自定义回复要求控制长度，不触发真实请求', async () => {
  const { wrapper, setup, runtime } = await fixture()
  const run = vi.spyOn(runtime, 'run')
  await wrapper.find('[data-start]').trigger('click')
  await wrapper.get('textarea[aria-label="客服回复要求"]').setValue('请简洁回答，先说明兼容型号')
  expect(setup.draft.customPrompt).toBe('请简洁回答，先说明兼容型号')
  expect(wrapper.find('[aria-label="回复字数上限"]').exists()).toBe(false)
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
  runtime.snapshot.receptionKeywordsByStore['shop-a'] = {
    handoffEnabled: true,
    manualEnabled: true,
    keywords: [],
    manualKeywords: [],
  }
  runtime.snapshot.products.byStore['shop-a'] = 3
  const setup = useShopSetupStore()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/knowledge', name: 'knowledge-manager', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  setup.open('shop-a')
  const wrapper = mount(ShopSetupGuide, {
    attachTo: document.body,
    global: { plugins: [ElementPlus, router] },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return { wrapper, runtime, setup, router }
}
it('从通用问答打开并关闭原店铺设置时留在知识库，传统入口仍可切换店铺', async () => {
  const { wrapper, runtime, setup, router } = await fixture()
  runtime.snapshot.stores.push({
    ...runtime.snapshot.stores[0]!,
    id: 'shop-b',
    storeName: '乙店',
  })
  setup.dismiss()
  await router.push('/knowledge')
  setup.open('shop-a', { keepKnowledgeOpen: true })
  await flushPromises()
  expect(wrapper.get('.shop-setup-page').text()).toContain('测试店')
  await wrapper.get('[data-dismiss]').trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.path).toBe('/knowledge')
  expect(wrapper.find('.shop-setup-page').exists()).toBe(false)
  setup.open('shop-a', { keepKnowledgeOpen: true })
  await flushPromises()
  setup.open('shop-b')
  await flushPromises()
  expect(router.currentRoute.value.path).toBe('/')
  expect(wrapper.get('.shop-setup-page').text()).toContain('乙店')
})
it('从知识库定位本店政策，逐条添加和移除相似问法', async () => {
  const { wrapper, setup, router } = await fixture()
  setup.dismiss()
  await router.push('/knowledge')
  setup.open('shop-a', { keepKnowledgeOpen: true, topic: 'exchange' })
  const fields = {
    question: '能换货吗？',
    keywords: '怎么换货\n不合适能换吗',
    category: '售后',
    matchEnabled: false,
    answerImageIds: ['existing-image'],
  }
  setup.faq.rows.exchange = { baseline: { ...fields }, draft: { ...fields } }
  setup.faq.loaded = true
  setup.loaded = true
  await flushPromises()
  const row = wrapper.get('[data-policy-topic="exchange"]')
  expect(row.classes()).toContain('targeted')
  expect(document.activeElement).toBe(row.element)
  expect(wrapper.findAll('.field-section.targeted')).toHaveLength(1)
  expect(row.text()).not.toContain('更多问答设置')
  const input = wrapper.get<HTMLInputElement>('input[aria-label="能换货吗？的相似问法"]')
  const add = wrapper.get('button[aria-label="添加相似问法"]')
  expect(add.attributes('disabled')).toBeDefined()

  await wrapper.get('button[aria-label="移除问法：怎么换货"]').trigger('click')
  expect(wrapper.find('button[aria-label="移除问法：怎么换货"]').exists()).toBe(false)
  expect(wrapper.find('button[aria-label="移除问法：不合适能换吗"]').exists()).toBe(true)

  await input.setValue('  不合适能换吗  ')
  expect(add.attributes('disabled')).toBeDefined()
  await input.trigger('keydown', { key: 'Enter' })
  expect(setup.faq.rows.exchange!.draft.keywords).toBe('不合适能换吗')

  await input.setValue('  能换个尺寸吗  ')
  await input.trigger('keydown', { key: 'Enter', isComposing: true })
  expect(setup.faq.rows.exchange!.draft.keywords).toBe('不合适能换吗')
  await input.trigger('keydown', { key: 'Enter' })
  expect(input.element.value).toBe('')
  expect(wrapper.find('button[aria-label="移除问法：能换个尺寸吗"]').exists()).toBe(true)

  await input.setValue('买错规格怎么办')
  await add.trigger('click')
  expect(setup.faq.rows.exchange!.draft).toEqual({
    ...fields,
    keywords: '不合适能换吗\n能换个尺寸吗\n买错规格怎么办',
  })
  expect(wrapper.get('[role=dialog]').text()).toContain('确认保存')
  expect(wrapper.find('[data-policy-topic=return]').exists()).toBe(false)
})
it('物流问法在引导内可折叠，在知识库政策弹窗只显示一个编辑入口', async () => {
  const { wrapper, setup, router } = await fixture()
  const fields = {
    question: '从哪里发货？',
    keywords: '哪里寄出',
    category: '物流',
    matchEnabled: true,
    answerImageIds: [],
  }
  const keywordInput = 'input[aria-label="从哪里发货？的相似问法"]'
  setup.step = 2
  setup.faq.rows.origin = { baseline: { ...fields }, draft: { ...fields } }
  await flushPromises()
  const row = wrapper.get('[data-policy-topic="origin"]')
  expect(row.find(keywordInput).exists()).toBe(false)
  await row.get('.faq-toggle').trigger('click')
  expect(row.find(keywordInput).exists()).toBe(true)

  setup.dismiss()
  await router.push('/knowledge')
  setup.open('shop-a', { keepKnowledgeOpen: true, topic: 'origin' })
  setup.faq.rows.origin = { baseline: { ...fields }, draft: { ...fields } }
  setup.faq.loaded = true
  setup.loaded = true
  await flushPromises()
  const dialog = wrapper.get('[role="dialog"]')
  expect(dialog.get('.faq-fields-label').text()).toBe('相似问法')
  expect(dialog.findAll(keywordInput)).toHaveLength(1)
  expect(dialog.find('[data-policy-topic="origin"] .faq-toggle').exists()).toBe(false)
})
it('按参考图展示整页六步引导和真实商品数量，不伪造学习进度', async () => {
  const { wrapper, runtime } = await fixture()
  const run = vi.spyOn(runtime, 'run')
  expect(wrapper.find('.shop-setup-page').exists()).toBe(true)
  expect(wrapper.findAll('.wizard-step')).toHaveLength(6)
  expect(wrapper.find('[data-product-count]').text()).toBe('3')
  expect(wrapper.text()).not.toContain('正在后台学习')
  await wrapper.find('[data-start]').trigger('click')
  expect(wrapper.find('[data-style="soft"]').attributes('aria-pressed')).toBe('true')
  await wrapper.find('[data-style="professional"]').trigger('click')
  expect(wrapper.findAll('[data-style]')).toHaveLength(4)
  expect(wrapper.find('.conversation-preview').text()).toContain('可选尺寸因款式而异')
  expect(run).not.toHaveBeenCalled()
})
it('切换风格替换内置提示词，保留商家补充且不会累加旧风格', async () => {
  const { wrapper, setup } = await fixture()
  await wrapper.get('[data-start]').trigger('click')
  const area = wrapper.get('textarea[aria-label="客服回复要求"]')
  await area.setValue('遇到安装咨询，先问门板厚度。')
  await wrapper.get('[data-style="professional"]').trigger('click')
  expect(setup.draft.customPrompt).toContain('先给结论')
  await wrapper.get('[data-style="warm"]').trigger('click')
  expect(setup.draft.customPrompt).toContain('催单、投诉或售后')
  expect(setup.draft.customPrompt).not.toContain('先给结论')
  expect(setup.draft.customPrompt?.match(/先问门板厚度/g)).toHaveLength(1)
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
  expect(setup.draft.dispatchTime).toBe('24小时内')
  setup.draft.dispatchTime = ''
  setup.draft.insuranceExcessPayer = ''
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
  expect(setup.draft.style).toBe('practical')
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
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    const value = { ...expected, mode: 'fixed-1' as const }
    runtime.snapshot.pacingByStore[command.storeId!] = value
    return { status: 'ok', message: '已保存', data: { pacing: value } }
  })
  select.vm.$emit('update:modelValue', 'fixed-1')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'REPLY_PACING',
    storeId: setup.storeId,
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
  expect(wrapper.find('[aria-label="截单时间"]').exists()).toBe(false)
  expect(wrapper.text()).toContain('14点前下单 当天发货')
  for (const label of [
    '发货地',
    '常用快递',
    '支持指定快递',
    '发货时效',
    '提供运费险',
    '其他发货说明',
  ])
    expect(wrapper.find(`[aria-label="${label}"]`).exists()).toBe(true)
  expect(wrapper.find('.wizard-header').exists()).toBe(false)
  expect(wrapper.get('.wizard-step[aria-current="step"]').text()).toContain('物流与发货政策')
  expect(wrapper.find('[aria-label="关闭引导"]').exists()).toBe(true)
  Object.assign(setup.draft, {
    origins: ['浙江'],
    carriers: ['圆通快递'],
    designatedCourier: false,
    dispatchTime: '24小时内',
    freightInsurance: false,
  })
  await wrapper.find('[data-next]').trigger('click')
  expect(wrapper.text()).toContain('接待设置')
  const advanced = wrapper.findAll('.reception-settings details')
  for (const label of ['欢迎图片与视频', '平台转接规则']) {
    const disclosure = advanced.find((node) => node.find('summary').text().includes(label))
    expect(disclosure?.exists()).toBe(true)
    expect(disclosure?.attributes('open')).toBeUndefined()
  }
  expect(wrapper.findAllComponents({ name: 'ShopOpsPanel' })).toHaveLength(2)
  expect(
    wrapper.findAllComponents({ name: 'ShopOpsPanel' }).map((p) => p.props('storeId')),
  ).toEqual(['shop-a', 'shop-a'])
  await wrapper.find('[data-next]').trigger('click')
  expect(wrapper.text()).toContain('售后政策设置')
  for (const row of wrapper.findAll('.after-sales-form .field-section')) {
    expect(row.find(':scope > .el-radio-group').exists()).toBe(true)
    if (row.find('textarea').exists())
      expect(row.find(':scope > .conditional-field textarea').exists()).toBe(true)
  }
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
  expect(wrapper.find('.runtime-store-select').exists()).toBe(false)
  await wrapper.get('.library-entry').trigger('click')
  const dialog = wrapper.getComponent({ name: 'HandoffKeywordDialog' })
  expect(dialog.props('modelValue')).toBe(true)
  dialog.vm.$emit(
    'apply',
    [{ name: '本店', enabled: true, words: ['本店转人工'], reply: '请稍等' }],
    [],
    true,
  )
  await wrapper.get('textarea[aria-label="文字欢迎语"]').setValue('欢迎光临')
  await wrapper.get('.welcome-text-form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'save-config',
      screenId: 'SHOP_RECEPTION_KEYWORDS',
      storeId: 'shop-a',
    }),
  )
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'save-welcome',
      storeId: 'shop-a',
      values: expect.objectContaining({ text: '欢迎光临' }),
    }),
  )
  const { navGroups } = await import('../src/app/navigation')
  const children = navGroups.flatMap((g) =>
    g.items.flatMap((item) => [item.key, ...(item.children ?? []).map((child) => child.key)]),
  )
  expect(children).not.toContain('transfer')
  expect(children).not.toContain('welcome')
}, 15_000)

it('接待草稿在前后步骤及关闭重开后保留，换工作区后清除', async () => {
  const { wrapper, setup, runtime } = await fixture()
  runtime.available = true
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  await wrapper.get('textarea[aria-label="文字欢迎语"]').setValue('未保存的欢迎语')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '添加媒体')!
    .trigger('click')
  await wrapper
    .get('.reception-rules input[type="url"]')
    .setValue('https://example.com/welcome.png')
  await wrapper.find('[data-next]').trigger('click')
  await wrapper.find('[data-back]').trigger('click')
  expect(
    (wrapper.get('textarea[aria-label="文字欢迎语"]').element as HTMLTextAreaElement).value,
  ).toBe('未保存的欢迎语')
  expect(
    (wrapper.get('.reception-rules input[type="url"]').element as HTMLInputElement).value,
  ).toBe('https://example.com/welcome.png')
  runtime.available = false // reopen this browser fixture without a desktop backend
  setup.dismiss()
  await flushPromises()
  setup.open('shop-a')
  await flushPromises()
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
  await wrapper.get('.welcome-text-form').trigger('submit')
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
it('未编辑的本店关键词从本店记录刷新', async () => {
  const { wrapper, runtime } = await fixture()
  await wrapper.findAll('.wizard-step')[3]!.trigger('click')
  await wrapper.get('[data-next]').trigger('click')
  runtime.snapshot.receptionKeywordsByStore['shop-a']!.manualKeywords = ['最新关键词']
  await wrapper.get('[data-back]').trigger('click')
  expect(wrapper.getComponent({ name: 'HandoffKeywordDialog' }).props('manualKeywords')).toEqual([
    '最新关键词',
  ])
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

it('基础设置仅编辑本店两类关键词；提交使用本店快照的基线', async () => {
  const { wrapper, setup, runtime } = await fixture()
  runtime.available = true
  setup.step = 3
  await flushPromises()
  expect(wrapper.find('.shop-keyword-fields textarea').exists()).toBe(false)
  expect(wrapper.get('.library-entry').text()).toContain('转人工关键词')
  expect(wrapper.find('.store-inherit-switch').exists()).toBe(false)
  expect(wrapper.get('.shop-keyword-fields').text()).not.toContain('全局')
  const expected = { ...runtime.snapshot.receptionKeywordsByStore['shop-a']! }
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    runtime.snapshot.receptionKeywordsByStore['shop-a'] = command.values!.next as typeof expected
    return { status: 'ok', message: '已保存', data: {} }
  })
  await wrapper.get('.library-entry').trigger('click')
  const dialog = wrapper.getComponent({ name: 'HandoffKeywordDialog' })
  expect(run).not.toHaveBeenCalled()
  dialog.vm.$emit('apply', dialog.props('groups'), ['接管'], false)
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'save-config',
    screenId: 'SHOP_RECEPTION_KEYWORDS',
    storeId: 'shop-a',
    values: {
      expected,
      next: expect.objectContaining({ manualEnabled: false, manualKeywords: ['接管'] }),
    },
  })
  expect(dialog.props('modelValue')).toBe(false)
  expect(run).toHaveBeenCalledTimes(1)
  expect(wrapper.find('.reception-rules').exists()).toBe(true)
})
it('弹窗编辑中出现外部修改，保存冲突后取消可重新读取', async () => {
  const { wrapper, setup, runtime } = await fixture()
  runtime.available = true
  setup.step = 3
  await flushPromises()
  await wrapper.get('.library-entry').trigger('click')
  const dialog = wrapper.getComponent({ name: 'HandoffKeywordDialog' })
  runtime.snapshot.receptionKeywordsByStore['shop-a'] = {
    handoffEnabled: true,
    manualEnabled: true,
    keywords: [],
    manualKeywords: ['外部更新'],
  }
  const run = vi.spyOn(runtime, 'run').mockRejectedValue(Error('本店关键词已更新'))
  dialog.vm.$emit('apply', dialog.props('groups'), ['旧草稿'], true)
  await flushPromises()
  expect(run.mock.calls[0]![0].values?.expected).toMatchObject({ manualKeywords: [] })
  expect(dialog.props('modelValue')).toBe(true)
  expect(dialog.props('error')).toContain('本店关键词已更新')
  dialog.vm.$emit('update:modelValue', false)
  await flushPromises()
  await wrapper.get('.library-entry').trigger('click')
  expect(dialog.props('manualKeywords')).toEqual(['外部更新'])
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
