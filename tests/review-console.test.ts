import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReviewConsole, type SendProposal } from '../electron/review-console'
import { emptySnapshot } from '../src/shared/contracts/backend'
import { SIM_PLATFORM_ID } from '../src/shared/contracts/simulation'

const consoles: ReviewConsole[] = []
function setup(options: ConstructorParameters<typeof ReviewConsole>[3] = {}) {
  const snap = emptySnapshot()
  snap.stores.push({
    id: 'shop',
    storeName: '甲店',
    platform: 'pdd-web',
    group: '',
    aiEnabled: true,
    runtime: { open: true, online: true },
  })
  const messages = [
    { from: 'buyer' as const, content: '现在多少钱', ts: 100, msgId: 'b1', type: 'text' as const },
  ]
  snap.conversations.push({
    storeId: 'shop',
    uid: 'buyer',
    name: '测试买家',
    status: 'pending',
    messages: [...messages],
  })
  let active = true
  const console = new ReviewConsole(
    () => snap,
    () => {},
    undefined,
    options,
  )
  consoles.push(console)
  const proposal: SendProposal = {
    storeId: 'shop',
    uid: 'buyer',
    text: '欢迎，售价100元',
    thread: messages,
    isCurrent: () => active,
    getHistory: async () => ({ known: true, messages: [...snap.conversations[0].messages] }),
  }
  return {
    snap,
    console,
    proposal,
    stop: () => {
      active = false
    },
  }
}
afterEach(() => {
  vi.useRealTimers()
  for (const console of consoles.splice(0)) console.dispose()
})

it('只为同店模型轮次保留脱敏后的商品资料，实际模型请求单独保存', () => {
  const { console } = setup()
  const reviewContext = { storeId: 'shop', uid: 'buyer' }
  const traceId = console.trace({ type: 'started', reviewContext })
  const material = {
    callId: 'find-product',
    productId: 'p1',
    snapshot: { title: 'NFC 卡', revision: 1, body: '来源说明 Bearer fixture-test-token' },
  }
  const event = {
    type: 'product-round',
    traceId,
    status: 'prepared',
    productMaterials: [material],
  }
  console.trace({ ...event, round: 1, wire: {}, reviewContext: { storeId: 'another-shop' } })
  console.trace({ ...event, round: 2, wire: { messages: [] }, reviewContext })
  const [first, second] = console.snapshot().traces[0]?.productRounds ?? []
  expect(first?.productMaterials).toBeUndefined()
  expect(second?.wire).toContain('"messages": []')
  expect(second?.wire).not.toContain('来源说明')
  expect(second?.productMaterials?.[0]?.snapshot?.body).toBe('来源说明 Bearer [已隐藏]')
})

