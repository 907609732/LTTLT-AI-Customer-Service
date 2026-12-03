import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import KnowledgeTitlePairs from '@/modules/knowledge/components/KnowledgeTitlePairs.vue'
import type { KnowledgeProductCard } from '@/shared/contracts/knowledge'

it('lets the operator choose another shop, review unique matches, and submit only checked pairs', async () => {
  const make = (storeId: string, title: string): KnowledgeProductCard =>
    ({
      canonical: { id: storeId + title, title, revision: 1 },
      binding: {
        id: storeId + title,
        canonicalId: storeId + title,
        title,
        productId: title,
        storeId,
        revision: 1,
      },
      sourceSummary: { thumbnailAssetId: null },
    }) as KnowledgeProductCard
  const catalog = ['钥匙', '齿轮'].map((t) => make('a', t))
  const target = ['钥匙', '齿轮'].map((t) => make('b', t))
  const service = {
    query: vi.fn(async (q) =>
      q.type === 'detail'
        ? { bindings: catalog.map((c) => c.binding) }
        : { items: q.page.storeId === 'a' ? catalog : target, total: 2 },
    ),
    associateTitlePairs: vi.fn(async () => ({})),
  }
  const wrapper = mount(KnowledgeTitlePairs, {
    props: {
      storeId: 'a',
      stores: ['a', 'b', 'c'].map((id) => ({ id, storeName: id })),
      client: () => service as never,
      loadAsset: async () => '',
    },
  })
  const button = (text: string) => wrapper.findAll('button').find((b) => b.text() === text)!
  await button('b ›').trigger('click')
  await flushPromises()
  expect(wrapper.findAll('.pair')).toHaveLength(2)
  expect(button('关联').attributes('disabled')).toBeDefined()
  await button('全选').trigger('click')
  await wrapper.findAll('input')[1]!.setValue(false)
  await button('关联').trigger('click')
  await flushPromises()
  expect(service.associateTitlePairs).toHaveBeenCalledWith('a', 'b', [
    expect.objectContaining({
      rootBindingId: catalog[0]!.binding.id,
      targetBindingId: target[0]!.binding.id,
    }),
  ])
  expect(wrapper.emitted('linked')).toHaveLength(1)
  wrapper.unmount()
})
