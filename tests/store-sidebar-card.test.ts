import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import StoreSidebarCard from '../src/modules/shops/components/StoreSidebarCard.vue'
import type { LocalStore } from '../src/shared/contracts/backend'

const shop: LocalStore = {
  id: 'sidebar-shop',
  storeName: '测试店铺',
  platform: 'pdd-web',
  group: '',
  aiEnabled: false,
  runtime: { open: true, online: true, authenticated: true },
}
const wrappers: ReturnType<typeof mount>[] = []
function fixture() {
  const wrapper = mount(StoreSidebarCard, {
    props: { shop },
    attachTo: document.body,
    global: { stubs: { transition: false } },
  })
  wrappers.push(wrapper)
  return wrapper
}
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  document.body.innerHTML = ''
})
function menuItem(label: string) {
  return Array.from(document.querySelectorAll<HTMLElement>('.el-dropdown-menu__item')).find(
    (item) => item.textContent?.trim().replace(/^✓\s*/u, '') === label,
  )
}

async function showMenu(wrapper: ReturnType<typeof fixture>) {
  await wrapper.get('.store-sidebar-card').trigger('contextmenu')
  await flushPromises()
  await vi.waitFor(() =>
    expect(document.querySelector('.el-dropdown__popper')?.getAttribute('aria-hidden')).toBe(
      'false',
    ),
  )
}

it('紧凑卡片展示真实平台和在线状态，点击行与 AI 开关相互独立', async () => {
  const wrapper = fixture()
  expect(wrapper.text()).toContain('测试店铺')
  expect(wrapper.text()).toContain('拼多多')
  expect(wrapper.text()).toContain('在线')
  await wrapper.get('[role="switch"]').trigger('click')
  expect(wrapper.emitted('toggleAi')).toHaveLength(1)
  expect(wrapper.emitted('open')).toBeUndefined()
  await wrapper.get('.store-sidebar-card').trigger('click')
  expect(wrapper.emitted('open')).toHaveLength(1)
  await wrapper.setProps({ shop: { ...shop, runtime: { open: false, online: false } } })
  expect(wrapper.text()).toContain('未打开')
  expect(wrapper.text()).not.toContain('在线')
})

it('店铺菜单显示四个操作入口及发送模式，点击操作发出对应事件', async () => {
  const wrapper = fixture()
  const events = ['setup', 'importKnowledge', 'backend', 'close'] as const
  for (let index = 0; index < events.length; index++) {
    await showMenu(wrapper)
    const items = document.querySelectorAll<HTMLElement>('.el-dropdown-menu__item')
    expect(Array.from(items, (item) => item.textContent?.trim().replace(/^✓\s*/u, ''))).toEqual([
      '基础设置',
      '知识库',
      '店铺后台',
      '关闭',
      '审核发送',
      '自动发送',
    ])
    expect(items[index]?.querySelector('.menu-icon svg[aria-hidden="true"]')).not.toBeNull()
    items[index]?.click()
    await flushPromises()
    expect(wrapper.emitted(events[index]!)).toHaveLength(1)
  }
  expect(wrapper.emitted('open')).toBeUndefined()
  expect(wrapper.emitted('toggleAi')).toBeUndefined()
})

it('菜单外点击与卸载清理浮层，错误仅显示短行和完整悬停提示', async () => {
  const wrapper = fixture()
  await wrapper.setProps({
    shop: { ...shop, runtime: { open: true, online: false, lastError: '连接失败，请重试登录' } },
  })
  expect(wrapper.text()).toContain('等待登录')
  expect(wrapper.get('.store-error').attributes('title')).toBe('连接失败，请重试登录')
  await showMenu(wrapper)
  await new Promise((resolve) => setTimeout(resolve, 60))
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await vi.waitFor(() =>
    expect(document.querySelector('.el-dropdown__popper')?.getAttribute('aria-hidden')).toBe(
      'true',
    ),
  )
  await showMenu(wrapper)
  wrapper.unmount()
  await flushPromises()
  expect(document.querySelector('.el-dropdown__popper')).toBeNull()
})

it('菜单项获得焦点后按 Enter 只执行基础设置，不同时打开店铺或切换 AI', async () => {
  const wrapper = fixture()
  await showMenu(wrapper)
  const setup = menuItem('基础设置')
  expect(setup).toBeDefined()
  setup?.focus()
  setup?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
  await flushPromises()
  expect(wrapper.emitted('setup')).toHaveLength(1)
  expect(wrapper.emitted('open')).toBeUndefined()
  expect(wrapper.emitted('toggleAi')).toBeUndefined()
})

