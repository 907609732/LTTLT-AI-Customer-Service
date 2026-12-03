import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { defaultVisionModelSnapshot } from '../src/shared/contracts/vision'
import ElementPlus from 'element-plus'
import ShopOpsPanel from '../src/modules/reception/components/ShopOpsPanel.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { emptySnapshot } from '../src/shared/contracts/backend'

const knowledge = vi.hoisted(() => ({ open: vi.fn(async () => {}) }))
vi.mock('../src/modules/knowledge/manager-service', () => ({
  openKnowledgeManager: knowledge.open,
  createKnowledgeClient: vi.fn(),
}))
vi.mock('../src/shared/platform/desktop', () => ({ getDesktop: () => ({ isElectron: false }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

describe('ShopOpsPanel', () => {
  it('shows disabled automation defaults and separates global and store settings', () => {
    setActivePinia(createPinia())
    const runtime = useRuntimeStore()
    runtime.snapshot = emptySnapshot()
    const wrapper = mount(ShopOpsPanel, {
      props: { viewKey: 'auto' },
      global: { plugins: [ElementPlus] },
    })
    const cards = wrapper.findAll('.automation-card')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.text()).toContain('已关闭')
    expect(cards[0]!.text()).not.toContain('等待时间')
    expect(cards[1]!.text()).toContain('店铺催付')
    wrapper.unmount()
  })

  it('preserves the draft and requires explicit reload after an external settings update', async () => {
    setActivePinia(createPinia())
    const runtime = useRuntimeStore()
    runtime.snapshot = {
      ...emptySnapshot(),
      workspaceId: 'workspace-a',
      stores: [
        {
          id: 'store-a',
          platform: 'sim-local',
          storeName: '测试店铺',
          group: '',
          aiEnabled: false,
          runtime: { open: false, online: false },
        },
      ],
      selection: { storeId: 'store-a', conversationId: '' },
      capabilities: {
        ...emptySnapshot().capabilities,
        vision: {
          supported: true,
          model: 'fixture-custom-multimodal',
          maxImages: 4,
          reason: '图片识别使用模型设置中当前配置的模型，不限制模型名称。',
        },
      },
      visionByStore: { 'store-a': { enabled: false, version: 0 } },
    }
    const wrapper = mount(ShopOpsPanel, {
      props: { viewKey: 'image' },
      global: { plugins: [ElementPlus] },
    })
    expect(wrapper.find('.el-switch').classes()).not.toContain('is-checked')

    runtime.snapshot = {
      ...runtime.snapshot,
      revision: runtime.snapshot.revision + 1,
      visionByStore: { 'store-a': { enabled: true, version: 1 } },
    }
    await nextTick()

    expect(wrapper.text()).toContain('识图配置已更新')
    expect(wrapper.find('.el-switch').classes()).not.toContain('is-checked')
    const reload = wrapper.findAll('button').find((button) => button.text() === '载入最新配置')!
    await reload.trigger('click')
    expect(wrapper.text()).not.toContain('识图配置已更新')
    expect(wrapper.find('.el-switch').classes()).toContain('is-checked')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '到知识库训练场测试识图')!
      .trigger('click')
    await flushPromises()
    expect(knowledge.open).toHaveBeenCalledWith('store-a', { tab: 'training' })
    wrapper.unmount()
  })

  it('本地模式在图片识别页载入共用模型设置，切换到托管后移除', async () => {
    setActivePinia(createPinia())
    const runtime = useRuntimeStore()
    runtime.available = true
    runtime.snapshot.managed.active.mode = 'local'
    const run = vi.spyOn(runtime, 'run').mockResolvedValue({
      status: 'ok',
      message: '',
      data: { snapshot: defaultVisionModelSnapshot(), revision: 0 },
    })
    const wrapper = mount(ShopOpsPanel, {
      props: { viewKey: 'image' },
      global: { plugins: [ElementPlus] },
    })
    await flushPromises()
    expect(run).toHaveBeenCalledWith({ action: 'get-vision-model-settings', values: {} })
    expect(wrapper.text()).toContain('知识库图片学习模型')
    expect(wrapper.find('[aria-label="买家发图"]').exists()).toBe(false)
    runtime.snapshot.managed.active.mode = 'managed'
    await nextTick()
    expect(wrapper.find('[aria-label="图片识别模型"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('统一保存模式隐藏接待独立写入按钮，编辑内容向上传递且不落盘', async () => {
    setActivePinia(createPinia())
    const runtime = useRuntimeStore()
    runtime.snapshot = {
      ...emptySnapshot(),
      workspaceId: 'workspace-a',
      stores: [
        {
          id: 'store-a',
          platform: 'sim-local',
          storeName: '测试店铺',
          group: '',
          aiEnabled: false,
          runtime: { open: false, online: false },
        },
      ],
      selection: { storeId: 'store-a', conversationId: '' },
      welcomeByStore: { 'store-a': { text: '本店欢迎', enabled: false, version: 1 } },
      handoffByStore: { 'store-a': { keywords: ['本店人工'] } },
    }
    runtime.available = true
    const run = vi.spyOn(runtime, 'run')
    const wrapper = mount(ShopOpsPanel, {
      props: {
        storeId: 'store-a',
        viewKey: 'welcome',
        embedded: true,
        deferredSave: true,
        setupDraft: {
          welcome: { text: '导入欢迎', enabled: true },
          handoff: { inherited: true, keywords: [] },
        },
      },
      global: { plugins: [ElementPlus] },
    })
    expect(
      (wrapper.get('textarea[aria-label="文字欢迎语"]').element as HTMLTextAreaElement).value,
    ).toBe('导入欢迎')
    expect(wrapper.findAll('button').filter((button) => button.text() === '保存配置')).toHaveLength(
      0,
    )
    expect(wrapper.text()).toContain('最后统一保存')
    await wrapper.get('textarea[aria-label="文字欢迎语"]').setValue('导入后修改')
    expect(wrapper.emitted('update:welcome')?.at(-1)?.[0]).toMatchObject({
      text: '导入后修改',
      enabled: true,
    })
    expect(wrapper.find('input[aria-label^="欢迎延迟"]').exists()).toBe(false)
    await wrapper.get('form').trigger('submit')
    expect(run).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
