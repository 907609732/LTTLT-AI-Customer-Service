import { describe, expect, it } from 'vitest'
import {
  FrameStream,
  JINGMAI_HANDSHAKE,
  PushAssembler,
  decodeBody,
  jingmaiBuyerKey,
  parseBuyerKey,
  parseSessionId,
} from '../message-addons/jingmai-message-addon/protocol'

const sessionId = 'fixture-buyer:im.customer:123456'

function identity(msgId: string, pushType = 'onRecvMessage') {
  return { push_type: pushType, sessionId, msgId, pin: 'fixture-buyer' }
}

function notify(msgId: string, text: string) {
  return {
    push_type: 'onRecvNotifyMessage',
    sessionId,
    msgId,
    body: { type: 1, texts: [{ content: text }] },
  }
}

describe('京麦原生帧', () => {
  it('握手固定为 getprocessid', () => {
    expect(JINGMAI_HANDSHAKE).toBe('{"method":"getprocessid"}\r\n\r\n')
  })

  it('分隔符优先，粘包/分片/垃圾前缀都能重新同步', () => {
    const stream = new FrameStream()
    expect(stream.push('{"result":"succ')).toEqual([])
    expect(stream.push('ess","processId":42}\r\n\r\n{"x":1}{"x":2}')).toEqual([
      { result: 'success', processId: 42 },
      { x: 1 },
      { x: 2 },
    ])
    expect(new FrameStream().push('garbage\r\n\r\n{"ok":true}')).toEqual([{ ok: true }])
    expect(new FrameStream().push('junk{"x":"}\\"{"}')).toEqual([{ x: '}"{' }])
  })

  it('未闭合对象保留在 remainder，不丢半个 JSON', () => {
    const stream = new FrameStream()
    expect(stream.push('{"push_type":"onRecvMessage"')).toEqual([])
    expect(stream.push(',"sessionId":"a:im.customer:1"}')).toEqual([
      { push_type: 'onRecvMessage', sessionId: 'a:im.customer:1' },
    ])
    expect(stream.remainder).toBe('')
  })

  it('跨 chunk 的 UTF-8 汉字保持完整', () => {
    const bytes = Buffer.from(
      '{"push_type":"onRecvMessage","sessionId":"买家:im.customer:123456","msgId":"m1","pin":"买家"}',
    )
    const offset = bytes.indexOf(Buffer.from('买')) + 1
    const stream = new FrameStream()
    expect(stream.push(bytes.subarray(0, offset))).toEqual([])
    const frames = stream.push(bytes.subarray(offset))
    expect(frames[0]?.sessionId).toBe('买家:im.customer:123456')
    expect(frames[0]?.pin).toBe('买家')
  })
})

describe('京麦会话标识', () => {
  it('sessionId 只认末段纯数字店号，保留前导零', () => {
    expect(parseSessionId(sessionId)).toEqual({ buyerPin: 'fixture-buyer', venderId: '123456' })
    expect(parseSessionId('buyer:im.customer:00123')).toEqual({
      buyerPin: 'buyer',
      venderId: '00123',
    })
    expect(parseSessionId('buyer:im.customer:shop')).toEqual({ buyerPin: 'buyer', venderId: '' })
    expect(parseSessionId('buyer')).toEqual({ buyerPin: 'buyer', venderId: '' })
  })

  it('uid 只在店号为纯数字时拼接', () => {
    expect(jingmaiBuyerKey('buyer', '00123')).toBe('buyer#00123')
    expect(jingmaiBuyerKey('buyer', 'shop')).toBe('buyer')
    expect(parseBuyerKey('buyer#00123')).toEqual({ buyerPin: 'buyer', venderId: '00123' })
    expect(parseBuyerKey('buyer')).toEqual({ buyerPin: 'buyer', venderId: '' })
  })
})

