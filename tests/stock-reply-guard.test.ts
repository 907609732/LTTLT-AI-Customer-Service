import { isolatePlatformCases } from './helpers/platform-isolation'
import { expect, it } from 'vitest'
import { installStockReplyGuard, unverifiedStockReply } from '../electron/stock-reply-guard'

function generate(reply: string, verified = false) {
  const client = {
    reply: async (_input: unknown) => ({ reply, traceId: 'current', handoff: false }),
  }
  installStockReplyGuard(client, (traceId) => verified && traceId === 'current')
  return client.reply({})
}

it.each([
  '您好，当前库存紧张，建议尽快下单哦～不确定是否有货，可以先加入购物车看看实时库存。',
  '有货，可以直接拍。',
  '暂时缺货。',
  '库存有点紧张。',
  '库存偏紧。',
  '库存快没了。',
  '这款只剩2件了。',
])('无本轮实时依据时拦截 %s', async (reply) => {
  expect(await generate(reply)).toMatchObject({
    reply: unverifiedStockReply,
    handoff: true,
    productReply: true,
  })
})
it.each([
  '我需要先确认是否有货。',
  '如果有货，可以合并发货。',
  '可以货到付款。',
  '所有货品都支持查询物流。',
  '欢迎咨询。',
])('保留非库存断言 %s', async (reply) => {
  expect(await generate(reply)).toMatchObject({ reply, handoff: false })
})
it.each(['目前有货；当前平台显示 6 件。', '当前平台显示库存为 0，暂时缺货。'])(
  '保留本次已核对的库存结果 %s',
  async (reply) => {
    expect(await generate(reply, true)).toMatchObject({
      reply,
      handoff: false,
    })
  },
)

isolatePlatformCases()
