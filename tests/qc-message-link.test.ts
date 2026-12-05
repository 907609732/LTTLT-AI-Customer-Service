import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import ElementPlus from 'element-plus'
import QcReplyPanel from '../src/modules/quality/components/QcReplyPanel.vue'
import QcTurns from '../src/modules/quality/components/QcTurns.vue'
import { qcConversationProduct } from '../src/modules/quality/qc-products'
import type { Conversation, QualityRecord } from '../src/shared/contracts/backend'
import { useRuntimeStore } from '../src/shared/state/runtime'

it('将网址消息显示为短卡片并按链接中的商品编号匹配标题', async () => {
  setActivePinia(createPinia())
  vi.spyOn(useRuntimeStore(), 'run').mockResolvedValue({
    status: 'ok',
    message: '',
    data: { turns: {}, products: [] },
  })
  const productUrl = 'https://mobile.yangkeduo.com/goods.html?goods_id=123&share_token=test'
  const text = '请帮我看看这个商品'
  const wrapper = mount(QcTurns, {
    global: { plugins: [ElementPlus] },
    props: {
      record: {
        id: 'qc-1',
        storeId: 'shop-1',
        uid: 'buyer-1',
        name: '买家',
        storeName: '测试店铺',
        platform: 'pdd-web',
        status: 'pending',
        note: '',
        version: 1,
        updatedAt: 1,
        reviewedAt: 0,
        events: [],
      },
      messages: [
        { from: 'buyer', ts: 1, content: productUrl },
        { from: 'buyer', ts: 2, content: 'https://mobile.yangkeduo.com/goods.html?goods_id=456' },
        { from: 'buyer', ts: 3, content: 'https://example.com/goods.html?goods_id=123&token=test' },
        { from: 'buyer', ts: 4, content: text },
      ],
      catalog: [{ productId: '123', title: '锁芯' }],
    },
  })
  await flushPromises()
  expect(wrapper.findAll('.turn-link').map((card) => card.text())).toEqual([
    '锁芯商品编号 123',
    '商品链接商品编号 456',
    '链接example.com',
  ])
  expect(wrapper.text()).not.toContain('token=test')
  expect(wrapper.text()).toContain(text)
  expect(wrapper.find('.turn-link a').exists()).toBe(false)
  expect(wrapper.props().messages[0]?.content).toBe(productUrl)
  wrapper.unmount()
})

it('对话详情顶部显示买家链接对应的本店商品，缺少目录资料时仍显示商品编号', async () => {
  localStorage.clear()
  setActivePinia(createPinia())
  const runtime = useRuntimeStore()
  const now = Date.now()
  runtime.snapshot.stores.push({
    id: 'shop',
    storeName: '测试店铺',
    platform: 'pdd-web',
    group: '',
    aiEnabled: false,
    runtime: { open: false, online: false },
  })
  for (const [index, productId] of ['123', '456', ''].entries()) {
    const record: QualityRecord = {
      id: 'qc-' + index,
      storeId: 'shop',
      uid: 'buyer-' + index,
      name: '买家' + index,
      storeName: '测试店铺',
      platform: 'pdd-web',
      status: 'passed',
      note: '',
      version: 1,
      updatedAt: now,
      reviewedAt: now,
      events: [],
    }
    runtime.snapshot.quality.push(record)
    runtime.snapshot.conversations.push({
      storeId: record.storeId,
      uid: record.uid,
      name: record.name,
      status: '',
      messages: [
        {
          from: 'buyer',
          content: productId
            ? 'https://mobile.yangkeduo.com/goods.html?goods_id=' + productId
            : '上海哪里发货',
          ts: now - index * 1000,
        },
      ],
    })
  }
  vi.spyOn(runtime, 'run').mockImplementation(async ({ action }) => ({
    status: 'ok',
    message: '',
    data:
      action === 'list-products'
        ? {
            revision: 1,
            codesRevision: 0,
            total: 1,
            items: [
              {
                id: 'product-1',
                version: 1,
                updatedAt: now,
                storeId: 'shop',
                productId: '123',
                title: '锁芯',
                description: '',
                specifications: '',
                price: '',
                enabled: true,
              },
            ],
          }
        : { turns: {}, products: [] },
  }))
  const wrapper = mount(QcReplyPanel, {
    props: { storeId: 'shop' },
    attachTo: document.body,
    global: { plugins: [ElementPlus] },
  })
  await flushPromises()
  const buttons = wrapper.findAll('button').filter((button) => button.text() === '查看对话')
  await buttons[0]!.trigger('click')
  await flushPromises()
  const dialog = new DOMWrapper(document.body)
  const card = () => dialog.get('[aria-label="当前商品"]')
  expect(card().text()).toContain('锁芯')
  expect(card().text()).toContain('商品编号 123')
  const advance = async () => {
    await dialog
      .findAll('button')
      .find((button) => button.text() === '下一条')!
      .trigger('click')
    await flushPromises()
  }
  await advance()
  expect(card().text()).toContain('商品编号 456')
  expect(card().text()).not.toContain('锁芯')
  await advance()
  expect(card().text()).toContain('未识别到商品')
  wrapper.unmount()
})

it('按对话时间采用同平台买家链接，跳过客服链接、其他平台链接及非商品网址', () => {
  const messages: Conversation['messages'] = [
    {
      from: 'seller',
      ts: 1,
      content: '旧商品的回复',
      qcEvidence: { traceId: 'old', citations: [], product: { productId: '111', title: '旧商品' } },
    },
    { from: 'buyer', ts: 2, content: 'https://mobile.yangkeduo.com/goods.html?goods_id=222' },
    { from: 'buyer', ts: 3, content: 'https://www.goofish.com/item?id=333' },
    { from: 'buyer', ts: 4, content: 'https://chat-img.pddugc.com/goods.html?goods_id=444' },
    { from: 'seller', ts: 5, content: 'https://mobile.yangkeduo.com/goods.html?goods_id=555' },
    {
      from: 'buyer',
      ts: 6,
      content: 'https://mobile.yangkeduo.com/goods.html?goods_id=666&goods_id=777',
    },
  ]
  expect(qcConversationProduct(new Map(), 'shop', 'buyer', messages, 'pdd-web')).toEqual({
    productId: '222',
    title: '',
  })
  expect(qcConversationProduct(new Map(), 'shop', 'buyer', messages.slice(1), 'xianyu')).toEqual({
    productId: '333',
    title: '',
  })
})
