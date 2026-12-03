import { mount, flushPromises } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import SetupAnswerImages from '../src/modules/knowledge/components/SetupAnswerImages.vue'

vi.mock('../src/modules/knowledge/manager-service', () => ({
  createKnowledgeClient: () => ({
    library: async () => ['a', 'b'].map((id) => ({ id, name: '同名商品', mimeType: 'image/png' })),
    asset: async (id: string) => '/preview/' + id,
  }),
}))
it('同名素材显示各自缩略图，按编号选择、回显和移除', async () => {
  const wrapper = mount(SetupAnswerImages, {
    props: { workspaceId: 'test', modelValue: ['a'] },
    global: { stubs: { ElButton: { template: '<button><slot/></button>' }, ElInput: true } },
  })
  await flushPromises()
  expect(wrapper.get('img').attributes('src')).toBe('/preview/a')
  await wrapper.get('header button').trigger('click')
  await flushPromises()
  const tiles = wrapper.findAll('button[aria-pressed]')
  expect(tiles.map((tile) => tile.get('img').attributes('src'))).toEqual([
    '/preview/a',
    '/preview/b',
  ])
  await tiles[1]!.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([['a', 'b']])
  await wrapper.setProps({ modelValue: ['a', 'b'] })
  await wrapper.get('[aria-label="移除第1张回答图片"]').trigger('click')
  expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([['b']])
  wrapper.unmount()
})
