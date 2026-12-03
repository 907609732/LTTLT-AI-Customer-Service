import { mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import KnowledgeProductProfileDialog from '../src/modules/knowledge/components/KnowledgeProductProfileDialog.vue'
import { useKnowledgeProductProfile } from '../src/modules/knowledge/product-profile-controller'
import type { createKnowledgeClient } from '../src/modules/knowledge/manager-service'
import type { KnowledgeProductProfile } from '../src/shared/contracts/knowledge-product-profile'

const profile: KnowledgeProductProfile = {
  canonical: { id: 'c', title: '共享标题', code: 'CODE', revision: 2, updatedAt: 1 },
  binding: {
    id: 'b',
    canonicalId: 'c',
    storeId: 'a',
    productId: 'product-1',
    skuId: '',
    title: '本店标题',
    revision: 3,
    active: true,
    updatedAt: 1,
  },
  title: '本店标题',
  productId: 'product-1',
  storeId: 'a',
  copy: '商品文案',
  copySource: 'platform',
  manualPrice: '',
  notes: '',
  manualSourceId: null,
  manualSourceRevision: null,
  images: [],
  knowledgePoints: [],
  knowledge: { approved: 2, drafts: 1 },
  platformPrice: {
    prices: ['39.90'],
    capturedAt: 1_000,
    expiresAt: 2_000,
    expired: true,
  },
  sources: { count: 1, kinds: ['platform'] },
}

it('renders the product editor with platform SKU prices, counts and char count', async () => {
  const wrapper = mount(KnowledgeProductProfileDialog, {
    props: {
      profile: {
        ...profile,
        specifications: '已有规格',
        platformPrice: {
          ...profile.platformPrice,
          rows: [{ skuId: 'sku-a', label: '型号 A', price: '39.90' }],
        },
      },
      saving: false,
      error: '',
      loadAsset: async () => 'data:image/png;base64,cG5n',
    },
    attachTo: document.body,
  })
  await nextTick()
  await nextTick()
  expect(wrapper.get('[role="dialog"]').classes()).toContain('knowledge-product-profile')
  expect(wrapper.text()).toContain('本店标题')
  expect((wrapper.get('[aria-label="商品 ID"]').element as HTMLInputElement).value).toBe(
    'product-1',
  )
  expect(wrapper.get('.knowledge-product-profile-header').text()).toContain('平台采集')
  expect(wrapper.get('.knowledge-product-profile-header').text()).not.toContain('product-1')
  expect(wrapper.find('.knowledge-product-profile-head-thumb').exists()).toBe(true)
  expect(wrapper.get('.knowledge-product-profile-source').text()).toContain('平台采集')
  expect(wrapper.get('[aria-label="商品标题"]').element).toBe(document.activeElement)
  expect(wrapper.text()).not.toContain('手工价格')
  expect(wrapper.text()).not.toContain('留空显示未填写')
  expect(wrapper.find('[aria-label="尺码规格"]').exists()).toBe(false)
  expect(wrapper.get('.platform-price-row').text()).toContain('型号 A')
  await wrapper.get('[aria-label="商品标题"]').setValue('新标题')
  expect(wrapper.emitted('change')?.at(-1)?.[0]).toMatchObject({
    title: '新标题',
    specifications: '已有规格',
  })
  expect(wrapper.text()).toContain('39.90')
  expect(wrapper.text()).toContain('已过期')
  expect(wrapper.text()).toContain('2 条已审核')
  expect(wrapper.text()).toContain('1 条草稿')
  expect(wrapper.get('[data-testid="product-copy-count"]').text()).toContain('4 字')
  expect(wrapper.find('.knowledge-product-profile-grid').exists()).toBe(true)
  expect(wrapper.get('footer').text()).toContain('取消')
  expect(wrapper.get('footer').text()).toContain('保存')
  wrapper.unmount()
})

it('shows platform thumbnails and switches the main picture without a local upload control', async () => {
  const images = ['front', 'back'].map((name) => ({
    name,
    assetId: name,
    mimeType: 'image/png',
    size: 10,
  }))
  const wrapper = mount(KnowledgeProductProfileDialog, {
    props: {
      profile: { ...profile, images },
      saving: false,
      error: '',
      loadAsset: async () => 'data:image/png;base64,cG5n',
    },
  })
  expect(wrapper.text()).not.toContain('从本地加图')
  expect(wrapper.text()).toContain('图集 2 张')
  await wrapper.get('[aria-label="查看图片 back"]').trigger('click')
  expect(wrapper.get('.knowledge-product-profile-main-image img').attributes('alt')).toBe(
    'back主图',
  )
  wrapper.unmount()
})

it('supports Escape and restores focus to the actual edit trigger after close', async () => {
  const trigger = document.createElement('button')
  trigger.textContent = '编辑'
  document.body.append(trigger)
  trigger.focus()
  const wrapper = mount(KnowledgeProductProfileDialog, {
    props: {
      profile,
      saving: false,
      error: '',
      loadAsset: async () => '',
      returnFocus: trigger,
    },
    attachTo: document.body,
  })
  await nextTick()
  await nextTick()
  expect(document.activeElement).not.toBe(trigger)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(wrapper.emitted('cancel')).toHaveLength(1)
  wrapper.unmount()
  expect(document.activeElement).toBe(trigger)
  trigger.remove()
})

it('opens each existing knowledge panel and creates a knowledge point from inside the dialog', async () => {
  const wrapper = mount(KnowledgeProductProfileDialog, {
    props: {
      profile,
      saving: false,
      error: '',
      loadAsset: async () => '',
    },
  })
  const click = async (text: string) => {
    const button = wrapper.findAll('button').find((row) => row.text() === text)
    expect(button).toBeDefined()
    await button!.trigger('click')
  }
  expect(wrapper.get('[aria-label="商品知识点"]').text()).toContain('暂无知识点')
  await click('原始资料')
  await click('AI训练场')
  await click('共享与SKU')
  await click('＋ 增加一个知识点')
  expect(wrapper.emitted('open-panel')).toEqual([
    ['sources'],
    ['trial'],
    ['bindings'],
    ['qa', true],
  ])
  wrapper.unmount()
})

it('shows the question and answer below the copy and opens the selected point', async () => {
  const wrapper = mount(KnowledgeProductProfileDialog, {
    props: {
      profile: {
        ...profile,
        knowledgePoints: [
          { id: 'entry-a', question: '适用什么型号？', answer: 'A款', status: 'approved' },
        ],
      },
      saving: false,
      error: '',
      loadAsset: async () => '',
    },
  })
  const card = wrapper.get('.product-knowledge-cards button')
  expect(card.text()).toContain('适用什么型号？')
  expect(card.text()).toContain('A款')
  expect(
    wrapper.get('[aria-label="AI上下文"]').element.compareDocumentPosition(card.element) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  await card.trigger('click')
  expect(wrapper.emitted('open-panel')).toEqual([['qa', false, 'entry-a']])
  wrapper.unmount()
})

it('locks close, switching and every field while the save is in progress', async () => {
  const wrapper = mount(KnowledgeProductProfileDialog, {
    props: {
      profile,
      saving: true,
      error: '',
      loadAsset: async () => '',
    },
  })
  for (const selector of ['[aria-label="关闭商品编辑"]', 'footer button', 'footer button.primary'])
    expect(wrapper.get(selector).attributes('disabled')).toBeDefined()
  for (const selector of [
    '[aria-label="商品标题"]',
    '[aria-label="备注"]',
    '[aria-label="AI上下文"]',
  ])
    expect(wrapper.get(selector).attributes('disabled')).toBeDefined()
  for (const button of wrapper.findAll('.knowledge-product-profile-panels button'))
    expect(button.attributes('disabled')).toBeDefined()
  for (const button of wrapper.findAll('.knowledge-product-profile-thumbs button'))
    expect(button.attributes('disabled')).toBeDefined()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(wrapper.emitted('cancel')).toBeUndefined()
  wrapper.unmount()
})

it('keeps a committed save successful and closes the form even when the follow-up refresh fails', async () => {
  const storeId = ref('a'),
    notice = ref(''),
    pageError = ref('')
  const savedProfile: KnowledgeProductProfile = {
    ...profile,
    title: '已保存标题',
    manualPrice: '18.00',
  }
  const client = {
    productProfile: vi.fn(async () => profile),
    saveProductProfile: vi.fn(async () => savedProfile),
  } as unknown as ReturnType<typeof createKnowledgeClient>
  const refresh = vi.fn(async () => {
    throw Error('列表读取失败')
  })
  const controller = useKnowledgeProductProfile({
    client: () => client,
    storeId,
    refresh,
    notice,
    error: pageError,
  })
  await controller.open({
    canonical: profile.canonical,
    binding: profile.binding,
    sources: 0,
    approved: 0,
    drafts: 0,
    sourceSummary: { count: 0, kinds: [], thumbnailAssetId: null },
  })
  controller.updateForm({
    title: '已保存标题',
    manualPrice: '18.00',
    notes: '',
    copy: '',
  })
  expect(await controller.save()).toBe(true)
  expect(controller.profile.value).toBeUndefined()
  expect(controller.form.value).toBeUndefined()
  expect(notice.value).toContain('已保存')
  expect(pageError.value).toContain('列表刷新失败')
  expect(client.saveProductProfile).toHaveBeenCalledTimes(1)
})

it('shows a real save error and does not pretend success while preserving editable fields', async () => {
  const wrapper = mount(KnowledgeProductProfileDialog, {
    props: {
      profile,
      saving: false,
      error: '商品资料已变化，请刷新后重试',
      loadAsset: async () => '',
    },
  })
  expect(wrapper.get('[role="alert"]').text()).toContain('商品资料已变化')
  await wrapper.get('[aria-label="商品标题"]').setValue('保留的标题')
  expect((wrapper.get('[aria-label="商品标题"]').element as HTMLInputElement).value).toBe(
    '保留的标题',
  )
  wrapper.unmount()
})
