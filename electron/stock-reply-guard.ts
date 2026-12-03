export const unverifiedStockReply = '这件商品的实时库存还需人工核实，暂时无法确认是否有货。'

// 只移除单个条件或待核实短语，同一句后面仍可能出现独立的库存断言。
function claimsStock(reply: string) {
  const text = reply.replace(
    /(?:是否|如果|若|不保证|不能保证|不确定|不能确定|无法确定|不能确认|无法确认|不一定)(?:现在|目前|还|仍然|一定|会)?(?:有货|缺货|现货|断货|售罄|库存紧张|库存充足)|有没有货|货到付款|(?:有货|到货)(?:后|时)(?:通知|提醒)/gu,
    '',
  )
  return (
    /库存(?:量)?(?:目前|现在|已经|比较|非常|十分|相对|很|较|不|还|只|仅|为|是|有|剩|：|:|\s)*(?:有点紧张|偏紧|吃紧|快没了|紧张|紧俏|充足|充裕|稀缺|不足|有限|不多|告急|不够|[零一二三四五六七八九十百千万\d]+(?:件|个|套|台)?)/u.test(
      text,
    ) ||
    /(?:有货(?!品|物|运|号|架|车|单|款)|没货|无货|缺货|断货|现货|售罄|售空|卖完|售完|(?:仅剩|只剩)(?:下)?\s*[零一二两三四五六七八九十百千万\d]+\s*(?:件|个|套|台|双|支|份))/u.test(
      text,
    )
  )
}

/** 普通对话和识图路径都可能绕过库存工具，统一在进入候选前核对本轮证据。 */
export function installStockReplyGuard(
  client: { reply(input: unknown): Promise<unknown> },
  hasVerifiedStock: (traceId: string) => boolean,
) {
  const original = client.reply.bind(client)
  client.reply = async (input: unknown) => {
    const result = await original(input)
    if (!result || typeof result !== 'object') return result
    const reply: unknown = Reflect.get(result, 'reply')
    if (typeof reply !== 'string' || !claimsStock(reply)) return result
    const traceId: unknown = Reflect.get(result, 'traceId')
    if (typeof traceId === 'string' && hasVerifiedStock(traceId)) return result
    return {
      ...result,
      reply: unverifiedStockReply,
      handoff: true,
      productReply: true,
      images: [],
      videos: [],
      cardActions: [],
      couponName: '',
    }
  }
}