describe('AI 回复人工确认', () => {
  it.each([
    [true, 'sent', '本机模拟已收到回复，未向真实买家发送。'],
    [false, 'failed', '模拟发送失败或结果不确定，请核对本机模拟记录，不自动重发。'],
  ])('本机模拟的发送结果不冒充实店回执（%s）', async (ok, status, reason) => {
    const { console, proposal, snap } = setup()
    snap.stores[0]!.platform = SIM_PLATFORM_ID
    const pending = console.propose(proposal)
    await console.decide({ id: console.snapshot().replies[0]!.id, approve: true })
    expect(await pending).toBe(true)
    console.event({ type: 'reply:review-result', storeId: 'shop', uid: 'buyer', ok })
    expect(console.snapshot().replies[0]).toMatchObject({ status, reason })
  })
  it('显式自动模式复用历史复核，平台回执前只标记发送中', async () => {
    const { console, proposal } = setup({ readMode: () => ({ mode: 'auto', revision: 1 }) })
    const history = vi.fn(proposal.getHistory)
    proposal.getHistory = history
    expect(await console.propose(proposal)).toBe(true)
    expect(history).toHaveBeenCalledTimes(1)
    expect(console.snapshot().replies[0]).toMatchObject({ status: 'sending', sendMode: 'auto' })
    console.event({ type: 'reply:sent', storeId: 'shop', uid: 'buyer' })
    expect(console.snapshot().replies[0].status).toBe('sent')
  })
  it('复核期间自动切审核再切自动也不能放行旧候选', async () => {
    let revision = 1
    const { console, proposal } = setup({ readMode: () => ({ mode: 'auto', revision }) })
    proposal.getHistory = async () => {
      revision += 2
      return { known: true, messages: proposal.thread }
    }
    expect(await console.propose(proposal)).toBe(false)
    expect(console.snapshot().replies[0].status).toBe('expired')
  })
  it('从审核切自动不会放行已经等待审核的候选', async () => {
    let mode: 'review' | 'auto' = 'review'
    const { console, proposal } = setup({ readMode: () => ({ mode, revision: 1 }) })
    const pending = console.propose(proposal)
    mode = 'auto'
    console.sync()
    expect(console.snapshot().replies[0].status).toBe('pending')
    await console.decide({ id: console.snapshot().replies[0].id, approve: true })
    expect(await pending).toBe(true)
  })
  it('自动模式无法核对历史时保留待审核且不自动重试', async () => {
    const { console, proposal } = setup({ readMode: () => ({ mode: 'auto', revision: 1 }) })
    proposal.getHistory = async () => ({ known: false, messages: [] })
    const pending = console.propose(proposal)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(console.snapshot().replies[0].status).toBe('pending')
    console.dispose()
    expect(await pending).toBe(false)
  })
  it('自动复核期间停止 AI、新消息及到期均阻止放行', async () => {
    for (const change of ['stop', 'message', 'expiry']) {
      const { console, proposal, snap, stop } = setup({
        readMode: () => ({ mode: 'auto', revision: 1 }),
      })
      proposal.getHistory = async () => {
        if (change === 'stop') stop()
        else if (change === 'message')
          snap.conversations[0].messages.push({
            from: 'buyer',
            content: '新问题',
            ts: 200,
            type: 'text',
          })
        else {
          vi.useFakeTimers()
          vi.setSystemTime(Date.now() + 11 * 60 * 1000)
        }
        return { known: true, messages: proposal.thread }
      }
      expect(await console.propose(proposal)).toBe(false)
      expect(console.snapshot().replies[0].status).toBe('expired')
      vi.useRealTimers()
    }
  })
  it('自动模式仍阻止无效网页基线与变化后的网页消息', async () => {
    for (const invalid of [true, false]) {
      const { console, proposal } = setup({ readMode: () => ({ mode: 'auto', revision: 1 }) })
      const page = {
        known: true,
        uid: 'buyer',
        page: 'one',
        messages: [{ from: 'buyer', content: '价格', media: [] }],
      }
      proposal.pageReview = invalid ? { ...page, known: false } : page
      proposal.getPageReview = async () => ({
        ...page,
        messages: [...page.messages, { from: 'buyer', content: '新问题', media: [] }],
      })
      expect(await console.propose(proposal)).toBe(false)
      expect(console.snapshot().replies[0].status).toBe('expired')
    }
  })
  it('请求提交前失败仍保留上下文诊断并明确标记未提交', () => {
    const { console, snap } = setup()
    snap.conversations[0].messages[0]!.ts = Date.now()
    console.sync()
    const context = { storeId: 'shop', uid: 'buyer', buyers: snap.conversations[0].messages }
    const id = console.trace({
      type: 'started',
      reviewContext: context,
      thread: [{ from: 'buyer', type: 'image', content: '[图片]' }],
      model: 'fixture-vision',
    })
    expect(
      console.trace({
        type: 'prepared',
        traceId: id,
        reviewContext: context,
        messages: [{ role: 'user', content: 'fixture' }],
        thread: [{ from: 'buyer', type: 'image', content: '[图片]' }],
      }),
    ).toBe(id)
    console.trace({
      type: 'error',
      traceId: id,
      reviewContext: context,
      error: 'vision_unavailable',
    })
    const trace = console.snapshot().traces[0]
    const buyer = console.snapshot().logs.find((log) => log.kind === '买家消息')
    expect(trace.error).toBe('vision_unavailable')
    expect(trace).not.toHaveProperty('submittedAt')
    expect(trace.thread).toContain('[图片]')
    expect(buyer?.ai).toMatchObject({
      stage: 'failed',
      code: 'model_failed',
      submitted: false,
      traceId: id,
    })
  })
  it('买家卡片区分构造请求与实际提交，并跟踪生成、确认及发送', async () => {
    const { console, snap, proposal } = setup()
    snap.conversations[0].messages[0]!.ts = Date.now()
    console.sync()
    const context = { storeId: 'shop', uid: 'buyer', buyers: snap.conversations[0].messages }
    const id = console.trace({ type: 'request', reviewContext: context, messages: [], thread: [] })
    const buyer = console.snapshot().logs.find((log) => log.kind === '买家消息')
    expect(buyer?.ai?.submitted).toBe(false)
    console.trace({ type: 'submitted', traceId: id, reviewContext: context })
    expect(buyer?.ai?.submitted).toBe(true)
    console.trace({ type: 'result', traceId: id, reply: '合成回复', reviewContext: context })
    const pending = console.propose(proposal)
    expect(buyer?.ai?.stage).toBe('confirming')
    await console.decide({ id: console.snapshot().replies[0].id, approve: true })
    expect(await pending).toBe(true)
    expect(buyer?.ai?.stage).toBe('sending')
    console.event({ type: 'reply:sent', storeId: 'shop', uid: 'buyer' })
    expect(buyer?.ai?.stage).toBe('sent')
  })
  it('轮询限流不进入日志，实际异常仍保留', () => {
    const { console } = setup()
    for (let i = 0; i < 100; i++)
      console.event({
        type: 'reply:throttled',
        storeId: 'shop',
        uid: 'buyer',
        reason: i % 2 ? 'uid_interval' : 'store_rate',
      })
    expect(console.snapshot().logs).toHaveLength(0)
    console.event({ type: 'reply:error', storeId: 'shop', uid: 'buyer' })
    expect(console.snapshot().logs).toHaveLength(1)
  })
  it('发送失败只记录 allowlist 分类码，任意 detail 原文不进入日志', () => {
    const { console } = setup()
    console.event({
      type: 'reply:review-result',
      storeId: 'shop',
      uid: 'buyer',
      ok: false,
      reason: 'input_busy',
      detail: 'send_button_obscured',
    })
    expect(console.snapshot().logs.at(-1)?.text).toContain('发送分类: send_button_obscured')

    console.event({
      type: 'reply:failed',
      storeId: 'shop',
      uid: 'buyer',
      reason: 'input_busy',
      detail: 'send_button_obscured',
    })
    expect(console.snapshot().logs.at(-1)?.text).toContain('发送分类: send_button_obscured')

    const unsafe = '客户私有文本 Bearer fixture-secret https://example.test/?key=sk-secret'
    console.event({
      type: 'reply:review-result',
      storeId: 'shop',
      uid: 'buyer',
      ok: false,
      reason: 'input_busy',
      detail: unsafe,
    })
    const snapshot = JSON.stringify(console.snapshot())
    expect(console.snapshot().logs.at(-1)?.text).toContain('发送分类: unclassified')
    expect(snapshot).not.toContain('客户私有文本')
    expect(snapshot).not.toContain('fixture-secret')
    expect(snapshot).not.toContain('sk-secret')
    expect(snapshot).not.toContain('example.test')
  })
  it('生成耗时记录完成后固定，不随人工确认和发送结果延长', () => {
    const { console } = setup()
    const id = console.trace({
      type: 'request',
      startedAt: Date.now() - 2500,
      messages: [],
      thread: [],
    })
    console.trace({ type: 'result', traceId: id, reply: '正文完成', durationMs: 2500 })
    const row = console.snapshot().traces[0]
    expect(row.durationMs).toBe(2500)
    expect(row.completedAt).toBeTypeOf('number')
    console.event({ type: 'reply:sent', storeId: 'shop', uid: 'buyer' })
    expect(row.durationMs).toBe(2500)
  })
  it('确认前一直等待，明确确认仅放行一次', async () => {
    const { console, proposal } = setup()
    let resolved = false
    const result = console.propose(proposal).then((ok) => {
      resolved = true
      return ok
    })
    await Promise.resolve()
    expect(resolved).toBe(false)
    const row = console.snapshot().replies[0]
    expect(row.text).toBe('欢迎，售价100元')
    await console.decide({ id: row.id, approve: true })
    expect(await result).toBe(true)
    await expect(console.decide({ id: row.id, approve: true })).rejects.toThrow('已处理')
  })
  it('取消不放行，重复确认不生效', async () => {
    const { console, proposal } = setup(),
      result = console.propose(proposal)
    const row = console.snapshot().replies[0]
    await console.decide({ id: row.id, approve: false })
    expect(await result).toBe(false)
    expect(row.status).toBe('rejected')
  })
  it('买家新消息、人工回复和关闭 AI 均使候选失效', async () => {
    for (const change of ['buyer', 'seller', 'stop']) {
      const { console, proposal, snap, stop } = setup(),
        result = console.propose(proposal)
      if (change === 'stop') stop()
      else
        snap.conversations[0].messages.push({
          from: change as 'buyer' | 'seller',
          content: '新消息',
          ts: 200,
          msgId: change,
          type: 'text',
        })
      console.sync()
      expect(await result).toBe(false)
      expect(console.snapshot().replies[0].status).toBe('expired')
    }
  })
  it('平台历史变化即使尚未归档也不能批准', async () => {
    const { console, proposal } = setup()
    proposal.getHistory = async () => ({
      known: true,
      messages: [{ from: 'buyer', content: '又一个问题', ts: 201, msgId: 'new' }],
    })
    const result = console.propose(proposal),
      row = console.snapshot().replies[0]
    await expect(console.decide({ id: row.id, approve: true })).rejects.toThrow('已有新消息')
    expect(await result).toBe(false)
  })
  it('无法核对平台历史时保留候选待重试，退出取消所有候选', async () => {
    const { console, proposal } = setup()
    proposal.getHistory = async () => ({ known: false, messages: [] })
    const result = console.propose(proposal),
      row = console.snapshot().replies[0]
    await expect(console.decide({ id: row.id, approve: true })).rejects.toThrow('暂时读取失败')
    expect(row.status).toBe('pending')
    console.dispose()
    expect(await result).toBe(false)
  })
  it('网页基线不依赖历史接口，消息 ID 和时间补全不使候选失效', async () => {
    const { console, proposal, snap } = setup()
    const page = {
      known: true,
      uid: 'buyer',
      page: 'page-1',
      messages: [{ from: 'buyer', content: '现在多少钱', media: [] }],
    }
    proposal.pageReview = page
    proposal.getPageReview = async () => structuredClone(page)
    proposal.getHistory = async () => {
      throw new Error('不应依赖私有历史 HTTP 接口')
    }
    const result = console.propose(proposal),
      row = console.snapshot().replies[0]
    snap.conversations[0].messages[0].msgId = 'platform-b1'
    snap.conversations[0].messages[0].ts = 100000
    console.sync()
    expect(row.status).toBe('pending')
    await console.decide({ id: row.id, approve: true })
    expect(await result).toBe(true)
  })
  it('网页临时读不到时不发送，恢复后可对同一候选再次明确确认', async () => {
    const { console, proposal } = setup()
    const page = {
      known: true,
      uid: 'buyer',
      page: 'page-1',
      messages: [{ from: 'buyer', content: '现在多少钱', media: [] }],
    }
    let loaded = false
    proposal.pageReview = page
    proposal.getPageReview = async () => (loaded ? page : { ...page, known: false })
    const result = console.propose(proposal),
      row = console.snapshot().replies[0]
    await expect(console.decide({ id: row.id, approve: true })).rejects.toThrow('暂时无法核对')
    expect(row.status).toBe('pending')
    loaded = true
    await console.decide({ id: row.id, approve: true })
    expect(await result).toBe(true)
  })
  it('网页新消息、重复文字的新消息和页面身份变化均阻止旧候选', async () => {
    for (const change of ['new', 'repeat', 'page', 'buyer']) {
      const { console, proposal } = setup()
      const page = {
        known: true,
        uid: 'buyer',
        page: 'page-1',
        messages: [{ from: 'buyer', content: '现在多少钱', media: [] }],
      }
      proposal.pageReview = structuredClone(page)
      proposal.getPageReview = async () => page
      const result = console.propose(proposal),
        row = console.snapshot().replies[0]
      if (change === 'page') page.page = 'page-2'
      else if (change === 'buyer') page.uid = 'other-buyer'
      else
        page.messages.push({
          from: 'buyer',
          content: change === 'repeat' ? '现在多少钱' : '新诉求',
          media: [],
        })
      await expect(console.decide({ id: row.id, approve: true })).rejects.toThrow('网页消息已变化')
      expect(await result).toBe(false)
    }
  })
  it('商品只在真实 reviewContext 中投影，同店解析标题/图片，模型正文不能补商品', () => {
    const resolveProduct = vi.fn(() => ({
      title: '静音门锁',
      imageUrl: 'https://img.example/door.jpg',
    }))
    const { console } = setup({ resolveProduct })
    const id = console.trace({
      type: 'request',
      reviewContext: {
        storeId: 'shop',
        uid: 'buyer',
        productId: 'door-1',
        goodsTitle: '页面原始标题',
      },
      messages: [],
      thread: [],
      knowledge: [{ source: 'product', productId: 'recommended' }],
    })
    expect(resolveProduct).toHaveBeenCalledWith('shop', 'door-1')
    expect(console.snapshot().traces[0]?.product).toEqual({
      productId: 'door-1',
      title: '静音门锁',
      imageUrl: 'https://img.example/door.jpg',
    })
    console.trace({
      type: 'result',
      traceId: id,
      reply: '也可以看看推荐商品 B',
      reviewContext: { storeId: 'shop', uid: 'buyer' },
    })
    expect(console.snapshot().traces[0]?.product).toEqual({
      productId: 'door-1',
      title: '静音门锁',
      imageUrl: 'https://img.example/door.jpg',
    })
  })
  it('没有现成商品资料时保留可靠标题/编号，缺失不回退推荐商品', () => {
    const { console } = setup()
    console.trace({
      type: 'request',
      reviewContext: {
        storeId: 'shop',
        uid: 'buyer',
        productId: 'door-2',
        goodsTitle: '页面展示标题',
      },
      messages: [],
      thread: [],
      knowledge: [{ source: 'product', productId: 'recommended', title: '推荐商品' }],
    })
    expect(console.snapshot().traces[0]?.product).toEqual({
      productId: 'door-2',
      title: '页面展示标题',
    })
    console.trace({
      type: 'request',
      reviewContext: { storeId: 'shop', uid: 'buyer' },
      messages: [],
      thread: [],
    })
    expect(console.snapshot().traces[1]?.product).toBeUndefined()
  })
  it('候选只复制同店铺同买家 trace 的商品，非 HTTPS 图片不进入快照', async () => {
    const resolveProduct = vi.fn(() => ({
      title: '静音门锁',
      imageUrl: 'javascript:alert(1)',
    }))
    const { console, proposal } = setup({ resolveProduct })
    const id = console.trace({
      type: 'request',
      reviewContext: { storeId: 'shop', uid: 'other', productId: 'door-9' },
      messages: [],
      thread: [],
    })
    const decision = console.propose({ ...proposal, traceId: id })
    expect(console.snapshot().replies[0]?.product).toBeUndefined()
    await console.decide({ id: console.snapshot().replies[0]!.id, approve: false })
    expect(await decision).toBe(false)

    const own = console.trace({
      type: 'request',
      reviewContext: { storeId: 'shop', uid: 'buyer', productId: 'door-1' },
      messages: [],
      thread: [],
    })
    const current = console.propose({ ...proposal, traceId: own })
    expect(console.snapshot().replies.find((row) => row.traceId === own)?.product).toEqual({
      productId: 'door-1',
      title: '静音门锁',
    })
    await console.decide({
      id: console.snapshot().replies.find((row) => row.traceId === own)!.id,
      approve: false,
    })
    expect(await current).toBe(false)
  })
  it('消息日志去重，保留模型实际上下文及返回值，不接收请求头', () => {
    const { console, snap } = setup()
    console.sync()
    expect(console.snapshot().logs).toHaveLength(0)
    snap.conversations[0].messages.push({
      from: 'buyer',
      type: 'text',
      content: '新问题',
      ts: Date.now(),
      msgId: 'new',
    })
    console.sync()
    console.sync()
    expect(console.snapshot().logs.filter((l) => l.kind === '买家消息')).toHaveLength(1)
    const traceId = console.trace({
      type: 'request',
      reviewContext: { storeId: 'shop', uid: 'buyer' },
      model: 'custom',
      messages: [{ role: 'system', content: '规则和商品知识' }],
      thread: [],
      headers: { authorization: 'fixture-credential' },
    })
    console.trace({ type: 'result', traceId, reply: '测试回复' })
    expect(console.snapshot().traces[0].messages).toContain('规则和商品知识')
    expect(console.snapshot().traces[0].reply).toBe('测试回复')
    expect(JSON.stringify(console.snapshot())).not.toContain('fixture-credential')
  })
})
it('清除和重启后保留会话归档，延迟加载的旧消息不会回到接待日志', () => {
  vi.useFakeTimers()
  const { console, snap } = setup()
  const archive = snap.conversations[0].messages
  const now = Date.now()
  archive.push({ from: 'buyer', type: 'text', content: '清除之前', ts: now })
  console.sync()
  expect(console.snapshot().logs.map((row) => row.text)).toEqual(['清除之前'])
  vi.advanceTimersByTime(1000)
  console.clearLogs()
  archive.push({ from: 'seller', type: 'text', content: '延迟同步', ts: now + 100 })
  console.sync()
  expect(console.snapshot().logs).toEqual([])
  const restarted = new ReviewConsole(
    () => snap,
    () => {},
  )
  consoles.push(restarted)
  restarted.sync()
  expect(restarted.snapshot().logs).toEqual([])
  archive.push({ from: 'buyer', type: 'text', content: '重启之后', ts: Date.now() })
  restarted.sync()
  expect(restarted.snapshot().logs.map((row) => row.text)).toEqual(['重启之后'])
  expect(archive).toHaveLength(4)
})
it('clears visible diagnostics without releasing a pending reply or replaying archived messages', async () => {
  const { console, proposal } = setup()
  console.sync()
  const old = console.trace({ type: 'request', messages: [], thread: [] })!
  console.trace({ type: 'result', traceId: old, reply: 'old' })
  const retained = console.trace({ type: 'request', messages: [], thread: [] })!
  console.trace({ type: 'result', traceId: retained, reply: proposal.text })
  const inflight = console.trace({ type: 'request', messages: [], thread: [] })!
  const result = console.propose({ ...proposal, traceId: retained })
  const reply = console.snapshot().replies[0]!
  const settled = vi.fn()
  void result.then(settled)
  console.clearLogs()
  await Promise.resolve()
  expect(settled).not.toHaveBeenCalled()
  expect(console.snapshot().logs).toEqual([])
  expect(console.snapshot().traces.map((t) => t.id)).toEqual([retained, inflight])
  expect(console.snapshot().replies[0]!.status).toBe('pending')
  console.sync()
  expect(console.snapshot().logs).toEqual([])
  await console.decide({ id: reply.id, approve: false })
  expect(await result).toBe(false)
})

