import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus, { ElInputNumber } from 'element-plus'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import ShopOpsPanel from '../src/modules/reception/components/ShopOpsPanel.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { emptySnapshot, type BackendSnapshot } from '../src/shared/contracts/backend'

const bridge = vi.hoisted(() => ({ snapshot: vi.fn(), execute: vi.fn(), subscribe: vi.fn() }))
vi.mock('../src/shared/platform/backend', () => ({ getBackendBridge: () => bridge }))
vi.mock('../src/shared/platform/desktop', () => ({ getDesktop: () => ({ isElectron: false }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

let snapshot: BackendSnapshot
function baseSnapshot() {
  const value = emptySnapshot()
  value.workspaceId = 'workspace-welcome'
  value.stores = [
    {
      id: 'store-a',
      platform: 'sim-local',
      storeName: '欢迎测试店',
      group: '',
      aiEnabled: false,
      runtime: { open: true, online: true },
    },
  ]
  value.selection = { storeId: 'store-a', conversationId: '' }
  value.welcomeByStore = {
    'store-a': {
      text: '欢迎光临',
      enabled: true,
      version: 2,
      delayMinSeconds: 1,
      delayMaxSeconds: 3,
    },
  }
  return value
}
beforeEach(async () => {
  setActivePinia(createPinia())
  snapshot = baseSnapshot()
  bridge.snapshot.mockReset()
  bridge.execute.mockReset()
  bridge.snapshot.mockImplementation(async () => structuredClone(snapshot))
  bridge.execute.mockReset()
  bridge.execute.mockImplementation(
    async (command: { action: string; values: Record<string, unknown> }) => {
      if (command.action === 'save-welcome') {
        const old = snapshot.welcomeByStore['store-a']
        snapshot.welcomeByStore['store-a'] = {
          text: String(command.values.text),
          enabled: Boolean(command.values.enabled),
          version: (old?.version ?? 0) + 1,
          delayMinSeconds: old?.delayMinSeconds ?? 1,
          delayMaxSeconds: old?.delayMaxSeconds ?? 3,
        }
      }
      return {
        status: 'ok',
        message: '已保存',
        data: structuredClone(snapshot.welcomeByStore['store-a']),
      }
    },
  )
  await useRuntimeStore().refresh()
})
const options = { global: { plugins: [ElementPlus] }, props: { viewKey: 'welcome' } }
const flush = async () => {
  await flushPromises()
  await nextTick()
}

describe('进店欢迎设置界面', () => {
  it('欢迎语提供启用、文字及媒体设置，页面不再提供独立延迟', async () => {
    const wrapper = mount(ShopOpsPanel, options)
    await flush()
    expect(wrapper.get('h1').text()).toBe('进店欢迎')
    const toggle = wrapper.get('.welcome-toggle')
    expect(toggle.attributes('data-no-drag')).toBeDefined()
    expect(toggle.get('.el-switch').classes()).toContain('is-checked')
    expect(toggle.text()).toContain('启用')
    expect(toggle.find('input[aria-label="启用本店新会话欢迎"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('此配置在新会话首次 AI')
    expect(wrapper.text()).not.toContain('配置独立保存')
    const layout = wrapper.get('.welcome-layout')
    expect(layout.get('.welcome-text-form textarea').attributes('rows')).toBe('2')
    expect(layout.text()).not.toContain('欢迎延迟')
    expect(layout.get('.welcome-media .reception-rules').classes()).toContain('media-only')
    expect(wrapper.findAll('button').some((button) => button.text() === '保存配置')).toBe(false)
    expect(wrapper.findAll('button').some((button) => button.text() === '保存接待规则')).toBe(false)
    expect(wrapper.text()).not.toContain('暂无平台操作事项')
    expect(wrapper.findAllComponents(ElInputNumber)).toHaveLength(0)
    wrapper.unmount()
  })

  it('缺失旧延迟字段的记录仍可编辑，文字失焦后自动保存', async () => {
    snapshot.welcomeByStore = {
      'store-a': { text: '旧欢迎', enabled: true, version: 2 },
    }
    await useRuntimeStore().refresh()
    const wrapper = mount(ShopOpsPanel, options)
    await flush()
    await wrapper.get('textarea').setValue('新的欢迎语')
    await wrapper.get('textarea').trigger('blur')
    await flush()
    expect(bridge.execute).toHaveBeenCalledTimes(1)
    expect(bridge.execute.mock.calls[0]?.[0]).toMatchObject({
      action: 'save-welcome',
      storeId: 'store-a',
      values: {
        text: '新的欢迎语',
        enabled: true,
        version: 2,
      },
    })
    expect(Object.keys(bridge.execute.mock.calls[0]![0].values).sort()).toEqual([
      'enabled',
      'text',
      'version',
    ])
    wrapper.unmount()
  })

  it('外部更新时保留草稿并只显示重新载入，点击后才覆盖草稿', async () => {
    const wrapper = mount(ShopOpsPanel, options)
    await flush()
    await wrapper.get('textarea').setValue('尚未保存的草稿')
    snapshot.welcomeByStore['store-a'] = {
      text: '外部修改后的欢迎',
      enabled: false,
      version: 3,
      delayMinSeconds: 4,
      delayMaxSeconds: 8,
    }
    await useRuntimeStore().refresh()
    await nextTick()
    expect(wrapper.text()).toContain('配置已更新')
    expect(wrapper.get('textarea').element.value).toBe('尚未保存的草稿')
    expect(wrapper.findAll('button').some((button) => button.text() === '保存配置')).toBe(false)
    const reload = wrapper.findAll('button').find((button) => button.text() === '重新载入')!
    expect(reload).toBeTruthy()
    await reload.trigger('click')
    await nextTick()
    expect(wrapper.get('textarea').element.value).toBe('外部修改后的欢迎')
    expect(wrapper.text()).not.toContain('配置已更新')
    wrapper.unmount()
  })
})
