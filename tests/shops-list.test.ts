import { toRaw } from 'vue'
import { withStoreLabels } from '../src/shared/platform/store-labels'
import { expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import ShopsListPanel from '../src/modules/shops/components/ShopsListPanel.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import { ElMessageBox } from 'element-plus'
import { useShopSetupStore } from '../src/modules/shops/setup-store'

const knowledge = vi.hoisted(() => ({ open: vi.fn(async () => {}) }))
vi.mock('../src/modules/knowledge/manager-service', () => ({
  openKnowledgeManager: knowledge.open,
  createKnowledgeClient: vi.fn(),
}))

async function fixture(attachTo?: HTMLElement) {
  localStorage.clear()
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  runtime.available = true
  runtime.snapshot.workspaceId = 'navigation-workspace'
  runtime.snapshot.stores = Array.from({ length: 12 }, (_, n) => ({
    id: `s${n}`,
    storeName: `店铺${n}`,
    platform: n ? 'qianniu' : 'pdd-web',
    group: n ? '其他' : '服饰',
    aiEnabled: false,
    runtime: { open: true, online: n === 0, authenticated: n === 0 },
  }))
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/shop/manage', component: { template: '<div />' } },
      { path: '/', component: { template: '<div />' } },
    ],
  })
  await router.push('/shop/manage?panel=shops')
  const wrapper = mount(ShopsListPanel, {
    attachTo,
    global: { plugins: [router], stubs: { AddShopDialog: true } },
  })
  return { runtime, router, wrapper }
}
it('真实店铺分页、筛选交集及空态；翻页后筛选回第一页', async () => {
  const { wrapper } = await fixture()
  expect(wrapper.findAll('.shop-card')).toHaveLength(10)
  await wrapper.get('[aria-label="下一页"]').trigger('click')
  expect(wrapper.findAll('.shop-card')).toHaveLength(2)
  await wrapper.get('[aria-label="搜索店铺"]').setValue('店铺0')
  expect(wrapper.findAll('.shop-card')).toHaveLength(1)
  await wrapper.get('[aria-label="平台筛选"]').setValue('qianniu')
  expect(wrapper.text()).toContain('没有符合筛选条件的店铺')
  wrapper.unmount()
})
it.each(['transfer', 'welcome'])(
  '单店 %s 配置和商品导航使用点击店铺，不沿用上一家',
  async (panel) => {
    const { wrapper, runtime } = await fixture()
    await wrapper.get(`[data-store="s1"] [data-panel="${panel}"]`).trigger('click')
    await flushPromises()
    expect(runtime.selectedStoreId).toBe('s1')
    expect(useShopSetupStore().visible).toBe(true)
    expect(useShopSetupStore().step).toBe(3)
    expect(useShopSetupStore().storeId).toBe('s1')
    await wrapper.get('[data-store="s0"] [data-panel="goods"]').trigger('click')
    await flushPromises()
    expect(knowledge.open).toHaveBeenLastCalledWith('s0')
    expect(runtime.selectedStoreId).toBe('s1')
    expect(useShopSetupStore().visible).toBe(true)
    expect(useShopSetupStore().step).toBe(3)
    expect(useShopSetupStore().storeId).toBe('s1')
    wrapper.unmount()
  },
)
it('店铺基础设置从引导首页选择手动设置或复用，不触发保存或开启AI', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.snapshot.workspaceId = 'config-workspace'
  const run = vi.spyOn(runtime, 'run')
  await wrapper.get('[data-store="s1"] [data-action="basic-settings"]').trigger('click')
  const setup = useShopSetupStore()
  expect(setup.storeId).toBe('s1')
  expect(setup.step).toBe(0)
  expect(setup.visible).toBe(true)
  expect(run).not.toHaveBeenCalled()
  expect(runtime.snapshot.stores[1]!.aiEnabled).toBe(false)
  wrapper.unmount()
})
it('已登录店铺从基础设置直接进入九步向导的商品学习页', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.onboardingSupported = true
  vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  const setup = useShopSetupStore()
  await wrapper.get('[data-store="s0"] [data-action="basic-settings"]').trigger('click')
  await flushPromises()
  expect(setup.onboardingPhase).toBe('import')
  expect(setup.onboardingIndex).toBe(1)
  setup.startOnboardingSettings()
  expect(setup.step).toBe(0)
  expect(setup.onboardingIndex).toBe(2)
  setup.onboardingPhase = 'complete'
  wrapper.unmount()
})
it('分组保存失败显示错误，不伪造保存成功', async () => {
  const { wrapper, runtime } = await fixture()
  const run = vi.spyOn(runtime, 'run').mockRejectedValue(new Error('保存失败'))
  await wrapper.get('[data-store="s0"] input').setValue('新分组')
  await wrapper.get('[data-store="s0"] input').trigger('change')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'set-store-group',
    storeId: 's0',
    values: { group: '新分组' },
  })
  expect(wrapper.text()).toContain('保存失败')
  expect(runtime.snapshot.stores[0]?.group).toBe('服饰')
  wrapper.unmount()
})

