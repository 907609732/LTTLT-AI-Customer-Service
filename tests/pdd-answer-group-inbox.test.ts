import { platformFixtureRoot } from './helpers/platform-isolation'
import { isolatePlatformCases } from './helpers/platform-isolation'
import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { createKnowledgeRepository } from '../electron/knowledge'
import { createAnswerGroupDelivery } from '../electron/knowledge/answer-group-delivery'
import { answerGroupReply } from '../electron/knowledge/answer-group-reply'
import type { ProductReplyInput } from '../electron/product-reply'

const require = createRequire(import.meta.url)
const runtime = '../vendor/lingtu-runtime/desk-v1/src'
const { AiClient } = require(runtime + '/main/ai-client')
const { StoreWorker } = require(runtime + '/main/reply-engine')
const { PddWebAdapter } = require(runtime + '/adapters/pdd-web')

it.each(['fixture-only-buyer', 'fixture-buyer-\u4e59'])(
  'delivers the stored FAQ text and exact picture to the same isolated PDD test inbox %s',
  async (buyer) => {
    const dir = mkdtempSync(join(platformFixtureRoot(), 'pdd-faq-inbox-'))
    const repo = createKnowledgeRepository({ directory: dir, workspaceId: 'test-only' })
    const storeId = 'fixture-only-store'
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    )
    try {
      const image = repo.addAsset(png, { name: 'warehouse.png', mimeType: 'image/png' })
      const saved = repo.saveDraft({
        scope: { kind: 'store', storeId },
        question: '从哪里发货？',
        keywords: ['仓库在哪里'],
        answer: '从广东发货。',
        answerImageIds: [image.id],
      })
      repo.publish({
        entryId: saved.id,
        expectedDraftRevision: saved.revision,
        expectedSourceRevisions: {},
      })
      const message = {
        msgId: 'question-1',
        from: 'buyer',
        type: 'text',
        content: '您好，请问仓库在哪里呀？',
        ts: Date.now(),
      }
      const queue = [{ uid: buyer, messages: [message] }]
      const inbox: { uid: string; type: string; body: string }[] = []
      const cfg = {
        ai: { model: 'test' },
        reply: {
          enabled: true,
          maxInflight: 1,
          staleMs: 180000,
          perUidMinIntervalMs: 0,
          sendJitterMinMs: 0,
          sendJitterMaxMs: 0,
        },
        safety: {},
      }
      const ai = new AiClient({
        getConfig: () => cfg,
        onTrace: () => 'trace-fixture',
        fetchImpl: () => {
          throw Error('network disabled')
        },
      })
      const knowledge = {
        ...createAnswerGroupDelivery(repo, (id) => expect(id).toBe(storeId)),
        captureProductTrace: () => {},
      }
      ai.productReply = (input: ProductReplyInput) =>
        answerGroupReply(input, knowledge, (id) => id === storeId)
      ai.beforeSend = () => true
      const pdd = new PddWebAdapter()
      let draft = ''
      pdd._wc = () => ({
        focus() {},
        sendInputEvent(e: { type: string }) {
          if (e.type === 'keyDown') inbox.push({ uid: buyer, type: 'text', body: draft })
        },
      })
      pdd._callHook = async (
        method: string,
        [uid, data]: [string, string | { payload: string }],
      ) => {
        expect(uid).toBe(buyer)
        if (method === 'prepareNativeTextSend') {
          if (typeof data !== 'string') throw Error('expected text body')
          draft = data
          return { ok: true, token: 'test-token' }
        }
        if (method === 'confirmNativeTextSend') return { ok: true, msgId: 'text-1' }
        if (method === 'cancelNativeTextSend') return true
        if (method === 'sendImage') {
          if (typeof data === 'string') throw Error('expected image payload')
          inbox.push({ uid, type: 'image', body: data.payload })
          return { ok: true, msgId: 'image-2' }
        }
        throw Error('unexpected hook ' + method)
      }
      const ok = async () => ({ ok: true })
      const adapter = {
        id: 'pdd-web',
        accessMode: 'webview',
        supports: () => true,
        ensure: ok,
        syncAiEnabled: ok,
        sendVideo: ok,
        pendingSnapshot: async () => ({
          ok: true,
          count: queue.length,
          uids: queue.map((r) => r.uid),
        }),
        popPending: async () => queue.shift(),
        preparePending: ok,
        discard: ok,
        release: ok,
        focusConversation: ok,
        popMerchantSent: async () => [],
        conversationHistory: async () => ({ ok: true, messages: [message] }),
        sendText: pdd.sendText.bind(pdd),
        sendImage: pdd.sendImage.bind(pdd),
      }
      const worker = new StoreWorker({
        store: { id: storeId, platform: 'pdd-web', storeName: '测试店', aiEnabled: true },
        adapter,
        aiClient: ai,
        getConfig: () => cfg,
        sleep: async () => {},
      })
      worker.running = true
      await worker.tick()
      await worker.settle()
      expect(inbox).toEqual([
        { uid: buyer, type: 'text', body: '从广东发货。' },
        { uid: buyer, type: 'image', body: png.toString('base64') },
      ])
    } finally {
      repo.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

isolatePlatformCases()
