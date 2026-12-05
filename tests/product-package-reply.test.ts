// @vitest-environment node
import {
  disposeKnowledgeResources,
  createKnowledgeTestDirectory,
} from './helpers/knowledge-harness'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { rmSync } from 'node:fs'

import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge'
import { createKnowledgeRuntime } from '../electron/knowledge-runtime'
import { createKnowledgeCompatibilityPorts } from '../electron/knowledge-compatibility'
import { productKnowledgeHash } from '../electron/knowledge/product-pack'
import { createProductReply } from '../electron/product-reply'
import {
  createContextCompressor,
  estimateContextTokens,
  type CompressionInput,
} from '../electron/context-compression'
import type { ProductKnowledgePackage } from '../src/shared/contracts/product-knowledge'
import type { KnowledgeCompletionMetadata } from '../electron/knowledge-runtime'

interface TestClient {
  reply(input: Record<string, unknown>): Promise<{ reply: string; handoff: boolean }>
  complete(input: Record<string, unknown>): Promise<string>
  dispose(): void
  productReply?: ReturnType<typeof createProductReply>
  resolveProductContext?: ReturnType<typeof createKnowledgeRuntime>['resolveProductContext']
}
const { AiClient } = createRequire(import.meta.url)(
  resolve('vendor/lingtu-runtime/desk-v1/src/main/ai-client.js'),
) as {
  AiClient: new (options: Record<string, unknown>) => TestClient
}
const cleanups: (() => void)[] = []
afterEach(() => {
  disposeKnowledgeResources(cleanups)
})

/** 真实回环HTTP验证最终传输正文，不读取用户Key或连接任何外部模型。 */
async function completionHttpFixture(model: string, payload: unknown) {
  const bodies: Array<Record<string, unknown>> = []
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request)
      text += Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk)
    bodies.push(JSON.parse(text) as Record<string, unknown>)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(payload))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('回环夹具未取得端口')
  const client = new AiClient({
    getConfig: () => ({
      ai: {
        provider: 'openai',
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        model,
        maxTokens: 512,
      },
    }),
    secretReader: () => '',
  })
  cleanups.push(() => client.dispose())
  return { client, bodies }
}

