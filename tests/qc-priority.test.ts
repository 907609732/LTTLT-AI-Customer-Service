import { expect, it } from 'vitest'
import { priorityReasons } from '../src/modules/quality/priority'
it('按消息来源与会话时间窗口判定五类优先原因', () => {
  const messages = [
    { from: 'buyer', content: '我要投诉', ts: 100000 },
    { from: 'seller', content: '[[转人工:需要核对]]', replySource: 'ai' as const, ts: 110000 },
    { from: 'seller', content: '稍等', type: 'holding', ts: 120000 },
  ]
  expect(
    priorityReasons(messages, [
      { kind: 'transfer', ts: 40000 },
      { kind: 'missed', ts: 3720000 },
    ]).sort(),
  ).toEqual(['转人工', '漏接', '系统垫话', 'AI 请求转人工', '买家不满'].sort())
  expect(
    priorityReasons(
      [{ from: 'seller', content: '投诉', ts: 100000 }],
      [
        { kind: 'missed', ts: 39999 },
        { kind: 'transfer', ts: 3700001 },
      ],
    ),
  ).toEqual([])
})
