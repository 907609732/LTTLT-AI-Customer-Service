import net from 'node:net'
import { describe, expect, it } from 'vitest'
import { JingmaiReceiver } from '../message-addons/jingmai-message-addon/receiver'
import type { JingmaiAssembledPush } from '../message-addons/jingmai-message-addon/protocol'

function waitFor(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const tick = () => {
      if (check()) return resolve()
      if (Date.now() > deadline) return reject(new Error('等待超时'))
      setTimeout(tick, 10)
    }
    tick()
  })
}

describe('京麦 19995 接收服务', () => {
  it('握手绑定 PID，按 800ms 窗口合并身份与正文，跨 TCP 分片不丢帧', async () => {
    const receiver = new JingmaiReceiver({ port: 0, flushIntervalMs: 10, mergeWindowMs: 30 })
    await receiver.start()
    const pushes: JingmaiAssembledPush[] = []
    const binds: number[] = []
    receiver.onAssembled((push) => pushes.push(push))
    receiver.onBind((pid) => binds.push(pid))
    const socket = net.connect(receiver.boundPort, '127.0.0.1')
    let received = ''
    socket.on('data', (chunk) => {
      received += chunk.toString('utf8')
    })
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve())
        socket.once('error', reject)
      })
      await waitFor(() => received.includes('\r\n\r\n'))
      expect(received).toContain('{"method":"getprocessid"}')
      socket.write('{"result":"success","processId":"4321"}\r\n\r\n')
      await waitFor(() => binds.includes(4321))
      expect(receiver.processIds).toEqual([4321])

      const frames =
        '{"push_type":"onRecvMessage","sessionId":"buyer:im.customer:123456","msgId":"m1","pin":"buyer"}\r\n\r\n' +
        '{"push_type":"onRecvNotifyMessage","sessionId":"buyer:im.customer:123456","msgId":"m1",' +
        '"body":{"type":1,"texts":[{"content":"你好"}]}}'
      socket.write(frames.slice(0, 45))
      socket.write(frames.slice(45))
      await waitFor(() => pushes.length === 1)
      expect(pushes[0]).toMatchObject({
        pushType: 'onRecvMessage',
        sessionId: 'buyer:im.customer:123456',
        buyerPin: 'buyer',
        venderId: '123456',
        msgId: 'm1',
      })
      expect(pushes[0].body?.content).toBe('你好')
    } finally {
      socket.destroy()
      await receiver.stop()
    }
  })

  it('端口被占用时给出可操作错误，而不是静默离线', async () => {
    const first = new JingmaiReceiver({ port: 0 })
    await first.start()
    const second = new JingmaiReceiver({ port: first.boundPort })
    try {
      await expect(second.start()).rejects.toThrow('已被占用')
    } finally {
      await second.stop()
      await first.stop()
    }
  })
})
