import { afterEach, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import SidebarFooter from '../src/app/components/SidebarFooter.vue'
import { appVersionLabel } from '../src/shared/ui/app-version-label'

const tutorial = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../src/app/sidebar-footer', () => ({ openOfficialTutorial: tutorial }))

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.clearAllMocks()
})
function render() {
  const wrapper = mount(SidebarFooter, {
    props: { pendingCount: 3 },
    global: { plugins: [ElementPlus] },
  })
  wrappers.push(wrapper)
  return wrapper
}
function button(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.findAll('button').find((item) => item.text().includes(label))!
}

it('移除算力充值卡，保留待确认数、帮助入口和构建注入版本', () => {
  const wrapper = render()
  expect(wrapper.text()).not.toContain('剩余算力')
  expect(wrapper.text()).not.toContain('充值')
  expect(wrapper.text()).not.toContain('快捷回复')
  expect(wrapper.get('.footer-version .app-update-check').text()).toContain('检查更新')
  expect(wrapper.find('.footer-actions .app-update-check').exists()).toBe(false)
  expect(wrapper.find('.quota-card').exists()).toBe(false)
  expect(wrapper.text()).toContain('3')
  expect(wrapper.text()).toContain('添加客服')
  expect(wrapper.text()).not.toContain('使用教程')
  expect(wrapper.text()).toContain('检查更新')
  expect(wrapper.text()).toMatch(/源码运行 v\d+\.\d+\.\d+/)
  expect(wrapper.text()).not.toContain('0.2.13')
  expect(wrapper.text()).not.toContain('6,436')
})

it.each([
  ['1.2.3', false, false, '源码运行'],
  ['1.2.3-alpha.1', false, true, '源码运行'],
  ['1.2.3', true, true, '测试版'],
  ['1.2.3-alpha.1', true, false, '测试版'],
  ['1.2.3-rc.1+build.2', true, false, '测试版'],
  ['1.2.3+win-x64', true, false, '正式版'],
  ['1.2.3', true, false, '正式版'],
] as const)(
  '版本标识 %s packaged=%s testBuild=%s 显示%s',
  (version, packaged, testBuild, label) => {
    expect(appVersionLabel(version, packaged, testBuild)).toBe(`${label} v${version}`)
  },
)

it('回复监控和客服只抛出父层动作', async () => {
  const wrapper = render()
  await wrapper.get('[aria-label="回复监控"]').trigger('click')
  await button(wrapper, '添加客服').trigger('click')
  expect(wrapper.emitted('reply-monitor')).toHaveLength(1)
  expect(wrapper.emitted('contact')).toHaveLength(1)
})

it('保留首页的监控忙碌与错误，不隐藏待确认入口', async () => {
  const wrapper = mount(SidebarFooter, {
    props: {
      pendingCount: 2,
      monitorBusy: true,
      monitorError: '监控打开失败',
    },
    global: { plugins: [ElementPlus] },
  })
  wrappers.push(wrapper)
  expect(wrapper.get('[aria-label="回复监控"]').attributes('disabled')).toBeDefined()
  expect(wrapper.get('[role="alert"]').text()).toContain('监控打开失败')
  expect(wrapper.text()).toContain('2')
})
