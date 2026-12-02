export const replyStylePrompts = {
  soft: '用自然、亲切的口吻跟买家聊天。先接住对方的问题，再用日常用语给出答案。遇到尺寸或型号不清楚时，只追问影响判断的那一项。买家遇到麻烦时先表示理解，再说明能怎么帮忙。',
  professional:
    '用礼貌、准确的口吻回复。先给结论，再说明依据和适用条件；涉及规格、兼容性或售后时，核对商品资料和本店政策。信息不全时说明还需核对什么，避免猜测。',
  practical:
    '开头直接回答买家最关心的问题。用一两句说清结论和下一步；安装、退换等复杂操作用简短步骤说明。省略寒暄和重复复述，保留必要的条件、金额和时间。',
  warm: '用轻快、有温度的口吻回应买家。选购时围绕对方的使用场景给出具体建议，可以自然地用一个感叹号。遇到催单、投诉或售后时收起玩笑，先回应困扰，再给出可执行的处理步骤。',
} as const

export function withReplyStylePrompt(current: string, style: keyof typeof replyStylePrompts) {
  const [first, ...rest] = current.trim().split(/\r?\n/)
  const custom = Object.values(replyStylePrompts).some((prompt) => prompt === first)
    ? rest.join('\n').trim()
    : current.trim()
  return [replyStylePrompts[style], custom].filter(Boolean).join('\n\n')
}
