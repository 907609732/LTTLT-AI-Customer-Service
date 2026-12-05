import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  createContextCompressor,
  estimateContextTokens,
  CONTEXT_TRIGGER,
  CONTEXT_TARGET,
  type CompressionInput,
  type ModelMessages,
} from '../electron/context-compression'

function fixture(): CompressionInput {
  const thread = Array.from({ length: 6 }, (_, i) => ({
    from: i % 2 ? 'seller' : 'buyer',
    content: i < 2 ? '历史买家订单123金额50元，未解决退款。'.repeat(1800) : `最近消息${i}`,
    ts: i + 1,
    type: 'text',
  }))
  return {
    messages: [
      { role: 'system', content: '系统规则不能修改' },
      { role: 'user', content: thread.map((m) => m.content).join('\n') },
    ],
    thread,
    knowledge: [{ title: '本店独有知识' }],
    reviewContext: { storeId: 'shop-A', uid: 'buyer-A' },
    complete: async () => '买家订单123，金额50元，退款未解决，客服没有承诺退款。',
  }
}
describe('16K → 8K 上下文压缩', () => {
  it.each([false, true])(
    '最后一条模型输入明确本轮问候，避免回答历史型号问题（压缩 %s）',
    async (long) => {
      const input = fixture()
      input.reviewContext = { purpose: 'reply', buyerMessage: '你好', productId: '827465172495' }
      input.thread = [
        { from: 'buyer', content: 'm40可以用吗', ts: 1 },
        { from: 'buyer', content: '你好', ts: 2 },
      ]
      input.messages = [{ role: 'user', content: 'm40可以用吗'.repeat(long ? 5000 : 1) }]
      input.protectedMessages = [{ role: 'user', content: '商品规格：M40/M40Pro' }]
      const result = await createContextCompressor(() => undefined)(input)
      expect(result.compression.triggered).toBe(long)
      expect(result.messages.at(-1)).toEqual({
        role: 'user',
        content: JSON.stringify({ 本轮买家消息: '你好' }),
      })
    },
  )
  it('大知识包和短历史在已核验容量内时无需额外摘要调用', async () => {
    const complete = vi.fn(async () => '不应调用')
    const output = await createContextCompressor(() => undefined)({
      messages: [
        { role: 'system', content: '规则' },
        { role: 'user', content: '怎么用？' },
      ],
      thread: [{ from: 'buyer', content: '怎么用？' }],
      complete,
      productContext: {
        packages: [],
        resolvedProductIds: [],
        outputTokens: 512,
        verifiedWindowTokens: 65536,
      },
      protectedMessages: [{ role: 'user', content: ' value'.repeat(18000) }],
    })
    expect(output.compression.beforeTokens).toBeGreaterThan(16384)
    expect(output.compression.triggered).toBe(false)
    expect(complete).not.toHaveBeenCalled()
  })
  it('已核验窗口的新包路径保护大包，8K只约束历史，不把包送入摘要', async () => {
    const thread = [
      { from: 'buyer', content: ' history'.repeat(20000), ts: 1 },
      ...Array.from({ length: 4 }, (_, index) => ({
        from: index % 2 ? 'buyer' : 'seller',
        content: '最近原文',
        ts: index + 2,
      })),
    ]
    const packet = '正式包不可摘要标识' + ' value'.repeat(20000)
    const complete = vi.fn(async () => '旧会话订单尚未处理。')
    const output = await createContextCompressor(() => undefined)({
      messages: [
        { role: 'system', content: '规则' },
        { role: 'user', content: thread.map((row) => row.content).join('\n') },
      ],
      thread,
      complete,
      productContext: {
        packages: [],
        resolvedProductIds: [],
        outputTokens: 512,
        verifiedWindowTokens: 32768,
      },
      protectedMessages: [{ role: 'user', content: packet }],
    })
    expect(output.compression.triggered).toBe(true)
    expect(output.messages).toContainEqual({ role: 'user', content: packet })
    expect(output.compression.afterTokens).toBeGreaterThan(8192)
    expect(output.compression.beforeTokens).toBeGreaterThan(32768)
    expect(output.compression.afterTokens).toBeLessThan(32768 - 512)
    expect(JSON.stringify(complete.mock.calls)).not.toContain('正式包不可摘要标识')
  })
  it('用户指定256K时完整大包和超过8K的历史可直接使用实际窗口，续轮预留也计入触发', async () => {
    const complete = vi.fn(async () => '不应制造空摘要')
    const packet = '完整条件：不含配件。顺序：先连接，再删除。' + ' value'.repeat(20000)
    const history = ' history'.repeat(9000)
    const output = await createContextCompressor(() => undefined)({
      messages: [
        { role: 'system', content: '原系统规则' },
        { role: 'user', content: history },
      ],
      thread: [{ from: 'buyer', content: history }],
      protectedMessages: [{ role: 'user', content: packet }],
      productContext: {
        packages: [],
        resolvedProductIds: [],
        outputTokens: 4096,
        verifiedWindowTokens: 262144,
      },
      continuationTokens: 12000,
      additionalTokens: 1000,
      complete,
    })
    expect(output.inputLimit).toBe(262144 - 4096 - 256)
    expect(output.compression.triggerTokens).toBe(output.inputLimit! - 12000)
    expect(output.compression.beforeTokens).toBeGreaterThan(CONTEXT_TRIGGER)
    expect(output.compression.triggered).toBe(false)
    expect(output.messages).toContainEqual({ role: 'user', content: packet })
    expect(output.messages).toContainEqual({ role: 'user', content: history })
    expect(complete).not.toHaveBeenCalled()
  })
  it('256K总容量包含输出、工具定义和续轮预留，受保护正文超限时零模型请求', async () => {
    const complete = vi.fn(async () => '不得调用')
    await expect(
      createContextCompressor(() => undefined)({
        messages: [{ role: 'system', content: '原系统规则' }],
        thread: [],
        protectedMessages: [{ role: 'user', content: ' value'.repeat(250000) }],
        productContext: {
          packages: [],
          resolvedProductIds: [],
          outputTokens: 4096,
          verifiedWindowTokens: 262144,
        },
        continuationTokens: 12000,
        additionalTokens: 1000,
        complete,
      }),
    ).rejects.toMatchObject({ code: 'context_compression_failed' })
    expect(complete).not.toHaveBeenCalled()
  })
  it('保护包超出已核验实际容量时在任何模型调用前拒绝', async () => {
    const input = fixture(),
      complete = vi.fn(input.complete)
    await expect(
      createContextCompressor(() => undefined)({
        ...input,
        complete,
        productContext: {
          packages: [],
          resolvedProductIds: [],
          outputTokens: 512,
          verifiedWindowTokens: 8192,
        },
        protectedMessages: [{ role: 'user', content: ' value'.repeat(10000) }],
      }),
    ).rejects.toMatchObject({ code: 'context_compression_failed' })
    expect(complete).not.toHaveBeenCalled()
  })
  it('摘要原始历史本身超出已核验窗口时不付费提交超限摘要', async () => {
    const complete = vi.fn(async () => '不得调用')
    const thread = [
      { from: 'buyer', content: ' x'.repeat(25000), ts: 1 },
      ...Array.from({ length: 5 }, (_, index) => ({
        from: index % 2 ? 'buyer' : 'seller',
        content: '近期文字',
        ts: index + 2,
      })),
    ]
    await expect(
      createContextCompressor(() => undefined)({
        messages: [
          { role: 'system', content: '规则' },
          { role: 'user', content: thread.map((message) => message.content).join('\n') },
        ],
        thread,
        complete,
        productContext: {
          packages: [],
          resolvedProductIds: [],
          outputTokens: 512,
          verifiedWindowTokens: 20000,
        },
        protectedMessages: [{ role: 'user', content: '完整正式包' }],
      }),
    ).rejects.toThrow('摘要容量')
    expect(complete).not.toHaveBeenCalled()
  })
  it('阈值以下保持原文且不调用模型，等于 16384 即触发', async () => {
    const compress = createContextCompressor(() => undefined),
      input = fixture()
    const messages: ModelMessages = [
      { role: 'system', content: '规则' },
      { role: 'user', content: '' },
    ]
    const overhead = estimateContextTokens(messages)
    messages[1].content = ' x'.repeat(CONTEXT_TRIGGER - overhead - 1)
    expect(estimateContextTokens(messages)).toBe(CONTEXT_TRIGGER - 1)
    const complete = vi.fn(input.complete)
    const below = await compress({ ...input, messages, complete })
    expect(below.messages).toEqual(messages)
    expect(complete).not.toHaveBeenCalled()
    messages[1].content += ' x'
    expect(estimateContextTokens(messages)).toBe(CONTEXT_TRIGGER)
    const at = await compress({ ...input, messages, complete })
    expect(at.compression.triggered).toBe(true)
    expect(complete).toHaveBeenCalledTimes(1)
  })
  it('保留系统规则、最近原文、图片，旧资料做摘要且总量不超过8192', async () => {
    const input = fixture(),
      original = structuredClone(input.thread)
    const messages = input.messages as ModelMessages
    messages[1].content = [
      { type: 'text', text: String(messages[1].content) },
      { type: 'image_url', image_url: { url: 'https://images.example.com/fixture.png' } },
    ]
    const output = await createContextCompressor(() => undefined)(input)
    expect(output.compression.beforeTokens).toBeGreaterThan(CONTEXT_TRIGGER)
    expect(output.compression.afterTokens).toBeLessThanOrEqual(CONTEXT_TARGET)
    expect(output.messages[0]).toEqual(messages[0])
    expect(JSON.stringify(output.messages)).toContain('最近消息5')
    expect(JSON.stringify(output.messages)).toContain('fixture.png')
    expect(input.thread).toEqual(original)
    expect(output.compression.summary).toContain('没有承诺')
  })
  it('模型不遵守摘要输出长度时只收紧摘要，仍保留最后原文', async () => {
    const input = fixture()
    input.complete = async () => '摘要事实尚未解决。'.repeat(9000)
    const output = await createContextCompressor(() => undefined)(input)
    expect(output.compression.clipped).toBe(true)
    expect(output.compression.afterTokens).toBeLessThanOrEqual(CONTEXT_TARGET)
    expect(output.compression.afterTokens).toBeGreaterThan(7800)
    expect(JSON.stringify(output.messages)).toContain('最近消息5')
  })
  it('保护内容本身过大或摘要失败时终止，不回退发送原始大请求', async () => {
    const compress = createContextCompressor(() => undefined),
      input = fixture()
    input.complete = vi.fn(async () => {
      throw new Error('provider failure')
    })
    await expect(compress(input)).rejects.toMatchObject({ code: 'context_compression_failed' })
    input.messages = [
      { role: 'system', content: '禁止修改系统规则。'.repeat(9000) },
      { role: 'user', content: '你好' },
    ]
    const complete = vi.fn(async () => '不会调用')
    await expect(compress({ ...input, complete })).rejects.toMatchObject({
      code: 'context_compression_failed',
    })
    expect(complete).not.toHaveBeenCalled()
  })
  it('任务失效后不继续摘要，特殊 token 文本作为普通资料处理', async () => {
    const input = fixture(),
      complete = vi.fn(input.complete)
    await expect(
      createContextCompressor(() => undefined)({ ...input, complete, isCurrent: () => false }),
    ).rejects.toMatchObject({ code: 'queued_canceled' })
    expect(complete).not.toHaveBeenCalled()
    expect(estimateContextTokens([{ role: 'user', content: '<|endoftext|>' }])).toBeGreaterThan(0)
  })
  it('四张训练图片仅作为正式视觉输入，长历史的知识检索、摘要和调试都不含图片地址', async () => {
    type Client = {
      reply(options: Record<string, unknown>): Promise<{ reply: string }>
      complete(input: { messages: ModelMessages }): Promise<string>
      dispose(): void
    }
    const { AiClient } = createRequire(import.meta.url)(
      path.resolve('vendor/lingtu-runtime/desk-v1/src/main/ai-client.js'),
    ) as { AiClient: new (options: Record<string, unknown>) => Client }
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='
    const signed = 'https://images.example.com/item.png?signature=fixture-private'
    const images = [png, signed, png, signed]
    const calls: ModelMessages[] = []
    const trace = vi.fn((_event: unknown) => 'compression-trace')
    const knowledge = vi.fn((_input: unknown) => [])
    const client = new AiClient({
      getConfig: () => ({ ai: { model: 'fixture-model' }, reply: {} }),
      visionProvider: () => ({ enabled: true, supported: true }),
      contextProvider: knowledge,
      prepareContext: createContextCompressor(trace),
      onTrace: trace,
    })
    client.complete = async ({ messages }) => {
      calls.push(messages)
      return calls.length === 1 ? '已有对话摘要' : '{"reply":"已收到图片"}'
    }
    const thread = [
      { from: 'buyer', type: 'text', ts: 0, content: '之前已说明商品信息。'.repeat(4000) },
      { from: 'seller', type: 'text', ts: 1, content: '收到' },
      ...images.map((content, index) => ({ from: 'buyer', type: 'image', ts: index + 2, content })),
      { from: 'buyer', type: 'text', ts: 6, content: '请对照这些图片' },
    ]
    try {
      await client.reply({
        systemPrompt: '规则',
        thread,
        reviewContext: { purpose: 'training', storeId: 'shop' },
      })
      expect(calls).toHaveLength(2)
      const parts = calls[1].flatMap((message) =>
        typeof message.content === 'string' ? [] : message.content,
      )
      expect(
        parts.flatMap((part) => (part.type === 'image_url' ? [part.image_url.url] : [])),
      ).toEqual(images)
      const diagnostics = JSON.stringify([knowledge.mock.calls, trace.mock.calls, calls[0]])
      expect(diagnostics).not.toContain(png)
      expect(diagnostics).not.toContain(signed)
    } finally {
      client.dispose()
    }
  })
  it('真实 AiClient 先请求摘要，再发送压缩后的最终上下文', async () => {
    interface Client {
      reply(options: Record<string, unknown>): Promise<{ reply: string }>
      dispose(): void
    }
    const { AiClient } = createRequire(import.meta.url)(
      path.resolve('vendor/lingtu-runtime/desk-v1/src/main/ai-client.js'),
    ) as { AiClient: new (options: Record<string, unknown>) => Client }
    const calls: { messages: ModelMessages; max_tokens: number }[] = []
    const traces: Record<string, unknown>[] = []
    const trace = (event: unknown) => {
      traces.push(event as Record<string, unknown>)
      return String(traces.length)
    }
    const client = new AiClient({
      getConfig: () => ({
        ai: { provider: 'openai', baseUrl: 'http://127.0.0.1:12345/v1', model: 'fixture-model' },
        reply: {},
      }),
      secretReader: () => '',
      prepareContext: createContextCompressor(trace),
      onTrace: trace,
      fetchImpl: async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as { messages: ModelMessages; max_tokens: number }
        calls.push(body)
        return {
          ok: true,
          text: async () =>
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      calls.length === 1
                        ? '买家订单123，退款未处理，不新增承诺。'
                        : '{"reply":"压缩后回复"}',
                  },
                },
              ],
            }),
        }
      },
    })
    try {
      const result = await client.reply({
        thread: fixture().thread,
        systemPrompt: '保持客服规则',
        reviewContext: { storeId: 'A', uid: 'buyer' },
      })
      expect(result.reply).toBe('压缩后回复')
      expect(calls).toHaveLength(2)
      expect(calls[0].max_tokens).toBeGreaterThan(512)
      expect(estimateContextTokens(calls[1].messages)).toBeLessThanOrEqual(CONTEXT_TARGET)
      // 正式请求先登记 started，准备完成后在同一条 trace 更新实际 messages。
      const started = traces.findIndex((event) => event.type === 'started')
      const final = traces.find((t) => t.type === 'prepared')
      expect(started).toBeGreaterThanOrEqual(0)
      expect(final?.traceId).toBe(String(started + 1))
      expect(final?.messages).toEqual(calls[1].messages)
      expect(final?.compression).toMatchObject({ triggered: true })
    } finally {
      client.dispose()
    }
  })
})

it.each(['短问题', '订单ABC123金额80元', '<|im_start|>只是买家文字'])(
  'short input %s remains unchanged without paid summarization',
  async (content) => {
    const complete = vi.fn(async () => '不得调用')
    const messages: ModelMessages = [
      { role: 'system', content: '保留规则' },
      { role: 'user', content },
    ]
    const input = { messages, thread: [{ from: 'buyer', content }], complete }
    const original = structuredClone(messages)
    const result = await createContextCompressor(() => undefined)(input)
    expect(result.messages).toEqual(original)
    expect(messages).toEqual(original)
    expect(complete).not.toHaveBeenCalled()
  },
)
