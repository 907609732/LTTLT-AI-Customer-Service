import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import KnowledgeImageEditorDialog from '../src/modules/knowledge/components/KnowledgeImageEditorDialog.vue'

const images = [
  {
    sourceId: 's1',
    assetId: null,
    imagePath: 'images/carousel_01.jpg',
    status: '暂未进行AI训练',
    description: '暂未进行AI训练',
    group: 'carousel',
    position: 1,
  },
  {
    sourceId: 's2',
    assetId: null,
    imagePath: 'images/carousel_02.jpg',
    status: '已审核',
    description: '门锁正面',
    group: 'carousel',
    position: 2,
  },
]
function mountDialog(
  overrides: Partial<{
    saveDescriptions: (
      items: { sourceId: string; description: string }[],
    ) => Promise<{ saved: number }>
    trainImage: (sourceId: string) => Promise<{ description: string }>
  }> = {},
) {
  return mount(KnowledgeImageEditorDialog, {
    props: {
      title: '小米米家智能门锁',
      images,
      loadAsset: async () => '',
      saveDescriptions: overrides.saveDescriptions ?? (async () => ({ saved: 1 })),
      trainImage: overrides.trainImage ?? (async () => ({ description: '模型描述' })),
    },
  })
}
function button(wrapper: ReturnType<typeof mountDialog>, text: string) {
  return wrapper.findAll('button').find((candidate) => candidate.text() === text)!
}
it('opens product training only as navigation and keeps unsaved descriptions in the editor', async () => {
  const saveDescriptions = vi.fn(async () => ({ saved: 1 }))
  const trainImage = vi.fn(async () => ({ description: '模型描述' }))
  const wrapper = mountDialog({ saveDescriptions, trainImage })
  const training = () => wrapper.get('[data-testid="image-editor-product-training"]')
  await training().trigger('click')
  expect(wrapper.emitted('training')).toHaveLength(1)
  expect(saveDescriptions).not.toHaveBeenCalled()
  expect(trainImage).not.toHaveBeenCalled()
  await wrapper.findAll('.kie-card')[1]!.get('textarea').trigger('click')
  await wrapper.get('.kie-expand-text').setValue('尚未保存的说明')
  await wrapper
    .get('.kie-expand-actions')
    .findAll('button')
    .find((candidate) => candidate.text() === '保存')!
    .trigger('click')
  expect(training().attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('有未保存的图片说明，请先保存修改')
  await training().trigger('click')
  expect(wrapper.emitted('training')).toHaveLength(1)
  await button(wrapper, '保存修改').trigger('click')
  await flushPromises()
  expect(training().attributes('disabled')).toBeUndefined()
  expect(trainImage).not.toHaveBeenCalled()
  wrapper.unmount()
})
it('renders each image training row and writes entered descriptions to the knowledge base', async () => {
  const saveDescriptions = vi.fn(async () => ({ saved: 1 }))
  const wrapper = mountDialog({ saveDescriptions })
  expect(wrapper.text()).toContain('小米米家智能门锁 · 共 2 张图片')
  expect(wrapper.findAll('.kie-card')).toHaveLength(2)
  expect((wrapper.get('input.kie-name').element as HTMLInputElement).value).toBe(
    'images/carousel_01.jpg',
  )
  expect(wrapper.text()).toContain('已编辑 1 / 2 张')
  await button(wrapper, '保存修改').trigger('click')
  await flushPromises()
  expect(saveDescriptions).toHaveBeenCalledWith([{ sourceId: 's2', description: '门锁正面' }])
  expect(wrapper.text()).toContain('已写入知识库 1 张图片训练说明')
  await button(wrapper, '取消').trigger('click')
  expect(wrapper.emitted('close')).toHaveLength(1)
  wrapper.unmount()
})
it('keeps batch text, quick status and ordering in the local draft only', async () => {
  const wrapper = mountDialog()
  await wrapper.get('input.kie-batch').setValue('统一说明')
  await button(wrapper, '批量应用').trigger('click')
  expect(wrapper.text()).toContain('已编辑 2 / 2 张')
  await wrapper
    .findAll('.kie-card')[0]!
    .findAll('button')
    .find((candidate) => candidate.text() === '已人工标注')!
    .trigger('click')
  expect(wrapper.findAll('.kie-card')[0]!.get('.kie-tag.active').text()).toBe('已人工标注')
  await wrapper
    .findAll('.kie-card')[1]!
    .findAll('button')
    .find((candidate) => candidate.text() === '↑ 上移')!
    .trigger('click')
  expect((wrapper.get('input.kie-name').element as HTMLInputElement).value).toBe(
    'images/carousel_02.jpg',
  )
  await wrapper
    .findAll('.kie-card')[0]!
    .findAll('button')
    .find((candidate) => candidate.text() === '↓ 下移')!
    .trigger('click')
  expect((wrapper.get('input.kie-name').element as HTMLInputElement).value).toBe(
    'images/carousel_01.jpg',
  )
  await button(wrapper, '全部恢复暂未进行AI训练').trigger('click')
  expect(wrapper.text()).toContain('已编辑 0 / 2 张')
  wrapper.unmount()
})
it('trains one image only after explicit confirmation and shows the model description', async () => {
  const trainImage = vi.fn(async () => ({ description: '功能卖点图，强调安全芯片。' }))
  const wrapper = mountDialog({ trainImage })
  await wrapper
    .findAll('.kie-card')[0]!
    .findAll('button')
    .find((candidate) => candidate.text() === '开始训练')!
    .trigger('click')
  expect(trainImage).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('将调用模型 1 次')
  await button(wrapper, '确认开始训练').trigger('click')
  await flushPromises()
  expect(trainImage).toHaveBeenCalledWith('s1')
  expect(
    (wrapper.findAll('.kie-card')[0]!.get('textarea').element as HTMLTextAreaElement).value,
  ).toBe('功能卖点图，强调安全芯片。')
  expect(wrapper.text()).toContain('图片理解已保存，尚未发布')
  wrapper.unmount()
})
it('reports a failed training without pretending the description was written', async () => {
  const wrapper = mountDialog({
    trainImage: async () => {
      throw Error(
        "Error invoking remote method 'knowledge:request': Error: 模型没有返回合法JSON，未写入知识库",
      )
    },
  })
  await wrapper
    .findAll('.kie-card')[0]!
    .findAll('button')
    .find((candidate) => candidate.text() === '开始训练')!
    .trigger('click')
  await button(wrapper, '确认开始训练').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('模型没有返回合法JSON，未写入知识库')
  expect(wrapper.text()).not.toContain('invoking remote method')
  expect(
    (wrapper.findAll('.kie-card')[0]!.get('textarea').element as HTMLTextAreaElement).value,
  ).toBe('')
  wrapper.unmount()
})
it('expands the description into a full-card editor and saves it back to the row', async () => {
  const wrapper = mountDialog()
  const rowTextarea = () =>
    wrapper.findAll('.kie-card')[1]!.get('textarea').element as HTMLTextAreaElement
  await wrapper.findAll('.kie-card')[1]!.get('textarea').trigger('click')
  expect(wrapper.find('.kie-expand').exists()).toBe(true)
  expect(wrapper.get('.kie-expand-title').text()).toContain('images/carousel_02.jpg')
  await wrapper.get('.kie-expand-text').setValue('改写后的训练说明')
  await wrapper
    .get('.kie-expand-actions')
    .findAll('button')
    .find((candidate) => candidate.text() === '取消')!
    .trigger('click')
  expect(wrapper.find('.kie-expand').exists()).toBe(false)
  expect(rowTextarea().value).toBe('门锁正面')
  await wrapper.findAll('.kie-card')[1]!.get('textarea').trigger('click')
  await wrapper.get('.kie-expand-text').setValue('改写后的训练说明')
  await wrapper
    .get('.kie-expand-actions')
    .findAll('button')
    .find((candidate) => candidate.text() === '保存')!
    .trigger('click')
  expect(wrapper.find('.kie-expand').exists()).toBe(false)
  expect(rowTextarea().value).toBe('改写后的训练说明')
  wrapper.unmount()
})