it('登录未知与未登录分开，状态筛选不以连接状态冒充认证', async () => {
  const { wrapper, runtime } = await fixture()
  runtime.snapshot.stores[1]!.runtime.authenticated = null
  runtime.snapshot.stores[1]!.runtime.online = true
  await wrapper.get('[aria-label="登录状态筛选"]').setValue('unknown')
  expect(wrapper.findAll('.shop-card')).toHaveLength(1)
  expect(wrapper.text()).toContain('登录待确认')
  await wrapper.get('[aria-label="登录状态筛选"]').setValue('yes')
  expect(wrapper.findAll('.shop-card')).toHaveLength(1)
  expect(wrapper.get('.shop-card').attributes('data-store')).toBe('s0')
  wrapper.unmount()
})

it('连接过程中工作区改变，不把旧店铺写入新工作区或跳走', async () => {
  const { wrapper, runtime, router } = await fixture()
  vi.spyOn(runtime, 'run').mockImplementation(async () => {
    runtime.snapshot.workspaceId = 'new-workspace'
    runtime.snapshot.stores = []
    return { status: 'ok', message: '', data: {} }
  })
  await wrapper.get('[data-store="s0"] .knowledge-col button:last-child').trigger('click')
  await flushPromises()
  expect(runtime.platformStoreId).toBe('')
  expect(router.currentRoute.value.query.panel).toBe('shops')
  wrapper.unmount()
})

it('移除弹窗默认不勾选；取消和浏览器预览都不执行命令', async () => {
  const { wrapper, runtime } = await fixture()
  const run = vi.spyOn(runtime, 'run')
  await wrapper.get('.shop-card__del').trigger('click')
  await flushPromises()
  const dialog = wrapper.get('.remove-shop-dialog')
  const checkbox = dialog.get('input[type="checkbox"]').element as HTMLInputElement
  expect(checkbox.checked).toBe(false)
  expect(dialog.text()).toContain('保留移除备份')
  const cancel = dialog.findAll('button').find((button) => button.text() === '取消')!
  await cancel.trigger('click')
  await flushPromises()
  expect(run).not.toHaveBeenCalled()
  expect(wrapper.find('.remove-shop-dialog').exists()).toBe(false)

  runtime.available = false
  await wrapper.get('.shop-card__del').trigger('click')
  await flushPromises()
  expect(wrapper.get('.remove-shop-dialog').text()).toContain('浏览器仅提供界面预览')
  const blocked = wrapper
    .get('.remove-shop-dialog')
    .findAll('button')
    .find((button) => button.text() === '移除店铺')!
  expect(blocked.attributes('disabled')).toBeDefined()
  vi.spyOn(runtime, 'refresh').mockImplementation(async () => {
    runtime.error = '快照读取失败'
  })
  await wrapper.get('.btn--ghost').trigger('click')
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toContain('快照读取失败')
  wrapper.unmount()
})

it.each([false, true])('彻底删除须在本店遮罩内二次确认（确认=%s）', async (confirmed) => {
  const { wrapper, runtime } = await fixture(document.body)
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '已移除', data: {} })
  try {
    await wrapper.get('.shop-card__del').trigger('click')
    await flushPromises()
    const dialog = wrapper.get('.remove-shop-dialog')
    await dialog.get('input[type="checkbox"]').setValue(true)
    expect(dialog.text()).toContain('不可恢复')
    await dialog.get('.remove-shop-danger').trigger('click')
    await flushPromises()
    expect(run).not.toHaveBeenCalled()
    const button = confirmed ? '.el-button--primary' : 'button:not(.el-button--primary)'
    await wrapper.get('.remove-shop-backdrop .el-message-box__btns ' + button).trigger('click')
    await flushPromises()
    if (confirmed) {
      expect(run).toHaveBeenCalledTimes(1)
      expect(run).toHaveBeenCalledWith({
        action: 'remove-store',
        storeId: 's0',
        values: { confirmed: true, purge: true },
      })
      expect(wrapper.find('.remove-shop-dialog').exists()).toBe(false)
    } else {
      expect(run).not.toHaveBeenCalled()
      expect(wrapper.find('.remove-shop-dialog').exists()).toBe(true)
    }
  } finally {
    ElMessageBox.close()
    wrapper.unmount()
  }
})

it('不勾选时沿用原移除命令并明确 purge=false', async () => {
  const { wrapper, runtime } = await fixture()
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '店铺账号已从本机移除。', data: {} })
  await wrapper.get('.shop-card__del').trigger('click')
  await flushPromises()
  const button = wrapper
    .get('.remove-shop-dialog')
    .findAll('button')
    .find((item) => item.text() === '移除店铺')!
  await button.trigger('click')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'remove-store',
    storeId: 's0',
    values: { confirmed: true, purge: false },
  })
  wrapper.unmount()
})