it('retains only submitted managed reply bodies for the exact store and product', () => {
  const { console } = setup()
  const reviewContext = { purpose: 'reply', storeId: 'shop', uid: 'buyer', productId: 'p1' }
  const traceId = console.trace({ type: 'started', reviewContext })!
  const training = console.trace({
    type: 'started',
    reviewContext: { ...reviewContext, purpose: 'training' },
  })!
  const body = JSON.stringify({
    messages: [{ content: '商品规格' }, { image_url: { url: 'data:image/png;base64,AAAA' } }],
    authorization: 'private',
  })
  expect(console.productReplyRequests('shop', 'p1')).toEqual([])
  console.captureProductReplyRequest(training, '/api/client/chat/completions', body)
  console.captureProductReplyRequest(traceId, '/api/client/chat/completions', body)
  expect(console.productReplyRequests('other', 'p1')).toEqual([])
  expect(console.productReplyRequests('shop', 'p2')).toEqual([])
  const rows = console.productReplyRequests('shop', 'p1')
  expect(rows).toHaveLength(1)
  expect(rows[0]!.body).toContain('商品规格')
  expect(rows[0]!.body).not.toMatch(/AAAA|private/)
  console.removeStore('shop')
  expect(console.productReplyRequests('shop', 'p1')).toEqual([])
})