describe('知识完成器的显式非思考传输', () => {
  it('显式0持续等待并只向主进程fetch传私有标记，不把60秒当截止', async () => {
    vi.useFakeTimers()
    let captured: { signal: AbortSignal; waitForResponse?: boolean; body: string } | undefined
    let release!: (value: { ok: boolean; text(): Promise<string> }) => void
    const client = new AiClient({
      getConfig: () => ({ ai: { baseUrl: 'http://127.0.0.1:12345/v1', timeoutMs: 10 } }),
      secretReader: () => '',
      fetchImpl: (_url: string, init: NonNullable<typeof captured>) => {
        captured = init
        return new Promise((resolve) => {
          release = resolve
        })
      },
    })
    try {
      const result = client.complete({
        messages: [{ role: 'user', content: '学习' }],
        timeoutMs: 0,
      })
      await vi.advanceTimersByTimeAsync(120000)
      expect(captured?.signal.aborted).toBe(false)
      expect(captured?.waitForResponse).toBe(true)
      expect(JSON.parse(captured!.body)).not.toHaveProperty('waitForResponse')
      release({
        ok: true,
        text: async () => JSON.stringify({ choices: [{ message: { content: '{}' } }] }),
      })
      expect(await result).toBe('{}')
    } finally {
      client.dispose()
      vi.useRealTimers()
    }
  })
  it.each([false, true])(
    '无截止请求保留外部取消、普通请求保留正数超时（外部取消=%s）',
    async (external) => {
      vi.useFakeTimers()
      const controller = new AbortController()
      let captured: { signal: AbortSignal; waitForResponse?: boolean } | undefined
      const client = new AiClient({
        getConfig: () => ({ ai: { baseUrl: 'http://127.0.0.1:12345/v1', timeoutMs: 50 } }),
        secretReader: () => '',
        fetchImpl: (_url: string, init: NonNullable<typeof captured>) => {
          captured = init
          return new Promise((_resolve, reject) =>
            init.signal.addEventListener(
              'abort',
              () => reject(new DOMException('取消', 'AbortError')),
              { once: true },
            ),
          )
        },
      })
      try {
        const result = client.complete({
          messages: [{ role: 'user', content: '学习' }],
          signal: controller.signal,
          ...(external ? { timeoutMs: 0 } : {}),
        })
        const rejected = expect(result).rejects.toThrow(external ? 'canceled' : 'llm_timeout')
        if (external) controller.abort()
        else await vi.advanceTimersByTimeAsync(51)
        await rejected
        expect(captured?.signal.aborted).toBe(true)
        expect(captured?.waitForResponse).toBe(external ? true : undefined)
      } finally {
        client.dispose()
        vi.useRealTimers()
      }
    },
  )
  it('完整HTTP的非法JSON携带安全已收到标记，连接中断没有该证据', async () => {
    const client = new AiClient({
      getConfig: () => ({ ai: { baseUrl: 'http://127.0.0.1:12345/v1' } }),
      secretReader: () => '',
      fetchImpl: async () => ({ ok: true, text: async () => '不是JSON，不应进入错误元数据' }),
    })
    cleanups.push(() => client.dispose())
    await expect(client.complete({ messages: [] })).rejects.toMatchObject({
      message: 'ai_bad_json',
      code: 'ai_bad_json',
      responseReceived: true,
    })
    const network = new AiClient({
      getConfig: () => ({ ai: { baseUrl: 'http://127.0.0.1:12345/v1' } }),
      secretReader: () => '',
      fetchImpl: async () => {
        throw Error('ECONNRESET')
      },
    })
    cleanups.push(() => network.dispose())
    let failure: unknown
    try {
      await network.complete({ messages: [] })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toHaveProperty('responseReceived')
  })
  it('同名代理模型仅在显式标记时携带禁思考选项，JSON字符串接口不变', async () => {
    const f = await completionHttpFixture('deepseek-v4.1-flash', {
      choices: [{ finish_reason: 'stop', message: { content: '{"facts":[]}' } }],
    })
    const result = await f.client.complete({
      messages: [{ role: 'user', content: '图片学习' }],
      purpose: 'learning',
      maxTokens: 4096,
      timeoutMs: 60000,
      thinking: { type: 'disabled' },
    })
    expect(result).toBe('{"facts":[]}')
    expect(f.bodies).toHaveLength(1)
    expect(f.bodies[0]).toMatchObject({
      model: 'deepseek-v4.1-flash',
      max_tokens: 4096,
      thinking: { type: 'disabled' },
    })
    expect(f.bodies[0]).not.toHaveProperty('purpose')
    expect(f.bodies[0]).not.toHaveProperty('response_format')
  })
  it.each(['deepseek-v4.1-flash', 'other-compatible-model'])(
    '未标记的%s普通请求保持原wire，不根据模型名添加选项',
    async (model) => {
      const f = await completionHttpFixture(model, {
        choices: [{ finish_reason: 'stop', message: { content: '普通正文' } }],
      })
      expect(await f.client.complete({ messages: [{ role: 'user', content: '普通调用' }] })).toBe(
        '普通正文',
      )
      expect(f.bodies).toHaveLength(1)
      expect(f.bodies[0]).not.toHaveProperty('thinking')
      expect(f.bodies[0]).not.toHaveProperty('response_format')
    },
  )
  it('只含推理的length响应先回调真实元数据，再拒绝空正文且不自动重试', async () => {
    const f = await completionHttpFixture('deepseek-v4.1-flash', {
      choices: [
        {
          finish_reason: 'length',
          message: { content: null, reasoning_content: '这只是推理，不是商品JSON正文' },
        },
      ],
      usage: {
        prompt_tokens: 781,
        completion_tokens: 4096,
        total_tokens: 4877,
        completion_tokens_details: { reasoning_tokens: 4096 },
      },
    })
    const events: string[] = []
    const onCompletionMetadata = vi.fn((_value: KnowledgeCompletionMetadata) => {
      events.push('metadata')
    })
    const result = f.client
      .complete({
        messages: [{ role: 'user', content: '图片学习' }],
        thinking: { type: 'disabled' },
        onCompletionMetadata,
      })
      .catch((error: unknown) => {
        events.push('rejected')
        throw error
      })
    await expect(result).rejects.toThrow('ai_empty_content')
    expect(events).toEqual(['metadata', 'rejected'])
    expect(onCompletionMetadata).toHaveBeenCalledTimes(1)
    expect(onCompletionMetadata).toHaveBeenCalledWith({
      finishReason: 'length',
      usage: { inputTokens: 781, outputTokens: 4096, totalTokens: 4877, reasoningTokens: 4096 },
      response: { contentChars: 0, reasoningChars: '这只是推理，不是商品JSON正文'.length },
    })
    // 诊断必须能解释空正文，但不能泄露或采用推理文本作为商品知识。
    expect(JSON.stringify(onCompletionMetadata.mock.calls)).not.toContain('这只是推理')
    expect(f.bodies).toHaveLength(1)
  })
  it.each([-1, 1.5, 101, 5000, NaN, Infinity])(
    '供应商非法思考token数%s不冒充实际用量',
    async (reasoningTokens) => {
      const f = await completionHttpFixture('deepseek-v4.1-flash', {
        choices: [{ finish_reason: 'stop', message: { content: '{}' } }],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 100,
          completion_tokens_details: { reasoning_tokens: reasoningTokens },
        },
      })
      const onCompletionMetadata = vi.fn()
      expect(await f.client.complete({ messages: [], onCompletionMetadata })).toBe('{}')
      expect(onCompletionMetadata).toHaveBeenCalledWith({
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 100 },
        response: { contentChars: 2, reasoningChars: 0 },
      })
    },
  )
})

