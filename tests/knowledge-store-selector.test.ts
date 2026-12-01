import { afterEach, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import KnowledgeStoreSelector from '../src/modules/knowledge/components/KnowledgeStoreSelector.vue'
import type { LocalStore } from '../src/shared/contracts/backend'
const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  document.body.innerHTML = ''
})
const stores: LocalStore[] = [
  {
    id: 'a',
    storeName: '甲店',
    platform: 'xianyu',
    group: '',
    aiEnabled: true,
    sendMode: 'review',
    runtime: { open: true, online: true, authenticated: true },
  },
  {
    id: 'b',
    storeName: '乙店',
    platform: 'pdd-web',
    group: '',
    aiEnabled: false,
    sendMode: 'review',
    runtime: { open: true, online: true, authenticated: false },
  },
]
it('卡片和展开列表显示图标、店名与真实状态，切换沿用父级确认', async () => {
  const wrapper = mount(KnowledgeStoreSelector, {
    props: { storeId: 'a', stores },
    global: { plugins: [ElementPlus] },
    attachTo: document.body,
  })
  wrappers.push(wrapper)
  expect(wrapper.get('[data-testid="knowledge-store"]').text()).toContain('甲店')
  expect(wrapper.text()).toContain('AI 已开启')
  await wrapper.get('[data-testid="knowledge-store"]').trigger('click')
  await flushPromises()
  const first = document.querySelector('[data-store-option="a"]')!
  const second = document.querySelector('[data-store-option="b"]')!
  expect(first.classList.contains('selected')).toBe(true)
  expect(first.querySelector('img')?.getAttribute('alt')).toBe('闲鱼')
  expect(second.textContent).toContain('拼多多')
  expect(second.textContent).toContain('未登录')
  second.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
  expect(wrapper.emitted('change')).toEqual([['b']])
  expect(wrapper.get('[data-testid="knowledge-store"]').attributes('data-store-id')).toBe('a')
  await wrapper.setProps({ storeId: 'b' })
  expect(wrapper.get('[data-testid="knowledge-store"]').text()).toContain('乙店')
})
it('无店铺时禁用入口，不伪造在线状态', () => {
  const wrapper = mount(KnowledgeStoreSelector, {
    props: { storeId: '', stores: [] },
    global: { plugins: [ElementPlus] },
  })
  wrappers.push(wrapper)
  expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('未选择店铺')
})
