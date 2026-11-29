import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import type { BackendResult, BackendSnapshot, CommandInput } from '../src/shared/contracts/backend'
import type { ProductBinding, KnowledgeVersion } from '../src/shared/contracts/knowledge'
import type { SimulatorActionResult } from '../src/shared/contracts/simulation'
import type { KnowledgeRepository } from './knowledge/repository'

const product = 'fixture-m4'
const model = 'deepseek-v4.1-flash'
const answer = '这个 M4 螺丝的长度是 12 mm。'
const question = '这个 M4 螺丝的长度是多少？'
const tool = {
  id: 'fixture_lookup',
  type: 'function',
  function: {
    name: 'get_product_detail',
    arguments: JSON.stringify({ product_code: product, fields: ['fact', 'price', 'stock'] }),
  },
}
// 每次回复必调的SKU规格对照工具；与详情同批返回，验收仍保持 auto → none 两轮。
const skuTool = {
  id: 'fixture_skus',
  type: 'function',
  function: { name: 'get_product_skus', arguments: '{}' },
}

/** Real preload, current runtime, loopback model and the simulator all share this test conversation. */
export async function productReplyCheck(options: {
  win: BrowserWindow
  load(route: string): Promise<void>
  knowledge(input: unknown): Promise<unknown>
  repository: KnowledgeRepository
}) {
  const { win } = options
  const evaluate = <T>(script: string) => win.webContents.executeJavaScript(script) as Promise<T>
  const snapshot = () => evaluate<BackendSnapshot>('window.yunduoDesktop.backendSnapshot()')
  const execute = async (command: CommandInput) =>
    evaluate<BackendResult>(
      'window.yunduoDesktop.backendExecute(' +
        JSON.stringify({
          ...command,
          workspaceId: (await snapshot()).workspaceId,
          values: command.values ?? {},
        }) +
        ')',
    )
  const request = async <T>(input: string, params: Record<string, string>, body?: unknown) => {
    const response = await fetch(input + '?' + new URLSearchParams(params), {
      ...(body !== undefined && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    })
    assert.equal(response.status, 200)
    return response.json() as Promise<T>
  }
  let entryID = ''
  const calls: string[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      raw += chunk
    })
    req.on('end', () => {
      const wire = JSON.parse(raw) as {
        messages: { role: string; content: string; tool_call_id?: string }[]
        model?: string
        tool_choice?: string
        thinking?: { type: string }
      }
      calls.push(wire.tool_choice ?? 'probe')
      if (wire.tool_choice && (wire.model !== model || wire.thinking?.type !== 'disabled')) {
        res.writeHead(400)
        res.end('Unexpected model or thinking mode in tool request')
        return
      }
      const result = wire.messages.at(-1)
      if (wire.tool_choice === 'none' && result?.role === 'tool') {
        // 原生验收核对实际 HTTP 工具正文，避免只验证日志的附加展示。
        const detail = JSON.parse(result.content) as Record<string, unknown>
        assert.equal(detail.reference_id, `prod_${product}`)
        assert.equal(detail.productId, product)
        assert.equal(detail.isAudited, false)
        assert.deepEqual(detail.attributes, { 直径: 'M4' })
        assert.deepEqual(detail.serviceCommitments, { 售后承诺: '7天无理由退货' })
        assert.ok(Array.isArray(detail.skus) && detail.skus.length === 1)
        assert.equal('product_code' in detail, false)
      }
      const message =
        wire.tool_choice === 'auto'
          ? { content: null, tool_calls: [skuTool, tool] }
          : wire.tool_choice === 'none' &&
              result?.role === 'tool' &&
              result.tool_call_id === tool.id &&
              result.content.includes(entryID)
            ? {
                content: JSON.stringify({ reply: answer, outcome: 'reply', references: [entryID] }),
              }
            : { content: 'OK' }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [
            { finish_reason: wire.tool_choice === 'auto' ? 'tool_calls' : 'stop', message },
          ],
        }),
      )
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    await options.load('/shop/manage?panel=training')
    const workspaceId = (await snapshot()).workspaceId
    const created = await execute({
      action: 'add-store',
      values: { platform: 'sim-local', storeName: '商品工具验收店' },
    })
    const storeId = String(created.data.id)
    assert.ok(storeId)
    const command = (input: unknown) =>
      options.knowledge({ workspaceId, operation: 'command', command: input })
    const canonical = (await command({
      type: 'save-canonical',
      canonical: { title: 'M4 螺丝', code: 'M4' },
    })) as { id: string }
    const binding = (await command({
      type: 'bind-product',
      binding: { storeId, canonicalId: canonical.id, productId: product },
    })) as ProductBinding
    // The model over-requests dynamic data while the buyer only asks for a specification.
    await command({
      type: 'bind-product',
      binding: { storeId, canonicalId: canonical.id, productId: product, skuId: 'fixture-variant' },
    })
    options.repository.saveSource({
      kind: 'platform',
      storeId,
      bindingId: binding.id,
      label: 'M4 螺丝',
      text: JSON.stringify({
        productId: product,
        title: 'M4 螺丝',
        merchantCode: 'M4',
        description: 'M4 螺丝',
        attributes: [{ name: '直径', value: 'M4' }],
        serviceCommitments: [{ name: '承诺', value: '7天无理由退货' }],
        images: [],
        skus: [
          {
            skuId: 'fixture-variant',
            specs: [{ name: '长度', value: '12 mm' }],
            merchantCode: 'M4',
            barcode: '',
            price: '12.00',
            stock: null,
          },
        ],
        capturedAt: Date.now(),
        sourceUrl: 'https://fixture.example/product',
        detailStatus: 'complete',
      }),
    })
    const draft = (await command({
      type: 'save-draft',
      draft: { scope: { kind: 'binding', bindingId: binding.id }, question, answer },
    })) as KnowledgeVersion
    entryID = draft.id
    await command({
      type: 'publish',
      review: {
        entryId: draft.id,
        expectedDraftRevision: draft.revision,
        expectedSourceRevisions: {},
      },
    })
    await execute({
      action: 'save-model-settings',
      values: {
        baseUrl: 'http://127.0.0.1:' + address.port,
        model,
        apiKey: '',
        testConnection: true,
      },
    })
    const trained = await execute({
      action: 'start-training',
      storeId,
      values: { productId: product, question, history: [] },
    })
    assert.equal(trained.data.reply, answer)
    assert.deepEqual(calls.slice(-2), ['auto', 'none'])
    const count = calls.length
    await execute({ action: 'open-store', storeId })
    const opened = await evaluate<SimulatorActionResult>('window.yunduoDesktop.openSimulatorPage()')
    assert.equal(opened.ok, true, opened.message)
    const simulator = await evaluate<{ url: string }>('window.yunduoDesktop.simulatorStatus()')
    const page = new URL(simulator.url)
    const token = page.searchParams.get('token')
    assert.ok(token)
    const store = { storeId, token }
    const { personas } = await request<{ personas: { uid: string }[] }>(
      page.origin + '/api/state',
      store,
    )
    const uid = personas[0]?.uid
    assert.ok(uid)
    const currentThread = () =>
      request<{ messages: { from: string; content: string }[] }>(page.origin + '/api/thread', {
        ...store,
        uid,
      })
    await execute({ action: 'set-ai', storeId, values: { enabled: true } })
    await request(
      page.origin + '/api/send',
      { token },
      { storeId, uid, text: question, as: 'buyer' },
    )
    let pending: BackendSnapshot['review']['replies'][number] | undefined
    for (let attempt = 0; attempt < 160 && !pending; attempt++) {
      pending = (await snapshot()).review.replies.find(
        (row) => row.storeId === storeId && row.uid === uid && row.status === 'pending',
      )
      if (!pending) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.ok(pending, JSON.stringify((await snapshot()).review.traces.slice(-1)))
    const trace = (await snapshot()).review.traces.find((row) => row.id === pending?.traceId)
    assert.equal(trace?.productRounds?.length, 2)
    assert.ok(trace?.productRounds?.every((round) => round.submittedAt))
    const review = (await snapshot()).review
    assert.deepEqual(
      calls.slice(count),
      ['auto', 'none'],
      JSON.stringify({
        candidates: review.replies
          .filter((row) => row.uid === uid)
          .map(({ status, reason }) => ({ status, reason })),
        traces: review.traces
          .filter((row) => row.uid === uid)
          .map(({ error, submittedAt, reply }) => ({ error, submittedAt, reply })),
      }),
    )
    assert.equal((await currentThread()).messages.filter((row) => row.from === 'seller').length, 0)
    await execute({ action: 'review-reply', values: { id: pending.id, approve: true } })
    for (let attempt = 0; attempt < 80; attempt++) {
      const sent = (await currentThread()).messages.filter((row) => row.from === 'seller')
      if (sent.length) {
        assert.equal(sent.length, 1)
        assert.ok(sent[0]?.content.endsWith(answer))
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.fail('批准后的模拟顾客未收到回复')
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }
}