/** 临时仓储及回环模型夹具不读取用户资料，也不发送到平台。 */
function fixture(
  model = 'deepseek-flash',
  extra: 'none' | 'fact' | 'conflict' = 'none',
  productId = 'p100',
  capacity: { windowTokens: number; facts: string[] } | undefined = undefined,
) {
  const directory = createKnowledgeTestDirectory('product-package-reply-')
  const repo = createKnowledgeRepository({ directory, workspaceId: 'package-reply' })
  cleanups.push(() => {
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  })
  const canonical = repo.saveCanonical({ title: '测试螺丝' })
  const binding = repo.bindProduct({
    canonicalId: canonical.id,
    storeId: 's',
    productId,
    title: canonical.title,
  })
  const source = repo.saveSource({
    kind: 'platform',
    bindingId: binding.id,
    storeId: 's',
    label: '商品参数',
    text: '长度 12 mm',
  })
  const content: ProductKnowledgePackage = {
    schemaVersion: 1,
    title: '测试螺丝',
    coveredSkuIds: [],
    unknowns: [],
    conflicts: [],
    inputs: [
      {
        id: 'i1',
        text: source.text,
        kind: 'static',
        skuIds: [],
        protected: false,
        anchors: ['12', 'mm'],
        evidence: [
          {
            kind: 'source',
            sourceId: source.id,
            revision: source.revision,
            path: [],
            fingerprint: productKnowledgeHash(source.text),
          },
        ],
      },
    ],
    sections: [
      {
        id: 'specs',
        title: '规格',
        facts: [
          {
            id: 'f1',
            text: '长度 12 mm',
            skuIds: [],
            inputFactIds: ['i1'],
            risk: 'normal',
            protected: false,
            conditions: [],
            exceptions: [],
            steps: [],
          },
        ],
      },
    ],
    coverage: [{ inputFactId: 'i1', disposition: 'used', factIds: ['f1'], reason: '' }],
  }
  if (extra !== 'none') {
    const stable = repo.saveSource({
      kind: 'platform',
      bindingId: binding.id,
      storeId: 's',
      label: '商品材质',
      text: '材质为不锈钢',
    })
    content.inputs.push({
      id: 'i2',
      text: stable.text,
      kind: 'static',
      skuIds: [],
      protected: false,
      anchors: [],
      evidence: [
        {
          kind: 'source',
          sourceId: stable.id,
          revision: stable.revision,
          path: [],
          fingerprint: productKnowledgeHash(stable.text),
        },
      ],
    })
    content.sections[0].facts.push({
      id: 'f2',
      text: stable.text,
      skuIds: [],
      inputFactIds: ['i2'],
      risk: 'normal',
      protected: false,
      conditions: [],
      exceptions: [],
      steps: [],
    })
    content.coverage.push({ inputFactId: 'i2', disposition: 'used', factIds: ['f2'], reason: '' })
    if (extra === 'conflict')
      content.conflicts.push({
        id: 'c1',
        scope: 'facts',
        factIds: ['f1'],
        sectionIds: [],
        skuIds: [],
        reason: '长度尚待人工核对',
      })
  }
  // 合成大包仍经过真实仓储的来源、覆盖、审核和确定性渲染，不拼装假的正式上下文。
  for (const [index, text] of (capacity?.facts ?? []).entries()) {
    const id = `capacity-${index}`
    const sourceText = `${text}\n仅限本商品，需保持条件全文\n不含配件，不适用于其他SKU\n先连接\n再删除`
    const source = repo.saveSource({
      kind: 'platform',
      bindingId: binding.id,
      storeId: 's',
      label: `隔离容量资料${index}`,
      text: sourceText,
    })
    content.inputs.push({
      id,
      text: sourceText,
      kind: 'static',
      skuIds: [],
      protected: false,
      anchors: [],
      evidence: [
        {
          kind: 'source',
          sourceId: source.id,
          revision: source.revision,
          path: [],
          fingerprint: productKnowledgeHash(source.text),
        },
      ],
    })
    content.sections[0].facts.push({
      id: `fact-${id}`,
      text,
      skuIds: [],
      inputFactIds: [id],
      risk: 'normal',
      protected: false,
      conditions: ['仅限本商品，需保持条件全文'],
      exceptions: ['不含配件，不适用于其他SKU'],
      steps: ['先连接', '再删除'],
    })
    content.coverage.push({
      inputFactId: id,
      disposition: 'used',
      factIds: [`fact-${id}`],
      reason: '',
    })
  }
  const draft = repo.productPacks.saveDraft({
    bindingId: binding.id,
    expectedRevision: 0,
    inputFingerprint: productKnowledgeHash(content.inputs),
    content,
    validation: {
      status: 'passed',
      strategy: 'quick',
      errors: [],
      independentChecks: 0,
      repairs: 0,
      imageRevisits: 0,
    },
  })
  repo.productPacks.publish(binding.id, draft.id, repo.productPacks.getState(binding.id).revision)
  const old = repo.saveDraft({
    scope: { kind: 'binding', bindingId: binding.id },
    question: '螺丝长度',
    answer: '旧问答长度 99 mm',
  })
  repo.publish({
    entryId: old.id,
    expectedDraftRevision: old.revision,
    expectedSourceRevisions: {},
  })
  let enabled = true
  const runtime = createKnowledgeRuntime({
    repository: repo,
    workspaceId: 'package-reply',
    assertActive() {},
    stores: () => [{ id: 's', storeName: '测试店', platform: 'pdd-web' }],
    changed() {},
    modelMode: () => 'local',
    packageReceptionEnabled: () => enabled,
  })
  cleanups.push(() => runtime.dispose())
  if (capacity) {
    const identity = JSON.stringify(['local', 'http://127.0.0.1:12345/v1', model])
    repo.saveSettings({
      verifiedModelWindows: [
        { modelIdentity: identity, contextWindowTokens: capacity.windowTokens, source: 'user' },
      ],
    })
    runtime.setModel({
      identity: () => identity,
      complete: async () => {
        throw Error('正式接待不应经过低层试问完成器')
      },
      vision: () => ({ supported: true, maxImages: 4, reason: '' }),
    })
  }
  const bodies: Array<{
    messages: unknown[]
    tools?: Array<{ function: { name: string } }>
    tool_choice?: string
  }> = []
  let responses: unknown[] = []
  // 每次回复必调 get_product_skus：夹具按协议自动补齐，脚本仍按旧轮次书写。
  const skuCompletion = {
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [
            {
              id: 'sku_catalog',
              type: 'function',
              function: { name: 'get_product_skus', arguments: '{}' },
            },
          ],
        },
      },
    ],
  }
  const askedSku = (body: (typeof bodies)[number]) =>
    body.messages.some(
      (row) =>
        typeof row === 'object' &&
        row !== null &&
        'role' in row &&
        row.role === 'assistant' &&
        JSON.stringify(row).includes('"get_product_skus"'),
    )
  const skuRound = (body: (typeof bodies)[number]) =>
    body.tool_choice === 'auto' &&
    Boolean(body.tools?.some((tool) => tool.function.name === 'get_product_skus'))
  const fetch = vi.fn(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as (typeof bodies)[number]
    bodies.push(body)
    const next = responses[0]
    const payload =
      typeof next === 'function' ? (next as (body: (typeof bodies)[number]) => unknown)(body) : next
    const scripted = payload as
      | { choices?: Array<{ message?: { tool_calls?: unknown[] } }> }
      | undefined
    const toolBatch = scripted?.choices?.[0]?.message?.tool_calls?.length
    if (skuRound(body) && !askedSku(body)) {
      if (!toolBatch)
        return {
          ok: true,
          text: async () => JSON.stringify(skuCompletion),
        }
      responses.shift()
      return {
        ok: true,
        text: async () =>
          JSON.stringify({
            ...scripted,
            choices: scripted.choices!.map((choice) => ({
              ...choice,
              message: {
                ...choice.message,
                tool_calls: [
                  skuCompletion.choices[0].message.tool_calls[0],
                  ...(choice.message!.tool_calls ?? []),
                ],
              },
            })),
          }),
      }
    }
    responses.shift()
    return {
      ok: true,
      text: async () =>
        JSON.stringify(
          payload ?? {
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    reply: '长度 12 mm',
                    outcome: 'reply',
                    references: [`package_${productId}`],
                  }),
                },
              },
            ],
          },
        ),
    }
  })
  const compressor = createContextCompressor(() => undefined)
  const client = new AiClient({
    getConfig: () => ({
      ai: { provider: 'openai', baseUrl: 'http://127.0.0.1:12345/v1', model, maxTokens: 512 },
      reply: {},
    }),
    secretReader: () => '',
    fetchImpl: fetch,
    visionProvider: () => ({ enabled: true, supported: true }),
    onTrace: (event: Record<string, unknown>) => {
      if (event.type === 'prepared') runtime.captureTrace('t', event.knowledge)
      return 't'
    },
    contextProvider: runtime.context,
    prepareContext: (input: CompressionInput) => compressor(runtime.preparePackageContext(input)),
  })
  cleanups.push(() => client.dispose())
  client.resolveProductContext = runtime.resolveProductContext
  const liveStock = vi.fn(async () => ({ quantity: 5, isOnSale: 1, checkedAt: Date.now() }))
  client.productReply = createProductReply({
    repository: repo,
    assertStore: runtime.assertStore,
    resolveSku: () => '',
    mode: () => 'local',
    managedSupported: () => false,
    managed: async () => {
      throw Error('not used')
    },
    bindManagedId: (_messages, id) => id,
    fingerprint: () => '',
    capture: runtime.captureProductTrace,
    trace() {},
    changed() {},
    stockSupported: () => true,
    packageReceptionEnabled: () => enabled,
    readLiveStock: liveStock,
  })
  const run = (question = `${productId} 怎么用`, image = false) =>
    client.reply({
      systemPrompt: '客服规则',
      thread: [
        {
          from: 'buyer',
          type: image ? 'image' : 'text',
          content: image ? 'https://images.example.com/screw.png' : question,
        },
      ],
      reviewContext: { purpose: 'reply', storeId: 's', uid: 'u', productId },
    })
  return {
    repo,
    runtime,
    source,
    binding,
    client,
    run,
    bodies,
    fetch,
    liveStock,
    setResponses: (value: unknown[]) => {
      responses = value
    },
    disable: () => {
      enabled = false
    },
  }
}

