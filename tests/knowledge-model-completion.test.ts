// @vitest-environment node
import { createRequire } from 'node:module'
import { createServer, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { snapshotSchema } from '../src/shared/contracts/backend'
import type { KnowledgeModelPort } from '../electron/knowledge-runtime'
import type { ModelMessages } from '../electron/context-compression'
import { localKnowledgeThinking } from '../electron/product-reply'
import { createKnowledgeModelCompletion } from '../electron/runtime/knowledge-model-completion'
import { createKnowledgeModelFetch } from '../electron/knowledge/wait-response-fetch'

interface TestBackend {
  snapshot(): Record<string, unknown>
  dispose(): void
}
const { createBackend } = createRequire(import.meta.url)(
  resolve('vendor/lingtu-runtime/electron/backend.cjs'),
) as {
  createBackend(options: Record<string, unknown>): TestBackend
}
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** 使用随机回环端口和临时账号，让真实backend完成器经过实际HTTP；不访问用户配置或密钥。 */
async function fixture(
  options: {
    model?: string
    mode?: 'local' | 'managed'
    respond?: boolean
    reasoningTokens?: number
  } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'lingtu-knowledge-completion-'))
  cleanups.push(() => {
    if (dirname(directory) !== tmpdir() || !directory.includes('lingtu-knowledge-completion-'))
      throw Error('隔离测试目录不符合预期')
    rmSync(directory, { recursive: true, force: true })
  })
  const bodies: Record<string, unknown>[] = []
  const privateHeaderLeaks: string[][] = []
  const responses: ServerResponse[] = []
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request)
      text += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
    bodies.push(JSON.parse(text) as Record<string, unknown>)
    privateHeaderLeaks.push(
      Object.keys(request.headers).filter((name) =>
        /waitforresponse|snapshot|thinking/i.test(name),
      ),
    )
    responses.push(response)
    if (options.respond === false) return
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: '{"facts":[]}' } }],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 9,
          total_tokens: 21,
          ...(options.reasoningTokens === undefined
            ? {}
            : { completion_tokens_details: { reasoning_tokens: options.reasoningTokens } }),
        },
      }),
    )
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        for (const response of responses) response.destroy()
        server.closeAllConnections()
        server.close(() => done())
      }),
  )
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('回环测试未分配端口')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const model = options.model ?? 'deepseek-v4.1-flash'
  writeFileSync(
    join(directory, 'config.json'),
    JSON.stringify({
      version: 1,
      ai: { provider: 'openai', baseUrl, model, timeoutMs: 1000, maxTokens: 512 },
    }),
  )
  const nativeFetch = createKnowledgeModelFetch()
  const transport: { waitForResponse: boolean; body: string }[] = []
  const fetchImpl: typeof fetch = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    // 夹具意外改了端点时在网络提交前拒绝，不能误连真8788或外部模型。
    if (url.origin !== new URL(baseUrl).origin) throw Error('禁止连接隔离回环之外的端点')
    transport.push({
      waitForResponse: Boolean(
        (init as RequestInit & { waitForResponse?: boolean })?.waitForResponse,
      ),
      body: typeof init?.body === 'string' ? init.body : '',
    })
    return nativeFetch(input, init)
  }
  const managedPayloads: Record<string, unknown>[] = []
  let port: Pick<KnowledgeModelPort, 'complete'> | undefined
  const mode = options.mode ?? 'local'
  const backend = createBackend({
    dataDir: directory,
    modelMode: mode,
    fetchImpl,
    onKnowledgeModel(value: Pick<KnowledgeModelPort, 'complete'>) {
      port = value
    },
    managedChat: async (payload: Record<string, unknown>) => {
      managedPayloads.push(payload)
      return { choices: [{ message: { content: '{"facts":[]}' } }] }
    },
  })
  cleanups.push(() => backend.dispose())
  if (!port) throw Error('真实backend没有注册知识完成器')
  const snapshot = vi.fn(() => ({
    ...backend.snapshot(),
    privateSnapshotMarker: 'DO_NOT_TRANSMIT',
  }))
  // 除真实HTTP正文外也检查适配器边界，不能仅依赖vendor恰好忽略未知字段来防泄漏。
  const forwarded = vi.fn(port.complete)
  const complete = createKnowledgeModelCompletion({
    complete: forwarded,
    mode: () => mode,
    snapshot,
  })
  return {
    backend,
    port,
    complete,
    snapshot,
    bodies,
    transport,
    privateHeaderLeaks,
    managedPayloads,
    forwarded,
  }
}

