export const setupQuestions = {
  origin: ['从哪里发货？', '发货地是哪里', '仓库在哪里', '哪里发的货'],
  carrier: ['发什么快递？', '默认什么快递', '用哪家物流', '快递是哪家'],
  courier: ['能指定快递吗？', '能换个快递吗', '可以选快递吗', '能指定物流吗'],
  dispatch: ['什么时候发货？', '多久发货', '下单后多久发', '几天能发货'],
  insurance: ['有运费险吗？', '提供退货运费险吗', '送运费险吗', '运费险超额谁承担'],
  exchange: ['能换货吗？', '换货条件是什么', '怎么换货', '不合适能换吗'],
  return: ['可以退货吗？', '退货有什么条件', '怎么退货', '不想要了能退吗'],
  cashback: ['有返现吗？', '返现条件是什么', '怎么申请返现'],
  compensation: ['有小额补偿吗？', '什么情况可以补偿', '补偿上限是多少'],
  warranty: ['有保修吗？', '保修政策是什么', '保修条件是什么'],
}

export type SetupTopic = keyof typeof setupQuestions
export const setupTopics = Object.keys(setupQuestions) as SetupTopic[]

export function setupStepFor(topic: SetupTopic) {
  return ['origin', 'carrier', 'courier', 'dispatch', 'insurance'].includes(topic) ? 2 : 4
}

export function setupTopicFor(conflictKey: string) {
  return setupTopics.find((topic) => setupQuestions[topic][0] === conflictKey)
}