it('支持键盘打开与 Escape 关闭，切换店铺关闭旧菜单，忙时禁用动作', async () => {
  const wrapper = fixture()
  const card = wrapper.get('.store-sidebar-card')
  await card.trigger('keydown', { key: 'F10', shiftKey: true })
  await flushPromises()
  await vi.waitFor(() =>
    expect(document.querySelector('.el-dropdown__popper')?.getAttribute('aria-hidden')).toBe(
      'false',
    ),
  )
  await card.trigger('keydown', { key: 'Escape' })
  await flushPromises()
  await vi.waitFor(() =>
    expect(document.querySelector('.el-dropdown__popper')?.getAttribute('aria-hidden')).toBe(
      'true',
    ),
  )
  await showMenu(wrapper)
  await wrapper.setProps({ shop: { ...shop, id: 'other' } })
  await flushPromises()
  await vi.waitFor(() =>
    expect(document.querySelector('.el-dropdown__popper')?.getAttribute('aria-hidden')).toBe(
      'true',
    ),
  )
  await wrapper.setProps({ busy: true })
  await card.trigger('click')
  await wrapper.get('[role="switch"]').trigger('click')
  await card.trigger('keydown', { key: 'ContextMenu' })
  expect(wrapper.emitted('open')).toBeUndefined()
  expect(wrapper.emitted('toggleAi')).toBeUndefined()
})

it('发送模式仅由明确菜单点击发出，当前模式由真实快照展示', async () => {
  const wrapper = fixture()
  expect(wrapper.text()).toContain('审核发送')
  expect(wrapper.emitted('sendMode')).toBeUndefined()
  await showMenu(wrapper)
  menuItem('自动发送')?.click()
  await flushPromises()
  expect(wrapper.emitted('sendMode')).toEqual([['auto']])
  expect(wrapper.emitted('toggleAi')).toBeUndefined()
  expect(wrapper.text()).toContain('审核发送')
  await wrapper.setProps({ shop: { ...shop, sendMode: 'auto' } })
  expect(wrapper.text()).toContain('自动发送')
  await showMenu(wrapper)
  menuItem('审核发送')?.click()
  await flushPromises()
  expect(wrapper.emitted('sendMode')).toEqual([['auto'], ['review']])
})

it('等待恢复仅显示状态与悬停说明，开关仍为实际关闭且可取消', async () => {
  const wrapper = fixture()
  await wrapper.setProps({
    shop: {
      ...shop,
      aiRestore: { desiredEnabled: true, status: 'waiting', message: '等待登录后恢复 AI' },
    },
  })
  expect(wrapper.text()).toContain('等待恢复 AI')
  expect(wrapper.find('.store-error').exists()).toBe(false)
  expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('false')
  expect(wrapper.get('[role="switch"]').attributes('aria-label')).toContain('取消恢复')
  await wrapper.get('[role="switch"]').trigger('click')
  expect(wrapper.emitted('toggleAi')).toHaveLength(1)
  await wrapper.setProps({
    shop: {
      ...shop,
      aiRestore: { desiredEnabled: true, status: 'failed', message: '身份无法核实' },
    },
  })
  expect(wrapper.get('.store-error').text()).toBe('身份无法核实')
})

it('京麦旧标识和当前标识复用同一平台图标与名称', async () => {
  const wrapper = fixture()
  await wrapper.setProps({ shop: { ...shop, platform: 'jd' } })
  const icon = wrapper.get('img').attributes('src')
  await wrapper.setProps({ shop: { ...shop, platform: 'jingmai' } })
  expect(wrapper.text()).toContain('京麦')
  expect(wrapper.get('img').attributes('src')).toBe(icon)
})

it('点击更多操作打开同一个店铺菜单', async () => {
  const wrapper = fixture()
  const more = wrapper.get('.store-more')
  await more.trigger('click')
  await vi.waitFor(() => expect(more.attributes('aria-expanded')).toBe('true'))
  const item = menuItem('基础设置')
  expect(item?.textContent).toContain('基础设置')
  item?.click()
  await flushPromises()
  expect(wrapper.emitted('setup')).toHaveLength(1)
  expect(wrapper.emitted('open')).toBeUndefined()
  expect(wrapper.emitted('toggleAi')).toBeUndefined()
})

it('未完成提示可继续本店引导，完成后消失', async () => {
  const wrapper = fixture()
  await wrapper.setProps({ onboardingPending: true })
  const button = wrapper.get('button.store-onboarding')
  expect(button.text()).toContain('新手引导未完成')
  await button.trigger('click')
  expect(wrapper.emitted('onboarding')).toHaveLength(1)
  expect(wrapper.emitted('open')).toBeUndefined()
  await wrapper.setProps({ onboardingPending: false })
  expect(wrapper.find('button.store-onboarding').exists()).toBe(false)
})