describe('主进程知识完成器的真实backend传输', () => {
  it('复现公开快照剥provider导致漏发，再验证原始backend快照修复实际HTTP正文', async () => {
    const f = await fixture()
    const publicSnapshot = snapshotSchema.parse({
      ...f.backend.snapshot(),
      workspaceId: 'isolated',
    })
    expect(publicSnapshot.config.ai).not.toHaveProperty('provider')
    expect((f.backend.snapshot().config as { ai: { provider: string } }).ai.provider).toBe('openai')
    const messages: ModelMessages = [
      { role: 'system', content: '所有条件与否定完整保留' },
      { role: 'user', content: '单支/两支按SKU区分，不支持其他品牌门锁。' },
    ]
    const metadata = vi.fn()
    const input: Parameters<KnowledgeModelPort['complete']>[0] = {
      messages,
      purpose: 'learning',
      maxTokens: 8192,
      timeoutMs: 0,
      onCompletionMetadata: metadata,
    }
    // 旧装配确实会把undefined传至真实AiClient；不能只用策略函数的返回值代替传输证据。
    await f.port.complete({
      ...input,
      thinking: localKnowledgeThinking(publicSnapshot.config.ai, input.purpose),
    })
    expect(f.bodies[0]).not.toHaveProperty('thinking')
    expect(await f.complete(input)).toBe('{"facts":[]}')
    expect(f.bodies[1]).toEqual({
      model: 'deepseek-v4.1-flash',
      messages,
      temperature: 0.4,
      max_tokens: 8192,
      stream: false,
      thinking: { type: 'disabled' },
    })
    expect(f.transport.map((request) => request.waitForResponse)).toEqual([true, true])
    expect(f.privateHeaderLeaks).toEqual([[], []])
    expect(metadata).toHaveBeenLastCalledWith({
      finishReason: 'stop',
      usage: { inputTokens: 12, outputTokens: 9, totalTokens: 21 },
      response: { contentChars: 12, reasoningChars: 0 },
    })
    // 端点认证仍由原主进程管理；私有快照、标记及header/key不能混入模型JSON。
    expect(f.transport[1]!.body).not.toMatch(
      /DO_NOT_TRANSMIT|snapshot|config|waitForResponse|authorization|Bearer|apiKey|local-no-key/,
    )
    expect(f.snapshot).toHaveBeenCalledTimes(1)
  })

  it('显式本机学习默认策略省略thinking并保留32K预算、等待模式和供应商思考用量', async () => {
    const f = await fixture({ reasoningTokens: 4 })
    const messages: ModelMessages = [{ role: 'user', content: '完整融合资料及条件，不得省略' }]
    const metadata = vi.fn()
    expect(
      await f.complete({
        messages,
        purpose: 'learning',
        maxTokens: 32768,
        timeoutMs: 0,
        localLearningThinking: 'provider-default',
        onCompletionMetadata: metadata,
      }),
    ).toBe('{"facts":[]}')
    expect(f.bodies).toEqual([
      {
        model: 'deepseek-v4.1-flash',
        messages,
        temperature: 0.4,
        max_tokens: 32768,
        stream: false,
      },
    ])
    expect(f.transport[0]!.waitForResponse).toBe(true)
    expect(f.forwarded.mock.calls[0]![0]).not.toHaveProperty('localLearningThinking')
    expect(f.forwarded.mock.calls[0]![0].thinking).toBeUndefined()
    expect(f.transport[0]!.body).not.toMatch(
      /localLearningThinking|provider-default|thinking|enabled|DO_NOT_TRANSMIT|snapshot/,
    )
    expect(f.privateHeaderLeaks).toEqual([[]])
    expect(f.snapshot).not.toHaveBeenCalled()
    expect(metadata).toHaveBeenLastCalledWith({
      finishReason: 'stop',
      usage: { inputTokens: 12, outputTokens: 9, totalTokens: 21, reasoningTokens: 4 },
      response: { contentChars: 12, reasoningChars: 0 },
    })
  })

  it('整理任务显式档位写入reasoning_effort，关闭沿用禁思考协议', async () => {
    const f = await fixture()
    const messages: ModelMessages = [{ role: 'user', content: '整理请求思考档位' }]
    const input = {
      messages,
      purpose: 'learning' as const,
      maxTokens: 16384,
      timeoutMs: 0,
    }
    await f.complete({ ...input, reasoningEffort: 'high' })
    await f.complete({ ...input, reasoningEffort: 'max' })
    await f.complete({ ...input, reasoningEffort: 'off' })
    expect(f.bodies[0]).toMatchObject({ reasoning_effort: 'high' })
    expect(f.bodies[0]).not.toHaveProperty('thinking')
    expect(f.bodies[1]).toMatchObject({ reasoning_effort: 'max' })
    expect(f.bodies[2]).toMatchObject({ thinking: { type: 'disabled' } })
    expect(f.bodies[2]).not.toHaveProperty('reasoning_effort')
    expect(f.forwarded.mock.calls.map(([value]) => value.reasoningEffort)).toEqual([
      'high',
      'max',
      undefined,
    ])
  })

  it('托管模式剥除整理思考档位，不把宿主策略透传', async () => {
    const forwarded = vi.fn<KnowledgeModelPort['complete']>(async () => '{}')
    const complete = createKnowledgeModelCompletion({
      complete: forwarded,
      mode: () => 'managed',
      snapshot: () => ({}),
    })
    await complete({
      messages: [{ role: 'user', content: '托管整理不发送宿主档位' }],
      purpose: 'learning',
      reasoningEffort: 'high',
      localLearningThinking: 'provider-default',
    })
    expect(forwarded.mock.calls[0]![0]).not.toHaveProperty('reasoningEffort')
    expect(forwarded.mock.calls[0]![0]).not.toHaveProperty('localLearningThinking')
    expect(forwarded.mock.calls[0]![0]).not.toHaveProperty('thinking')
  })

  it('未显式选择策略的大预算学习仍沿用禁思考协议', async () => {
    const f = await fixture()
    await f.complete({
      messages: [{ role: 'user', content: '合成旧协议大预算学习' }],
      purpose: 'learning',
      maxTokens: 32768,
      timeoutMs: 0,
    })
    expect(f.bodies[0]!.thinking).toEqual({ type: 'disabled' })
    expect(f.bodies[0]!.max_tokens).toBe(32768)
    expect(f.forwarded.mock.calls[0]![0]).not.toHaveProperty('localLearningThinking')
  })

  it.each(['reply' as const, undefined])(
    '内部默认策略不改变普通用途且在端口前剥除：%s',
    async (purpose) => {
      const f = await fixture()
      const messages: ModelMessages = [{ role: 'user', content: '普通用途不采用学习策略' }]
      await f.complete({
        messages,
        purpose,
        maxTokens: 32768,
        timeoutMs: 1000,
        localLearningThinking: 'provider-default',
      })
      expect(f.bodies[0]).toEqual({
        model: 'deepseek-v4.1-flash',
        messages,
        temperature: 0.4,
        max_tokens: 32768,
        stream: false,
      })
      expect(f.forwarded.mock.calls[0]![0]).not.toHaveProperty('localLearningThinking')
      expect(f.snapshot).toHaveBeenCalledTimes(1)
      expect(f.transport[0]!.waitForResponse).toBe(false)
    },
  )

  it.each([
    { purpose: 'reply' as const, model: 'deepseek-v4.1-flash' },
    { purpose: undefined, model: 'deepseek-v4.1-flash' },
    { purpose: 'learning' as const, model: 'unknown-compatible-model' },
  ])('普通用途或未知模型不擅自改变协议：$purpose / $model', async ({ purpose, model }) => {
    const f = await fixture({ model })
    const messages: ModelMessages = [{ role: 'user', content: '独立回环问题' }]
    await f.complete({ messages, purpose, maxTokens: 333, timeoutMs: 1000 })
    expect(f.bodies[0]).toEqual({
      model,
      messages,
      temperature: 0.4,
      max_tokens: 333,
      stream: false,
    })
    expect(f.transport[0]!.waitForResponse).toBe(false)
  })

  it('托管端口不读取本机私有配置，不添加thinking或等待传输标记', async () => {
    const f = await fixture({ mode: 'managed' })
    const messages: ModelMessages = [{ role: 'user', content: '托管合成资料' }]
    await f.complete({
      messages,
      purpose: 'learning',
      policyVersion: 3,
      learningSource: 'pdd_detail_text',
      maxTokens: 8192,
      timeoutMs: 0,
      localLearningThinking: 'provider-default',
    })
    expect(f.managedPayloads).toEqual([
      {
        client_request_id: expect.any(String),
        messages,
        purpose: 'learning',
        policy_version: 3,
        learning_source: 'pdd_detail_text',
      },
    ])
    expect(f.snapshot).not.toHaveBeenCalled()
    expect(f.forwarded.mock.calls[0]![0]).not.toHaveProperty('localLearningThinking')
    expect(f.bodies).toHaveLength(0)
    expect(f.transport).toHaveLength(0)
  })

  it('普通完成请求仍会在明确超时后终止，不采用无限等待或自动重发', async () => {
    const f = await fixture({ respond: false })
    await expect(
      f.complete({
        messages: [{ role: 'user', content: '合成超时检查' }],
        purpose: 'reply',
        timeoutMs: 150,
      }),
    ).rejects.toThrow('llm_timeout')
    expect(f.transport).toHaveLength(1)
    expect(f.transport[0]!.waitForResponse).toBe(false)
    expect(f.bodies[0]).not.toHaveProperty('thinking')
  })
})
