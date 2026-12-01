import { afterEach, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import KnowledgeStoreSelect from '../src/modules/knowledge/components/KnowledgeStoreSelect.vue'
import type { LocalStore } from '../src/shared/contracts/backend'

function store(id: string, storeName: string, platform: string): LocalStore {
  return {
    id,
    storeName,
    platform,
    group: '',
    aiEnabled: false,
    runtime: { open: false, online: false },
  }
}

const stores = [store('a', '甲店', 'pdd-web'), store('b', '乙店', 'sim-local')]

afterEach(() => {
  document.body.innerHTML = ''
})

it('lists each store as 店名 / 平台 with its platform icon and reports only real changes', async () => {
  const wrapper = mount(KnowledgeStoreSelect, {
    props: { stores, value: 'a' },
    attachTo: document.body,
  })
  await wrapper.get('.el-select__wrapper').trigger('click')
  await flushPromises()
  expect(wrapper.find('.el-select__prefix img').exists()).toBe(true)
  const options = [...document.querySelectorAll('.knowledge-store-option')]
  expect(options).toHaveLength(2)
  expect(options[0]!.querySelector('.knowledge-store-option-name')?.textContent).toBe('甲店')
  expect(options[0]!.querySelector('.knowledge-store-option-platform')?.textContent).toBe(
    '/ 拼多多',
  )
  expect(options[0]!.querySelector('img')).not.toBeNull()
  expect(options[1]!.querySelector('.knowledge-store-option-platform')?.textContent).toBe(
    '/ 本机模拟店铺',
  )
  expect(options[1]!.querySelector('img')).toBeNull()
  const items = [...document.querySelectorAll('.el-select-dropdown__item')]
  await (items[1] as HTMLElement).click()
  expect(wrapper.emitted('change')).toEqual([['b']])
  wrapper.unmount()
})
