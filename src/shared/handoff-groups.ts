import type { ShopReceptionKeywords } from './contracts/backend'

export type HandoffGroup = NonNullable<ShopReceptionKeywords['keywordGroups']>[number]

export function factoryHandoffGroups(): HandoffGroup[] {
  return [
    {
      name: '财务风险',
      enabled: true,
      words: ['退款', '退钱', '赔偿', '补差价', '打款', '红包', '返现', '赔付', '退我钱', '给我钱'],
      reply: '亲，请稍等，资金问题需要专人核实，客服会尽快为您处理。',
    },
    {
      name: '法律风险',
      enabled: true,
      words: [
        '投诉',
        '315',
        '工商',
        '举报',
        '起诉',
        '律师',
        '法庭',
        '报警',
        '消费者协会',
        '告你们',
      ],
      reply: '亲，您的问题我们很重视，客服会尽快为您核实处理，请稍等。',
    },
  ]
}

export function activeHandoffWords(groups: HandoffGroup[]): string[] {
  return [...new Set(groups.filter((group) => group.enabled).flatMap((group) => group.words))]
}

export function groupsForKeywords(value: ShopReceptionKeywords): HandoffGroup[] {
  if (value.keywordGroups) {
    return value.keywordGroups.map((group) => ({ ...group, words: [...group.words] }))
  }
  return [
    ...(value.keywords.length
      ? [{ name: '本店原有关键词', enabled: true, words: [...value.keywords], reply: '' }]
      : []),
    ...factoryHandoffGroups().map((group) => ({ ...group, enabled: false })),
  ]
}
