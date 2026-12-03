import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import KnowledgeToolbar from '../src/modules/knowledge/components/KnowledgeToolbar.vue'
const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})
function fixture() {
  const wrapper = mount(KnowledgeToolbar, {
    attachTo: document.body,
    props: {
      busy: false,
      storeId: 'a',
      storeName: '店铺甲',
      tab: 'products',
      contextKey: 'w:a:products:library',
      readOnly: false,
      capabilities: { catalog: true, import: true, learn: true },
    },
    global: { stubs: { transition: false } },
  })
  wrappers.push(wrapper)
  return wrapper
}
function visibleMenus() {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).filter((node) =>
    node.closest('[aria-hidden="false"]'),
  )
}
function toolbarButton(wrapper: ReturnType<typeof fixture>, label: string) {
  const button = wrapper.findAll('button').find((item) => item.text() === label)
  if (!button) throw Error(`Missing toolbar button "${label}"`)
  return button
}
async function open(wrapper: ReturnType<typeof fixture>, label: '导入商品' | '导入' | '备份') {
  await toolbarButton(wrapper, label).trigger('click')
  await flushPromises()
  await vi.waitFor(() => {
    expect(visibleMenus()).toHaveLength(1)
    expect(visibleMenus()[0]!.textContent).toContain(label === '备份' ? '备份本店' : '导入平台商品')
  })
  return visibleMenus()[0]!
}
function clickMenuItem(menu: HTMLElement, label: string) {
  const item = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (entry) => entry.textContent?.trim() === label,
  )
  if (!item) throw Error(`Missing menu item "${label}"`)
  expect(item.getAttribute('aria-disabled')).not.toBe('true')
  item.click()
}
it('shows the three current toolbar buttons and opens import only on click', async () => {
  const wrapper = fixture()
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual([
    '导入商品',
    '自己写一件',
    '备份',
  ])
  expect(visibleMenus()).toHaveLength(0)
  await toolbarButton(wrapper, '导入商品').trigger('mouseenter')
  await flushPromises()
  expect(visibleMenus()).toHaveLength(0)
  const menu = await open(wrapper, '导入商品')
  expect(
    Array.from(menu.querySelectorAll('[role="menuitem"]'), (n) => n.textContent?.trim()),
  ).toEqual(['导入平台商品', '导入本机归档聊天', '导入资料文件'])
})
it('routes backup and restore commands, and keeps manual write independent', async () => {
  const wrapper = fixture()
  for (const [label, event] of [
    ['备份本店', 'backup'],
    ['恢复本店', 'restore'],
  ] as const) {
    clickMenuItem(await open(wrapper, '备份'), label)
    await vi.waitFor(() => expect(wrapper.emitted(event)).toHaveLength(1))
    await vi.waitFor(() => expect(visibleMenus()).toHaveLength(0))
  }
  await toolbarButton(wrapper, '自己写一件').trigger('click')
  expect(wrapper.emitted('write')).toHaveLength(1)
})
it('disables unavailable import actions, read-only writes, and all buttons while busy', async () => {
  const wrapper = fixture()
  await wrapper.setProps({
    capabilities: { catalog: false, import: false, learn: false },
    readOnly: true,
  })
  const menu = await open(wrapper, '导入商品')
  for (const item of menu.querySelectorAll<HTMLElement>('[role="menuitem"]')) {
    expect(item.getAttribute('aria-disabled')).toBe('true')
    item.click()
  }
  await flushPromises()
  expect(wrapper.emitted('catalog')).toBeUndefined()
  expect(wrapper.emitted('archive')).toBeUndefined()
  expect(wrapper.emitted('sources')).toBeUndefined()
  expect(toolbarButton(wrapper, '自己写一件').element.disabled).toBe(true)
  await wrapper.setProps({ busy: true, readOnly: false })
  expect(wrapper.findAll('button').every((button) => button.element.disabled)).toBe(true)
})
it('menus are exclusive and close for context change, Escape and outside click', async () => {
  const wrapper = fixture()
  await open(wrapper, '导入商品')
  await open(wrapper, '备份')
  await wrapper.setProps({ storeId: 'b', storeName: '店铺乙', contextKey: 'w:b:products:library' })
  await flushPromises()
  await vi.waitFor(() => expect(visibleMenus()).toHaveLength(0))
  const backupMenu = await open(wrapper, '备份')
  backupMenu.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }),
  )
  await flushPromises()
  await vi.waitFor(() => expect(visibleMenus()).toHaveLength(0))
  await open(wrapper, '导入商品')
  // Tooltip installs the outside-click listener after its entrance transition.
  await new Promise((resolve) => setTimeout(resolve, 60))
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
  await vi.waitFor(() => expect(visibleMenus()).toHaveLength(0))
})

it('routes all import actions and shows the contextual import label on the general tab', async () => {
  const wrapper = fixture()
  for (const [label, event] of [
    ['导入平台商品', 'catalog'],
    ['导入本机归档聊天', 'archive'],
    ['导入资料文件', 'sources'],
  ] as const) {
    clickMenuItem(await open(wrapper, '导入商品'), label)
    await vi.waitFor(() => expect(wrapper.emitted(event)).toHaveLength(1))
    await vi.waitFor(() => expect(visibleMenus()).toHaveLength(0))
  }
  await wrapper.setProps({ tab: 'general', contextKey: 'w:a:general:library' })
  expect((await open(wrapper, '导入')).textContent).toContain('导入资料文件')
})
it('keyboard ArrowDown opens the dropdown and Escape dismisses its focused menu', async () => {
  const wrapper = fixture()
  const trigger = toolbarButton(wrapper, '导入商品')
  await trigger.trigger('keydown', { key: 'ArrowDown', code: 'ArrowDown' })
  await vi.waitFor(() => expect(visibleMenus()).toHaveLength(1))
  visibleMenus()[0]!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }),
  )
  await vi.waitFor(() => expect(visibleMenus()).toHaveLength(0))
})

it('shows the current shop in the disabled backup menu heading and requires a selected shop', async () => {
  const wrapper = fixture()
  const menu = await open(wrapper, '备份')
  const heading = menu.querySelector('[role="menuitem"][title="当前店铺：店铺甲"]')
  expect(heading?.textContent?.trim()).toBe('当前店铺：店铺甲')
  expect(heading?.getAttribute('aria-disabled')).toBe('true')
  await wrapper.setProps({ storeId: '', storeName: '', contextKey: 'w::products:library' })
  expect(wrapper.findAll('button').every((button) => button.element.disabled)).toBe(true)
  await vi.waitFor(() => expect(visibleMenus()).toHaveLength(0))
})