describe('正式商品包的首次请求与旧路径隔离', () => {
  it.each([false, true])(
    '用户配置256K时超过16K的正式包完整进入首轮和必要工具续轮（工具=%s）',
    async (withTool) => {
      const f = fixture('deepseek-flash', 'none', 'p100', {
        windowTokens: 262144,
        facts: Array.from(
          { length: 3 },
          (_, index) => `容量资料${index}：${' value'.repeat(12000)}`,
        ),
      })
      const projection = f.repo.productPacks.project(f.binding.id, '').compactText
      expect(estimateContextTokens([{ role: 'user', content: projection }])).toBeGreaterThan(16384)
      if (withTool)
        f.setResponses([
          {
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'capacity-detail',
                      type: 'function',
                      function: {
                        name: 'get_product_detail',
                        arguments: JSON.stringify({ product_code: 'p100', fields: ['fact'] }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        ])
      expect((await f.run()).reply).toContain('12 mm')
      // 实际传输正文逐轮包含相同完整投影，摘要请求没有混在计数里；非工具脚本也含一次SKU取数轮。
      expect(f.fetch).toHaveBeenCalledTimes(2)
      for (const body of f.bodies) {
        const messages = body.messages as Array<{ role: string; content: unknown }>
        expect(
          messages.some(
            (row) => typeof row.content === 'string' && row.content.includes(projection),
          ),
        ).toBe(true)
        expect(JSON.stringify(body.messages)).toContain('仅限本商品，需保持条件全文')
        expect(JSON.stringify(body.messages)).toContain('不含配件，不适用于其他SKU')
        expect(JSON.stringify(body.messages)).not.toContain('99 mm')
        // role=tool/assistant调用也按完整JSON计入保守预算，不将它们从续轮计量中省略。
        const tokens = estimateContextTokens(
          messages.map((row) => ({ role: 'user', content: JSON.stringify(row) })),
        )
        const tools = estimateContextTokens([{ role: 'user', content: JSON.stringify(body.tools) }])
        expect(tokens + tools + 512 + 256).toBeLessThan(262144)
      }
    },
  )
  it('256K正式包超窗时保留原包且零请求，不先生成空摘要或静默删除事实', async () => {
    const f = fixture('deepseek-flash', 'none', 'p100', {
      windowTokens: 262144,
      facts: Array.from(
        { length: 18 },
        (_, index) => `完整资料${index}：${' value'.repeat(15000)}`,
      ),
    })
    const before = f.repo.productPacks.project(f.binding.id, '').compactText
    expect(estimateContextTokens([{ role: 'user', content: before }])).toBeGreaterThan(262144)
    await expect(f.run()).rejects.toMatchObject({ code: 'context_compression_failed' })
    expect(f.fetch).not.toHaveBeenCalled()
    expect(f.repo.productPacks.project(f.binding.id, '').compactText).toBe(before)
  }, 30000)
  it('既有训练准入仍取得正式包商品的安全身份，不返回旧正文', () => {
    const f = fixture()
    const ports = createKnowledgeCompatibilityPorts(f.repo)
    expect(ports.products.getByProductId('s', 'p100')).toMatchObject({
      productId: 'p100',
      enabled: true,
      description: '',
      specifications: '',
      price: '',
    })
    f.repo.productPacks.withdraw(f.binding.id, f.repo.productPacks.getState(f.binding.id).revision)
    expect(ports.products.getByProductId('s', 'p100')?.productId).toBe('p100')
  })
  it('真实回环HTTP首次正文包含正式包，普通静态接待只补一次SKU取数请求', async () => {
    const f = fixture()
    const received: Array<{
      messages: Array<{ role?: string }>
      tools?: Array<{ function: { name: string } }>
      tool_choice?: string
    }> = []
    const server = createServer(async (request, response) => {
      let text = ''
      for await (const chunk of request)
        text += Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk)
      const body = JSON.parse(text) as (typeof received)[number]
      received.push(body)
      // 每次回复必调 get_product_skus：静态接待先补一轮SKU取数，再按脚本给正文。
      const askedSku = body.messages.some(
        (row) => row.role === 'assistant' && JSON.stringify(row).includes('"get_product_skus"'),
      )
      const skuRound =
        body.tool_choice === 'auto' &&
        Boolean(body.tools?.some((tool) => tool.function.name === 'get_product_skus'))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify(
          skuRound && !askedSku
            ? {
                choices: [
                  {
                    finish_reason: 'tool_calls',
                    message: {
                      content: null,
                      tool_calls: [
                        {
                          id: 'sku_catalog',
                          type: 'function',
                          function: { name: 'get_product_skus', arguments: '{}' },
                        },
                      ],
                    },
                  },
                ],
              }
            : {
                choices: [
                  {
                    finish_reason: 'stop',
                    message: {
                      content: JSON.stringify({
                        reply: '长度 12 mm',
                        outcome: 'reply',
                        references: ['package_p100'],
                      }),
                    },
                  },
                ],
              },
        ),
      )
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    cleanups.push(() => {
      server.closeAllConnections()
      server.close()
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('回环夹具未取得端口')
    const compressor = createContextCompressor(() => undefined)
    const client = new AiClient({
      getConfig: () => ({
        ai: {
          provider: 'openai',
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          model: 'deepseek-flash',
        },
        reply: {},
      }),
      secretReader: () => '',
      contextProvider: f.runtime.context,
      onTrace: () => 'http-trace',
      prepareContext: (input: CompressionInput) =>
        compressor(f.runtime.preparePackageContext(input)),
    })
    cleanups.push(() => client.dispose())
    client.resolveProductContext = f.runtime.resolveProductContext
    client.productReply = f.client.productReply
    await client.reply({
      systemPrompt: '规则',
      thread: [{ from: 'buyer', type: 'text', content: 'p100长度多少' }],
      reviewContext: { purpose: 'reply', storeId: 's', uid: 'u', productId: 'p100' },
    })
    expect(received).toHaveLength(2)
    expect(JSON.stringify(received[0].messages)).toContain(
      '商品原始标题（仅作识别，不作为功能或承诺依据）',
    )
    expect(JSON.stringify(received[0].messages)).toContain('长度 12 mm')
    expect(JSON.stringify(received[0].messages)).not.toContain('99 mm')
    expect(JSON.stringify(received[0].tools)).toContain('get_product_stock')
  })
  it('完成元数据保留length和实际用量，string返回不携带供应商私有字段', async () => {
    const f = fixture()
    const onCompletionMetadata = vi.fn()
    f.setResponses([
      {
        choices: [{ finish_reason: 'length', message: { content: '{"facts":[]}' } }],
        usage: { prompt_tokens: 123, completion_tokens: 45, total_tokens: 168, private: 'secret' },
        headers: { authorization: 'secret' },
      },
    ])
    expect(
      await f.client.complete({
        messages: [{ role: 'user', content: '测试' }],
        onCompletionMetadata,
      }),
    ).toBe('{"facts":[]}')
    expect(onCompletionMetadata).toHaveBeenCalledWith({
      finishReason: 'length',
      usage: { inputTokens: 123, outputTokens: 45, totalTokens: 168 },
      response: { contentChars: '{"facts":[]}'.length, reasoningChars: 0 },
    })
    f.setResponses([
      {
        choices: [{ message: { content: '{}' } }],
        usage: { prompt_tokens: -1, completion_tokens: 2 },
      },
    ])
    await f.client.complete({ messages: [{ role: 'user', content: '测试' }], onCompletionMetadata })
    expect(onCompletionMetadata).toHaveBeenLastCalledWith({
      finishReason: 'unknown',
      response: { contentChars: 2, reasoningChars: 0 },
    })
  })
  it('首次文本请求直接包含有效包并保留动态工具，静态回答只调用一次', async () => {
    const f = fixture()
    expect((await f.run()).reply).toContain('12 mm')
    expect(f.fetch).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(f.bodies[0].messages)).toContain('长度 12 mm')
    expect(JSON.stringify(f.bodies[0].messages)).not.toContain('99 mm')
    expect(f.bodies[0].tools?.map((tool) => tool.function.name)).toContain('get_product_stock')
    expect(f.runtime.citationsCurrent('t')).toBe(true)
    const published = f.repo.productPacks.read(f.binding.id).published!
    f.repo.productPacks.saveDraft({
      bindingId: f.binding.id,
      expectedRevision: f.repo.productPacks.getState(f.binding.id).revision,
      inputFingerprint: published.inputFingerprint,
      content: published.content,
      validation: published.validation,
    })
    expect(f.runtime.citationsCurrent('t')).toBe(true)
    f.repo.productPacks.withdraw(f.binding.id, f.repo.productPacks.getState(f.binding.id).revision)
    expect(f.runtime.citationsCurrent('t')).toBe(false)
  })
  it.each(['fact', 'conflict'] as const)(
    '局部%s失效只注入仍有效事实，原冲突或旧资料不能绕过',
    async (extra) => {
      const f = fixture('deepseek-flash', extra)
      if (extra === 'fact')
        f.repo.saveSource({
          id: f.source.id,
          kind: 'platform',
          bindingId: f.binding.id,
          storeId: 's',
          label: f.source.label,
          expectedRevision: f.source.revision,
          text: '原长度信息已删除',
        })
      f.setResponses([
        {
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  reply: '材质为不锈钢',
                  outcome: 'reply',
                  references: ['package_p100'],
                }),
              },
            },
          ],
        },
      ])
      expect((await f.run()).reply).toContain('不锈钢')
      const wire = JSON.stringify(f.bodies[0])
      expect(wire).toContain('材质为不锈钢')
      expect(wire).not.toContain('长度 12 mm')
      expect(wire).not.toContain('99 mm')
    },
  )
  it('没有可信商品身份时不把候选排名第一作为当前商品', () => {
    const f = fixture()
    expect(
      f.runtime.resolveProductContext({
        thread: [{ from: 'buyer', content: '螺丝怎么用' }],
        reviewContext: { storeId: 's', uid: 'u', purpose: 'reply' },
      }),
    ).toBeUndefined()
  })
  it.each(['get_product_detail', 'get_product_material'])(
    '首轮不注入搜索候选，%s按需返回该商品的已审核正式知识库',
    async (toolName) => {
      const f = fixture()
      f.setResponses([
        {
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'material',
                    type: 'function',
                    function: {
                      name: toolName,
                      arguments: JSON.stringify({
                        product_code: 'p100',
                        ...(toolName === 'get_product_detail' ? { fields: ['fact', 'price'] } : {}),
                      }),
                    },
                  },
                ],
              },
            },
          ],
        },
        {
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: [
                  '```json',
                  JSON.stringify({
                    reply: '长度 12 mm',
                    outcome: 'reply',
                    references: ['package_p100'],
                  }),
                  '```',
                ].join('\n'),
              },
            },
          ],
        },
      ])
      const result = await f.client.reply({
        systemPrompt: '规则',
        thread: [{ from: 'buyer', type: 'text', content: '螺丝是二手的吗' }],
        reviewContext: { purpose: 'training', storeId: 's', uid: 'u' },
      })
      expect(result).toMatchObject({ reply: '长度 12 mm', handoff: false })
      expect(JSON.stringify(f.bodies[0]?.messages)).not.toContain('长度 12 mm')
      const tool = (f.bodies[1]?.messages as Array<{ role: string; content?: string }>).at(-1)
      expect(tool?.role).toBe('tool')
      expect(JSON.parse(tool?.content ?? '{}')).toMatchObject({
        productId: 'p100',
        status: 'found',
        isAudited: true,
        reference_id: 'package_p100',
        knowledge: f.repo.productPacks.project(f.binding.id, '').compactText,
      })
      expect(tool?.content).not.toContain('99 mm')
    },
  )
  it('模型最终轮不按协议回包时只转人工核实，不让整次回复失败', async () => {
    const f = fixture()
    f.setResponses([
      {
        choices: [{ finish_reason: 'stop', message: { content: '这张卡是全新的，您放心。' } }],
      },
    ])
    expect(await f.run()).toMatchObject({
      reply: '这项商品信息需要人工核实。',
      handoff: true,
    })
  })
  it('普通非工具模型与多模态也在同一首次请求使用包', async () => {
    const ordinary = fixture('custom-text-model')
    await ordinary.run()
    expect(ordinary.fetch).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(ordinary.bodies[0].messages)).toContain('长度 12 mm')
    expect(ordinary.runtime.citationsCurrent('t')).toBe(true)
    ordinary.repo.bindProduct({
      id: ordinary.binding.id,
      expectedRevision: ordinary.binding.revision,
      canonicalId: ordinary.binding.canonicalId,
      storeId: 's',
      productId: 'p100',
      title: '重新绑定后的商品名',
    })
    expect(ordinary.runtime.citationsCurrent('t')).toBe(false)
    const multimodal = fixture()
    await multimodal.run('', true)
    expect(multimodal.fetch).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(multimodal.bodies[0].messages)).toContain('image_url')
    expect(JSON.stringify(multimodal.bodies[0].messages)).not.toContain('99 mm')
  })
  it('撤回或来源全部失效时不回退旧问答，也不发起模型请求', async () => {
    const f = fixture('custom-text-model')
    f.repo.productPacks.withdraw(f.binding.id, f.repo.productPacks.getState(f.binding.id).revision)
    expect((await f.run()).handoff).toBe(true)
    expect(f.fetch).not.toHaveBeenCalled()
    const changed = fixture('custom-text-model')
    changed.repo.saveSource({
      id: changed.source.id,
      kind: 'platform',
      bindingId: changed.binding.id,
      storeId: 's',
      label: changed.source.label,
      expectedRevision: changed.source.revision,
      text: '参数已删除',
    })
    expect((await changed.run()).handoff).toBe(true)
    expect(changed.fetch).not.toHaveBeenCalled()
  })
  it('模型再次请求静态详情也拿不到旧问答、图片或原始快照', async () => {
    const f = fixture()
    f.setResponses([
      {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'detail',
                  type: 'function',
                  function: {
                    name: 'get_product_detail',
                    arguments: JSON.stringify({ product_code: 'p100', fields: ['fact'] }),
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                reply: '长度 12 mm',
                outcome: 'reply',
                references: ['package_p100'],
              }),
            },
          },
        ],
      },
    ])
    await f.run()
    expect(f.fetch).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(f.bodies[1])).not.toContain('99 mm')
    expect(JSON.stringify(f.bodies[1])).toContain(
      '不能从旧问答、图片描述、原始资料、常识或别的商品补齐',
    )
  })
  it('未知商品候选的详情工具也不返回权威商品旧问答或未审核原料', async () => {
    const f = fixture()
    f.repo.saveSource({
      kind: 'platform',
      bindingId: f.binding.id,
      storeId: 's',
      label: '平台静态资料',
      text: JSON.stringify({
        productId: 'p100',
        title: '测试螺丝',
        description: '未审核原始机密',
        skus: [],
      }),
    })
    f.setResponses([
      {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'unknown_detail',
                  type: 'function',
                  function: {
                    name: 'get_product_detail',
                    arguments: JSON.stringify({ product_code: 'p100', fields: ['fact'] }),
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({ reply: '请确认商品', outcome: 'clarify', references: [] }),
            },
          },
        ],
      },
    ])
    await f.client.reply({
      systemPrompt: '规则',
      thread: [{ from: 'buyer', type: 'text', content: '螺丝怎么用' }],
      reviewContext: { purpose: 'reply', storeId: 's', uid: 'u' },
    })
    expect(f.fetch).toHaveBeenCalledTimes(2)
    const tool = f.bodies[1].messages.at(-1) as { content: string }
    // 查询对象只代表本次读取对象：返回本商品静态包并保留未确认身份限制，旧问答与原料仍不得泄漏。
    expect(tool.content).toContain('package_p100')
    expect(tool.content).toContain('仅用于本商品静态事实')
    expect(tool.content).not.toContain('99 mm')
    expect(tool.content).not.toContain('未审核原始机密')
  })
  it('明确比较有包A与无包B时，B独立核验的旧共享事实不会进入A的首轮包', async () => {
    const f = fixture('deepseek-flash', 'none', '10001')
    f.repo.bindProduct({
      canonicalId: f.binding.canonicalId,
      storeId: 's',
      productId: '20002',
      title: '商品B',
    })
    const bFact = f.repo.saveDraft({
      scope: { kind: 'canonical', canonicalId: f.binding.canonicalId },
      question: '商品B长度',
      answer: '商品B长度 30 mm',
    })
    f.repo.publish({
      entryId: bFact.id,
      expectedDraftRevision: bFact.revision,
      expectedSourceRevisions: {},
    })
    f.setResponses([
      {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'detail_b',
                  type: 'function',
                  function: {
                    name: 'get_product_detail',
                    arguments: JSON.stringify({ product_code: '20002', fields: ['fact'] }),
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                reply: 'A长度12mm，B长度30mm',
                outcome: 'reply',
                references: ['package_10001', bFact.id],
              }),
            },
          },
        ],
      },
    ])
    const result = await f.client.reply({
      systemPrompt: '规则',
      thread: [{ from: 'buyer', type: 'text', content: '对比10001和20002长度' }],
      reviewContext: { purpose: 'reply', storeId: 's', uid: 'u' },
    })
    expect(result.handoff).toBe(false)
    const first = JSON.stringify(f.bodies[0].messages)
    expect(first).toContain('长度 12 mm')
    expect(first).toContain('这些商品尚无正式包')
    expect(first).toContain('20002')
    expect(first).not.toContain('长度 30 mm')
    const tool = JSON.parse((f.bodies[1].messages.at(-1) as { content: string }).content) as {
      productId: string
      evidence: unknown
    }
    expect(tool.productId).toBe('20002')
    expect(JSON.stringify(tool.evidence)).toContain('长度 30 mm')
    expect(
      f.repo.resolveKnowledge({ storeId: 's', productId: '10001', query: '' }).citations,
    ).toEqual([])
    expect(
      f.repo
        .resolveKnowledge({ storeId: 's', productId: '20002', query: '' })
        .citations.some((item) => item.entryId === bFact.id),
    ).toBe(true)
  })
  it.each(['withdrawn', 'blocked'] as const)(
    '静态包%s仍允许同一模型核验本商品鲜活库存，空包不能充当静态依据',
    async (state) => {
      const f = fixture()
      f.repo.bindProduct({
        canonicalId: f.binding.canonicalId,
        storeId: 's',
        productId: 'p100',
        skuId: 'sku-a',
      })
      f.repo.saveSource({
        kind: 'platform',
        bindingId: f.binding.id,
        storeId: 's',
        label: '平台静态资料',
        text: JSON.stringify({
          productId: 'p100',
          title: '测试螺丝',
          skus: [{ skuId: 'sku-a', specs: [{ name: '包装', value: '单支' }] }],
        }),
      })
      if (state === 'withdrawn')
        f.repo.productPacks.withdraw(
          f.binding.id,
          f.repo.productPacks.getState(f.binding.id).revision,
        )
      else
        f.repo.saveSource({
          id: f.source.id,
          expectedRevision: f.source.revision,
          kind: 'platform',
          bindingId: f.binding.id,
          storeId: 's',
          label: f.source.label,
          text: '静态参数已删除',
        })
      f.setResponses([
        {
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'stock',
                    type: 'function',
                    function: {
                      name: 'get_product_stock',
                      arguments: JSON.stringify({ product_code: 'p100', sku_id: 'sku-a' }),
                    },
                  },
                ],
              },
            },
          ],
        },
        (body: { messages: unknown[] }) => {
          const stock = JSON.parse((body.messages.at(-1) as { content: string }).content) as {
            reference_id: string
          }
          return {
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    reply: '有货',
                    outcome: 'reply',
                    references: [stock.reference_id],
                  }),
                },
              },
            ],
          }
        },
      ])
      const stock = await f.client.reply({
        systemPrompt: '规则',
        thread: [{ from: 'buyer', type: 'text', content: '单支有货吗' }],
        reviewContext: {
          purpose: 'reply',
          storeId: 's',
          uid: 'u',
          productId: 'p100',
          skuId: 'sku-a',
        },
      })
      expect(stock.handoff).toBe(false)
      expect(stock.reply).toContain('有货')
      expect(f.fetch).toHaveBeenCalledTimes(2)
      expect(f.liveStock).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(f.bodies)).not.toContain('99 mm')
      expect((await f.run('p100长度多少')).handoff).toBe(true)
    },
  )
  it.each(['valid', 'withdrawn', 'blocked'] as const)(
    '静态包%s仍可选择价格工具，保留同SKU审核及发送守卫',
    async (state) => {
      const f = fixture()
      const sku = f.repo.bindProduct({
        canonicalId: f.binding.canonicalId,
        storeId: 's',
        productId: 'p100',
        skuId: 'sku-a',
      })
      f.repo.saveSource({
        kind: 'platform',
        bindingId: f.binding.id,
        storeId: 's',
        label: '平台静态资料',
        text: JSON.stringify({
          productId: 'p100',
          title: '测试螺丝',
          skus: [{ skuId: 'sku-a', specs: [{ name: '包装', value: '单支' }] }],
        }),
      })
      const published = f.repo.productPacks.read(f.binding.id).published!
      const content = { ...published.content, coveredSkuIds: ['sku-a'] }
      const draft = f.repo.productPacks.saveDraft({
        bindingId: f.binding.id,
        expectedRevision: f.repo.productPacks.getState(f.binding.id).revision,
        inputFingerprint: productKnowledgeHash(content.inputs),
        content,
        validation: published.validation,
      })
      f.repo.productPacks.publish(
        f.binding.id,
        draft.id,
        f.repo.productPacks.getState(f.binding.id).revision,
      )
      const dynamic = f.repo.saveSource({
        kind: 'platform',
        bindingId: sku.id,
        storeId: 's',
        label: '平台动态快照',
        text: JSON.stringify({
          productId: 'p100',
          skuId: 'sku-a',
          capturedAt: Date.now(),
          price: '3.50',
        }),
      })
      const price = f.repo.saveDraft({
        scope: { kind: 'binding', bindingId: sku.id },
        field: 'price',
        question: '价格',
        answer: '价格 3.50 元',
        sourceRefs: [{ sourceId: dynamic.id, revision: dynamic.revision }],
        expiresAt: Date.now() + 60000,
      })
      f.repo.publish({
        entryId: price.id,
        expectedDraftRevision: price.revision,
        expectedSourceRevisions: { [dynamic.id]: dynamic.revision },
      })
      if (state === 'withdrawn')
        f.repo.productPacks.withdraw(
          f.binding.id,
          f.repo.productPacks.getState(f.binding.id).revision,
        )
      else if (state === 'blocked')
        f.repo.saveSource({
          id: f.source.id,
          expectedRevision: f.source.revision,
          kind: 'platform',
          bindingId: f.binding.id,
          storeId: 's',
          label: f.source.label,
          text: '原静态参数已删除',
        })
      f.setResponses([
        {
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'price',
                    type: 'function',
                    function: {
                      name: 'get_product_detail',
                      arguments: JSON.stringify({ product_code: 'p100', fields: ['price'] }),
                    },
                  },
                ],
              },
            },
          ],
        },
        {
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  reply: '价格3.50元',
                  outcome: 'reply',
                  references: [price.id],
                }),
              },
            },
          ],
        },
      ])
      const result = await f.client.reply({
        systemPrompt: '规则',
        thread: [{ from: 'buyer', type: 'text', content: '多少钱' }],
        reviewContext: {
          purpose: 'reply',
          storeId: 's',
          uid: 'u',
          productId: 'p100',
          skuId: 'sku-a',
        },
      })
      expect(result.reply).toContain('3.50')
      expect(f.fetch).toHaveBeenCalledTimes(2)
      expect(JSON.stringify(f.bodies[1])).not.toContain('99 mm')
      expect(f.runtime.citationsCurrent('t')).toBe(true)
      f.repo.saveSource({
        id: dynamic.id,
        expectedRevision: dynamic.revision,
        kind: 'platform',
        bindingId: sku.id,
        storeId: 's',
        label: dynamic.label,
        text: JSON.stringify({
          productId: 'p100',
          skuId: 'sku-a',
          capturedAt: Date.now(),
          price: '7.99',
        }),
      })
      expect(f.runtime.citationsCurrent('t')).toBe(false)
    },
  )
  it('试问使用同一有效投影，撤回后不调用旧试问模型', async () => {
    const f = fixture()
    const complete = vi.fn(async () => '长度12mm')
    f.runtime.setModel({ complete, vision: () => ({ supported: true, maxImages: 4, reason: '' }) })
    await f.runtime.request({
      operation: 'trial',
      workspaceId: 'package-reply',
      input: { storeId: 's', productId: 'p100', query: '长度' },
    })
    expect(JSON.stringify(complete.mock.calls[0])).toContain('长度 12 mm')
    expect(JSON.stringify(complete.mock.calls[0])).not.toContain('99 mm')
    f.repo.productPacks.withdraw(f.binding.id, f.repo.productPacks.getState(f.binding.id).revision)
    await f.runtime.request({
      operation: 'trial',
      workspaceId: 'package-reply',
      input: { storeId: 's', productId: 'p100', query: '长度' },
    })
    expect(complete).toHaveBeenCalledTimes(1)
  })
  it.each([
    '我穿哪个码？',
    '身高165，体重55公斤，推荐哪个尺码？',
    '买多大合适？',
    '身高165，Ｓ 和 Ｍ 选哪个？',
  ])('正式包撤回后，尺码推荐直接转人工：%s', async (question) => {
    const f = fixture()
    f.repo.productPacks.withdraw(f.binding.id, f.repo.productPacks.getState(f.binding.id).revision)
    expect((await f.run(question)).handoff).toBe(true)
    expect(f.fetch).not.toHaveBeenCalled()
  })
  it('未接包通道的已启包商品明确人工，不借旧路径回退', async () => {
    const f = fixture()
    f.disable()
    f.setResponses([
      {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({ reply: '你好', outcome: 'clarify', references: [] }),
            },
          },
        ],
      },
    ])
    expect((await f.run('你好')).handoff).toBe(true)
    expect(f.fetch).not.toHaveBeenCalled()
  })
  it('无包商品仍保留旧商品工具通道', async () => {
    const f = fixture()
    const canonical = f.repo.saveCanonical({ title: '其他商品' })
    f.repo.bindProduct({
      canonicalId: canonical.id,
      storeId: 's',
      productId: 'p200',
      title: canonical.title,
    })
    f.disable()
    f.setResponses([
      {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({ reply: '您好', outcome: 'reply', references: [] }),
            },
          },
        ],
      },
    ])
    await f.client.reply({
      systemPrompt: '规则',
      thread: [{ from: 'buyer', type: 'text', content: '你好' }],
      reviewContext: { purpose: 'reply', storeId: 's', uid: 'u', productId: 'p200' },
    })
    expect(f.fetch).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(f.bodies[0])).not.toContain('引用 package_p1')
  })
})