it('店铺列表不再提供跨店同步入口', async () => {
  const { wrapper } = await fixture()
  expect(wrapper.find('button[title="预览并确认跨店同步"]').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('同步他店')
  wrapper.unmount()
})

it('最终确认期间切换工作区时取消删除', async () => {
  const { wrapper, runtime } = await fixture()
  const run = vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  let finish!: () => void
  vi.spyOn(ElMessageBox, 'confirm').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ value: '', action: 'confirm' } as never)
      }),
  )
  await wrapper.get('.shop-card__del').trigger('click')
  await flushPromises()
  const dialog = wrapper.get('.remove-shop-dialog')
  await dialog.get('input[type="checkbox"]').setValue(true)
  await dialog.get('.remove-shop-danger').trigger('click')
  runtime.snapshot.workspaceId = 'another-workspace'
  await flushPromises()
  finish()
  await flushPromises()
  expect(run).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('同名店铺按 ID 保存备注，可用原名搜索、取消编辑和清空', async () => {
  const { wrapper, runtime } = await fixture()
  const raw = structuredClone(toRaw(runtime.snapshot))
  raw.stores[1]!.storeName = raw.stores[0]!.storeName
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    raw.stores.find((shop) => shop.id === command.storeId)!.note = String(command.values?.note)
    runtime.snapshot = withStoreLabels(raw)
    return { status: 'ok', message: '已保存', data: {} }
  })
  const row = wrapper.get('[data-store="s0"]')
  await row.get('.note-edit').trigger('click')
  await row.get('[aria-label="店铺备注"]').setValue('  一号店  ')
  await row.get('.note-form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith({
    action: 'set-store-note',
    storeId: 's0',
    values: { note: '一号店' },
  })
  expect(row.get('strong').text()).toBe('一号店（店铺0）')
  expect(runtime.snapshot.stores[1]!.storeName).toBe('店铺0')
  expect(raw.stores[0]!.storeName).toBe('店铺0')
  await wrapper.get('[aria-label="搜索店铺"]').setValue('店铺0')
  expect(wrapper.findAll('.shop-card')).toHaveLength(2)
  await wrapper.get('[aria-label="搜索店铺"]').setValue('一号店')
  expect(wrapper.findAll('.shop-card')).toHaveLength(1)
  await wrapper.get('[aria-label="搜索店铺"]').setValue('')
  await row.get('.note-edit').trigger('click')
  await row.get('[aria-label="店铺备注"]').setValue('放弃')
  await row.get('[aria-label="店铺备注"]').trigger('keydown.esc')
  expect(run).toHaveBeenCalledTimes(1)
  await row.get('.note-edit').trigger('click')
  await row.get('[aria-label="店铺备注"]').setValue('')
  await row.get('.note-form').trigger('submit')
  await flushPromises()
  expect(row.get('strong').text()).toBe('店铺0')
  wrapper.unmount()
})

it('只替换未完成店铺的接待配置按钮，并从入口继续该店引导', async () => {
  const { wrapper, runtime, router } = await fixture()
  const setup = useShopSetupStore()
  vi.spyOn(runtime, 'run').mockResolvedValue({ status: 'ok', message: '', data: {} })
  runtime.onboardingSupported = true
  runtime.snapshot.stores[0]!.storeName = ''
  runtime.snapshot.stores[0]!.runtime = { open: false, online: false, authenticated: false }
  await flushPromises()
  const pending = wrapper.get('[data-store="s0"]')
  const other = wrapper.get('[data-store="s1"]')
  expect(pending.findAll('[data-action="resume-onboarding"]')).toHaveLength(1)
  expect(pending.find('[data-panel="transfer"]').exists()).toBe(false)
  expect(pending.find('[data-action="basic-settings"]').exists()).toBe(false)
  expect(pending.find('[data-panel="goods"]').exists()).toBe(true)
  expect(other.find('[data-action="basic-settings"]').exists()).toBe(true)
  const resume = pending.get('button.guide-link')
  expect(resume.text()).toContain('新手引导未完成')
  expect(resume.classes()).toContain('is-stretched')
  expect(resume.attributes('data-tone')).toBe('warning')
  await resume.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.path).toBe('/')
  expect(setup.storeId).toBe('s0')
  expect(setup.returnAvailable).toBe(false)
  setup.onboardingPhase = 'complete'
  await flushPromises()
  expect(pending.find('button.guide-link').exists()).toBe(false)
  expect(pending.find('[data-action="basic-settings"]').exists()).toBe(true)
  wrapper.unmount()
})