describe('京麦正文解码', () => {
  it('文本优先取 texts，其次 content', () => {
    expect(decodeBody({ type: 1, texts: [{ content: 'a' }, { content: 'b' }] })?.content).toBe(
      'a\nb',
    )
    expect(decodeBody({ type: 1, content: 'hi' })?.content).toBe('hi')
    expect(
      decodeBody({ type: 'chat_message', body: { content: 'hi', type: 'text' } })?.content,
    ).toBe('hi')
    expect(decodeBody('plain synthetic')).toMatchObject({
      type: 'text',
      content: 'plain synthetic',
    })
    expect(decodeBody('{broken')).toBeNull()
  })

  it('图片/文件/表情/视频/在吗/未知类型使用交付包标签', () => {
    expect(decodeBody({ type: 3, url: 'https://img.example/x' })).toMatchObject({
      type: 'image',
      kind: 'image',
      content: '[图片]',
      imageUrl: 'https://img.example/x',
    })
    expect(decodeBody({ type: 4, name: 'a.txt' })?.content).toBe('[文件] a.txt')
    expect(decodeBody({ type: 5 })?.content).toBe('[表情]')
    expect(decodeBody({ type: 7 })?.content).toBe('[视频]')
    expect(decodeBody({ type: 256 })?.content).toBe('在吗？')
    expect(decodeBody({ type: 999 })?.content).toBe('[消息 type=999]')
  })

  it('商品/订单卡片不冒充纯文本', () => {
    const goods = decodeBody({ type: 6, productInfo: { wareName: '保温杯', skuId: '9' } })
    expect(goods).toMatchObject({ type: 'card', content: '[商品] 保温杯', skuId: '9' })
    const order = decodeBody({ type: 6, chatinfo: { orderId: '2001' } })
    expect(order).toMatchObject({ type: 'card', content: '[订单] 2001', orderId: '2001' })
  })
})

describe('身份与正文合并', () => {
  it('两种到达顺序都在 800ms 后合并', () => {
    for (const reverse of [false, true]) {
      const assembler = new PushAssembler()
      const frames = [identity('m1'), notify('m1', '你好')]
      if (reverse) frames.reverse()
      assembler.feed(42, frames[0], 0)
      assembler.feed(42, frames[1], 100)
      expect(assembler.flushDue(899)).toEqual([])
      const [push] = assembler.flushDue(900)
      expect(push).toMatchObject({
        sessionId,
        buyerPin: 'fixture-buyer',
        venderId: '123456',
        msgId: 'm1',
      })
      expect(push.body?.content).toBe('你好')
    }
  })

  it('同会话多条消息按 msgId 分槽，不互相覆盖', () => {
    const assembler = new PushAssembler()
    assembler.feed(42, identity('a'), 0)
    assembler.feed(42, identity('b'), 10)
    assembler.feed(42, notify('b', '第二条'), 20)
    assembler.feed(42, notify('a', '第一条'), 30)
    const pushes = assembler.flushDue(1000)
    expect(pushes).toHaveLength(2)
    expect(pushes.map((push) => [push.msgId, push.body?.content]).sort()).toEqual([
      ['a', '第一条'],
      ['b', '第二条'],
    ])
  })

  it('只有 sessionId 的正文按到达顺序配对身份帧', () => {
    const assembler = new PushAssembler()
    assembler.feed(42, identity('a'), 0)
    assembler.feed(42, identity('b'), 1)
    assembler.feed(
      42,
      { push_type: 'onRecvNotifyMessage', sessionId, body: { type: 1, content: 'x' } },
      2,
    )
    assembler.feed(
      42,
      { push_type: 'onRecvNotifyMessage', sessionId, body: { type: 1, content: 'y' } },
      3,
    )
    const pushes = assembler.flushDue(1000)
    expect(pushes.map((push) => [push.msgId, push.body?.content]).sort()).toEqual([
      ['a', 'x'],
      ['b', 'y'],
    ])
  })

  it('匿名正文兜底给最后一条未完成的卖家身份帧', () => {
    const assembler = new PushAssembler()
    assembler.feed(42, identity('s1', 'onSendMessage'), 0)
    assembler.feed(42, { push_type: 'onRecvNotifyMessage', body: { type: 1, content: '卖家' } }, 1)
    const [push] = assembler.flushDue(1000)
    expect(push.pushType).toBe('onSendMessage')
    expect(push.body?.content).toBe('卖家')
  })

  it('身份帧自带 body 时正文帧缺失也能解码', () => {
    const assembler = new PushAssembler()
    assembler.feed(
      42,
      { ...identity('m1'), body: { type: 1, texts: [{ content: '身份帧正文' }] } },
      0,
    )
    const [push] = assembler.flushDue(1000)
    expect(push.body?.content).toBe('身份帧正文')
  })

  it('DLL 时间戳按秒/毫秒/微秒归一，发送回显窗口不会因单位错位', () => {
    const seconds = new PushAssembler()
    seconds.feed(42, { ...identity('t1'), timestamp: 1_764_000_000 }, 0)
    expect(seconds.flushDue(1000)[0]?.timestamp).toBe(1_764_000_000_000)

    const micros = new PushAssembler()
    micros.feed(42, { ...identity('t2'), timestamp: 1_764_000_000_000_000 }, 0)
    expect(micros.flushDue(1000)[0]?.timestamp).toBe(1_764_000_000_000)
  })
})
