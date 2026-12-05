import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import { expect, it, vi } from 'vitest'
import QcTurns from '../src/modules/quality/components/QcTurns.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { turnChangeSchema, turnKey } from '../src/shared/contracts/qc-turns'

it('在气泡位置改写，独立弹窗只把编辑后的知识内容保存为草稿', async () => {
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  const reply = { from: 'seller', ts: 2, content: '从浙江发货。' }
  const key = turnKey(reply)
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValueOnce({
      status: 'ok',
      message: '',
      data: { turns: {}, products: [] },
    })
    .mockResolvedValue({
      status: 'ok',
      message: '',
      data: { turns: { [key]: { edit: '从绍兴发货。', revision: 1, saves: [] } }, products: [] },
    })
  const wrapper = mount(QcTurns, {
    attachTo: document.body,
    global: { plugins: [ElementPlus] },
    props: {
      record: {
        id: 'qc-1',
        storeId: 'shop',
        uid: 'buyer',
        name: '测试买家',
        storeName: '测试店铺',
        platform: 'pdd-web',
        status: 'passed',
        note: '',
        version: 1,
        updatedAt: 2,
        reviewedAt: 2,
        events: [],
      },
      messages: [{ from: 'buyer', ts: 1, content: '从哪儿发货？' }, reply],
    },
  })
  await flushPromises()
  const button = (text: string) => wrapper.findAll('button').find((item) => item.text() === text)!
  await button('改写').trigger('click')
  expect(wrapper.find('.turn-seller .turn-bubble').exists()).toBe(false)
  expect(button('保存改写').attributes('disabled')).toBeDefined()
  expect(wrapper.emitted('editing')?.at(-1)).toEqual([true])
  await wrapper.get('textarea[aria-label="改写回复"]').setValue('从绍兴发货。')
  await wrapper.get('.turn-rewrite').trigger('submit')
  await flushPromises()
  expect(wrapper.get('.turn-seller .turn-bubble').text()).toBe('从绍兴发货。')
  expect(wrapper.emitted('editing')?.at(-1)).toEqual([false])

  await button('存进知识库').trigger('click')
  await flushPromises()
  const dialog = new DOMWrapper(document.body).get('.qc-save-answer-dialog')
  expect(dialog.get<HTMLInputElement>('.qc-answer-fields input').element.value).toBe('从哪儿发货？')
  await dialog.get('input[placeholder="例如发货与运费"]').setValue('物流')
  await dialog.get('input[placeholder="输入另一种问法"]').setValue('你们从哪里发货？')
  await dialog.get('input[placeholder="输入另一种问法"]').trigger('keydown', { key: 'Enter' })
  expect(dialog.get('.qc-answer-chips li').text()).toContain('你们从哪里发货？')
  await dialog.get('textarea').setValue('订单从浙江绍兴发货。')
  await dialog.get('input[type=checkbox]').setValue(false)
  await dialog
    .findAll('button')
    .find((item) => item.text() === '保存草稿')!
    .trigger('click')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: 'qc-change-turn',
      values: expect.objectContaining({
        change: {
          key,
          original: reply.content,
          revision: 1,
          operation: {
            kind: 'save',
            question: '从哪儿发货？',
            answer: '订单从浙江绍兴发货。',
            category: '物流',
            keywords: ['你们从哪里发货？'],
            matchEnabled: false,
            scope: 'store',
            bindings: [],
            catalogProductIds: [],
          },
        },
      }),
    }),
  )
  expect(wrapper.get('.turn-seller .turn-bubble').text()).toBe('从绍兴发货。')
  expect(wrapper.emitted('editing')?.at(-1)).toEqual([false])
  await button('存进知识库').trigger('click')
  await flushPromises()
  await new DOMWrapper(document.body)
    .get('.qc-save-answer-dialog')
    .findAll('button')
    .find((item) => item.text() === '保存草稿')!
    .trigger('click')
  await flushPromises()
  const { operation } = turnChangeSchema.parse(run.mock.lastCall?.[0]?.values?.change)
  expect(operation).not.toHaveProperty('matchEnabled')
  wrapper.unmount()
})
