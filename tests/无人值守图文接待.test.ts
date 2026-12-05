// @vitest-environment node
import { createRequire } from 'node:module'
import { expect, it, vi } from 'vitest'
import { ReviewConsole, type SendProposal } from '../electron/review-console'
import { SendModeAuthorizations } from '../electron/send-mode-authorizations'
import { emptySnapshot } from '../src/shared/contracts/backend'

const load = createRequire(import.meta.url)
const { StoreWorker } = load('../vendor/lingtu-runtime/desk-v1/src/main/reply-engine.js') as {
  StoreWorker: new (options: Record<string, unknown>) => {
    running: boolean
    tick(): Promise<void>
    settle(): Promise<void>
    stop(): void
  }
}
const { AiClient } = load('../vendor/lingtu-runtime/desk-v1/src/main/ai-client.js') as {
  AiClient: new (options: Record<string, unknown>) => {
    beforeSend?: (proposal: SendProposal) => Promise<boolean>
    dispose(): void
  }
}

it.each([true, false])('隔离图文接待自动确认一次并处理发送回执（收到回执 %s）', async (receipt) => {
  const storeId = 'simulated-shop'
  const uid = 'fixture-buyer'
  const imageUrl = 'https://fixtures.example.test/photo.png'
  const now = Date.now()
  const question = '请确认图片里的商品能否发货？'
  const answer = '这是测试回复，可以发货。'
  const thread = [
    { from: 'buyer' as const, type: 'text', content: question, ts: now - 2000, msgId: 'text-1' },
    { from: 'buyer' as const, type: 'image', content: imageUrl, ts: now - 1000, msgId: 'image-1' },
  ]
  const store = {
    id: storeId,
    storeName: '无人值守模拟店',
    platform: 'sim-local',
    group: '',
    aiEnabled: true,
    runtime: { open: true, online: true },
  }
  const snapshot = emptySnapshot()
  snapshot.stores.push(store)
  snapshot.conversations.push({
    storeId,
    uid,
    name: '合成买家',
    status: 'pending',
    messages: thread,
  })
  const mode = () => ({ mode: 'review' as const, revision: 1 })
  const review = new ReviewConsole(
    () => snapshot,
    () => {},
    undefined,
    { readMode: mode },
  )
  const authorizations = new SendModeAuthorizations(mode)
  const config = {
    ai: {
      baseUrl: 'http://127.0.0.1:12345/v1',
      model: 'fixture-model',
      systemPrompt: 'TEST',
      timeoutMs: 1000,
    },
    reply: {
      enabled: true,
      maxInflight: 1,
      staleMs: 180000,
      recoverWindowMs: 600000,
      fallbackAfterMs: 0,
      maxReplyChars: 200,
      perUidMinIntervalMs: 60000,
      perStorePerMinuteMax: 20,
    },
    safety: { handoffKeywords: [], manualReplyKeywords: [] },
  }
  const modelRequest = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('http://127.0.0.1:12345/v1/chat/completions')
    const request = JSON.parse(String(init.body))
    expect(request.messages).toContainEqual({
      role: 'user',
      content: expect.arrayContaining([
        { type: 'text', text: expect.stringContaining(question) },
        { type: 'image_url', image_url: { url: imageUrl } },
      ]),
    })
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: answer }) } }] }),
    )
  })
  const quiet = () => {}
  const logger = { info: quiet, debug: quiet, warn: quiet, error: quiet }
  const model = new AiClient({
    getConfig: () => config,
    logger,
    fetchImpl: modelRequest,
    secretReader: () => '',
    visionProvider: async () => ({ enabled: true, supported: true }),
  })
  model.beforeSend = (proposal) =>
    authorizations.authorize(proposal, () => review.propose(proposal))
  const ok = async () => ({ ok: true })
  const rows = [{ uid, messages: thread, username: '合成买家' }]
  const sendText = vi.fn(
    async (target: string, text: string, options: { isCurrent: () => boolean }) => {
      expect(authorizations.consume(storeId, target, text)?.()).toBe(true)
      expect(options.isCurrent()).toBe(true)
      return receipt
        ? { ok: true, msgId: 'seller-receipt-1' }
        : { ok: false, reason: 'send_unconfirmed' }
    },
  )
  const events = vi.fn((event: unknown) => review.event(event))
  const worker = new StoreWorker({
    store,
    aiClient: model,
    getConfig: () => config,
    logger,
    onEvent: events,
    now: () => now,
    sleep: async () => {},
    random: () => 0,
    adapter: {
      id: 'sim-local',
      accessMode: 'webview',
      supports: ok,
      ensure: ok,
      preparePending: ok,
      popPending: async () => rows.shift() ?? null,
      pendingSnapshot: async () => ({
        ok: true,
        count: rows.length,
        uids: rows.map((row) => row.uid),
      }),
      conversationHistory: async () => ({ ok: true, messages: thread }),
      popMerchantSent: async () => [],
      discard: ok,
      release: ok,
      focusConversation: ok,
      sendText,
      sendImage: ok,
      sendVideo: ok,
      syncAiEnabled: ok,
    },
  })
  worker.running = true
  try {
    await worker.tick()
    const candidate = await vi.waitFor(() => {
      const row = review.snapshot().replies[0]
      expect(row).toMatchObject({ storeId, uid, text: answer, status: 'pending' })
      return row
    })
    expect(sendText).not.toHaveBeenCalled()
    await review.decide({ id: candidate.id, approve: true })
    await worker.settle()
    expect(modelRequest).toHaveBeenCalledTimes(1)
    expect(sendText).toHaveBeenCalledTimes(1)
    expect(sendText).toHaveBeenCalledWith(uid, answer, expect.any(Object))
    expect(events).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'reply:review-result', storeId, uid, ok: receipt }),
    )
    if (receipt) {
      expect(events).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'reply:sent', storeId, uid, msgId: 'seller-receipt-1' }),
      )
    } else {
      expect(events).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'reply:sent' }))
      rows.push({ uid, messages: thread, username: '合成买家' })
      await worker.tick()
      await worker.settle()
      expect(sendText).toHaveBeenCalledTimes(1)
    }
  } finally {
    worker.stop()
    review.dispose()
    authorizations.dispose()
    model.dispose()
  }
})
