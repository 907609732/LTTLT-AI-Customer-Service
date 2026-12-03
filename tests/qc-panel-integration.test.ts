import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import { nextTick } from 'vue'
import QcReplyPanel from '../src/modules/quality/components/QcReplyPanel.vue'
import { useRuntimeStore } from '../src/shared/state/runtime'
import type { BackendResult } from '../src/shared/contracts/backend'

afterEach(() => localStorage.clear())

async function renderQuality() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const runtime = useRuntimeStore()
  runtime.available = true
  runtime.snapshot.workspaceId = 'qa-test'
  runtime.snapshot.stores = ['a', 'b'].map((id) => ({
    id,
    storeName: '店铺' + id,
    group: '',
    platform: 'pdd-web',
    aiEnabled: false,
    runtime: { online: false, open: false },
  }))
  const now = Date.now()
  for (const storeId of ['a', 'b']) {
    for (let no = 1; no <= (storeId === 'a' ? 23 : 2); no++) {
      const uid = storeId + String(no).padStart(2, '0')
      runtime.snapshot.conversations.push({
        storeId,
        uid,
        name: uid,
        status: 'pending',
        messages: [{ from: 'buyer', ts: now - no * 60000, content: '咨询' + uid }],
      })
      runtime.snapshot.quality.push({
        id: uid,
        storeId,
        uid,
        name: uid,
        storeName: '店铺' + storeId,
        platform: 'pdd-web',
        status: 'pending',
        note: '',
        version: 1,
        updatedAt: now,
        reviewedAt: 0,
        events: [],
      })
    }
  }
  const run = vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
    if (command.action === 'mark-one-reviewed') {
      const row = runtime.snapshot.quality.find(
        (q) => q.storeId === command.storeId && q.uid === command.conversationId,
      )
      if (row) row.markedReviewed = true
    }
    return { status: 'ok', message: '', data: {} } satisfies BackendResult
  })
  const wrapper = mount(QcReplyPanel, {
    attachTo: document.body,
    global: {
      plugins: [pinia, ElementPlus],
      stubs: {
        ElDialog: {
          props: ['modelValue'],
          template: `<section v-if="modelValue" class="test-detail"><slot/><footer><slot name="footer"/></footer></section>`,
        },
        QcTurns: true,
      },
    },
  })
  await flushPromises()
  const rows = () => wrapper.findAll('.el-table__row')
  return { wrapper, rows, run }
}

it('每页显示20条，详情上下条限于打开时的页', async () => {
  const { wrapper, rows, run } = await renderQuality()
  try {
    expect(rows()).toHaveLength(20)
    expect(rows()[0].text()).toContain('a01')
    await wrapper.get('.el-pagination .btn-next').trigger('click')
    expect(rows()).toHaveLength(3)
    expect(rows()[0].text()).toContain('a21')
    await rows()[0].get('button').trigger('click')
    await flushPromises()
    expect(wrapper.get('.test-detail strong').text()).toBe('a21')
    const button = (label: string) =>
      wrapper
        .get('.test-detail')
        .findAll('button')
        .find((b) => b.text() === label)!
    expect(button('上一条').attributes('disabled')).toBeDefined()
    await button('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.get('.test-detail strong').text()).toBe('a22')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await flushPromises()
    expect(wrapper.get('.test-detail strong').text()).toBe('a23')
    expect(button('下一条').attributes('disabled')).toBeDefined()
    await button('上一条').trigger('click')
    await flushPromises()
    expect(wrapper.get('.test-detail strong').text()).toBe('a22')
    expect(
      run.mock.calls.filter(([command]) => command.action === 'mark-one-reviewed'),
    ).toHaveLength(3)
  } finally {
    wrapper.unmount()
  }
})

it('搜索重置到第一页；提交的条件按店保留，未提交条件切店后舍弃', async () => {
  const { wrapper, rows } = await renderQuality()
  try {
    await wrapper.get('.el-pagination .btn-next').trigger('click')
    const buyer = () => wrapper.get('.qc-filters label input')
    await buyer().setValue('a01')
    expect(rows()).toHaveLength(3)
    await wrapper.get('.qc-filters').trigger('submit')
    expect(rows()).toHaveLength(1)
    expect(rows()[0].text()).toContain('a01')
    await buyer().setValue('未提交')
    const tab = (label: string) =>
      wrapper.findAll('[role="tab"]').find((t) => t.text().includes(label))!
    await tab('店铺b').trigger('click')
    expect(rows()).toHaveLength(2)
    expect((buyer().element as HTMLInputElement).value).toBe('')
    await tab('店铺a').trigger('click')
    expect((buyer().element as HTMLInputElement).value).toBe('a01')
    expect(rows()).toHaveLength(1)
  } finally {
    wrapper.unmount()
  }
})

it('未质检筛选中查看后即时标记，列表刷新不跳过打开页中的下一条', async () => {
  const { wrapper, rows, run } = await renderQuality()
  try {
    const label = wrapper.findAll('.qc-filters label').find((l) => l.text().includes('质检状态'))!
    const select = label.getComponent({ name: 'ElSelect' })
    select.vm.$emit('update:modelValue', 'pending')
    await nextTick()
    await wrapper.get('.qc-filters').trigger('submit')
    await rows()[0].get('button').trigger('click')
    await flushPromises()
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'mark-one-reviewed', storeId: 'a', conversationId: 'a01' }),
    )
    expect(rows()[0].text()).toContain('a02')
    expect(wrapper.get('.test-detail strong').text()).toBe('a01')
    await wrapper
      .get('.test-detail')
      .findAll('button')
      .find((b) => b.text() === '下一条')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.get('.test-detail strong').text()).toBe('a02')
    expect(wrapper.get('.qc-list-head h3').text()).toContain('21')
  } finally {
    wrapper.unmount()
  }
})

it('首条已检写入未返回时连续浏览仍会标记第二条', async () => {
  let finish!: () => void
  const delay = new Promise<void>((resolve) => {
    finish = resolve
  })
  const { wrapper, rows, run } = await renderQuality()
  try {
    run.mockImplementationOnce(async () => {
      await delay
      return { status: 'ok', message: '', data: {} }
    })
    await rows()[0].get('button').trigger('click')
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await nextTick()
    expect(wrapper.get('.test-detail strong').text()).toBe('a02')
    finish()
    await flushPromises()
    expect(
      run.mock.calls
        .filter(([c]) => c.action === 'mark-one-reviewed')
        .map(([c]) => c.conversationId),
    ).toEqual(['a01', 'a02'])
  } finally {
    finish()
    wrapper.unmount()
  }
})
