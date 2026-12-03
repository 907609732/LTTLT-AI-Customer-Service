import { createCanvas } from '@napi-rs/canvas'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createKnowledgeRepository } from '../electron/knowledge/repository'
import {
  createKnowledgeImageTraining,
  IMAGE_TRAINING_INSTRUCTION,
} from '../electron/knowledge/image-training'
import { createKnowledgeSourcePipeline } from '../electron/knowledge/source-pipeline'
import type { KnowledgeModelPort } from '../electron/knowledge-runtime'
import { exportKnowledge } from '../electron/knowledge/export'
import { PRODUCT_TRAINING_PROMPT } from '../src/shared/knowledge/product-training-input'

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-image-training-'))
  const repository = createKnowledgeRepository({ directory, workspaceId: 'w' })
  const canonical = repository.saveCanonical({ title: '小米智能门锁NFC卡' })
  const binding = repository.bindProduct({
    canonicalId: canonical.id,
    storeId: 'a',
    productId: 'p1',
    title: '小米智能门锁NFC卡',
  })
  const sources = ['01', '02'].map((position) => {
    const asset = repository.addAsset(Buffer.from(`fake-png-${position}`), {
      name: `carousel_${position}.png`,
      mimeType: 'image/png',
    })
    const source = repository.saveSource({
      kind: 'platform',
      storeId: 'a',
      bindingId: binding.id,
      label: `平台商品图片学习资料：carousel:${Number(position)}:`,
      text: JSON.stringify({
        productId: 'p1',
        image: {
          group: 'carousel',
          position: Number(position),
          url: `https://example.invalid/carousel_${position}.png`,
          image_path: `images/carousel_${position}.png`,
          description: '暂未进行AI训练',
          description_status: 'untrained',
          download_status: 'saved',
          assetId: asset.id,
          sha256: asset.sha256,
        },
      }),
      locator: {},
      assetIds: [asset.id],
    })
    return source
  })
  return { directory, repository, binding, sources }
}
function imageStatus(repository: ReturnType<typeof createKnowledgeRepository>, index: number) {
  return repository.listProducts({ storeId: 'a' }).items[0]!.sourceSummary.imageTraining?.[index]
    ?.status
}
it('writes a manually entered description as approved knowledge and exports the training sample', () => {
  const f = fixture()
  try {
    const result = f.repository.saveImageTrainingDescription({
      bindingId: f.binding.id,
      sourceId: f.sources[0]!.id,
      description: '商品主图，展示黑色椭圆形NFC卡片。',
      origin: 'manual',
    })
    expect(result.imagePath).toBe('images/carousel_01.png')
    expect(imageStatus(f.repository, 0)).toBe('已审核')
    expect(
      f.repository.listProducts({ storeId: 'a' }).items[0]!.sourceSummary.imageTraining?.[0]
        ?.description,
    ).toBe('商品主图，展示黑色椭圆形NFC卡片。')
    expect(f.repository.getEntry(result.entryId)?.status).toBe('approved')
    const exported = exportKnowledge(f.repository, { storeId: 'a', format: 'image-training-jsonl' })
    expect(exported.count).toBe(1)
    expect(JSON.parse(exported.text.split('\n')[0]!)).toEqual({
      instruction: IMAGE_TRAINING_INSTRUCTION,
      input: JSON.stringify({ image_path: 'images/carousel_01.png' }),
      output: JSON.stringify({
        image_path: 'images/carousel_01.png',
        description: '商品主图，展示黑色椭圆形NFC卡片。',
      }),
    })
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
it('sends the saved description as a training example and writes the model result', async () => {
  const f = fixture()
  const calls: Parameters<KnowledgeModelPort['complete']>[0][] = []
  const model: KnowledgeModelPort = {
    vision: () => ({ supported: true, reason: '', maxImages: 4 }),
    learningPolicy: async () => null,
    complete: async (input) => {
      calls.push(input)
      return JSON.stringify({
        image_path: 'images/carousel_02.png',
        description: '功能卖点图，强调金融级安全芯片。',
      })
    },
  }
  try {
    f.repository.saveImageTrainingDescription({
      bindingId: f.binding.id,
      sourceId: f.sources[0]!.id,
      description: '商品主图，展示黑色椭圆形NFC卡片。',
      origin: 'manual',
    })
    const training = createKnowledgeImageTraining({
      repository: f.repository,
      model,
      assertActive: () => {},
      changed: () => {},
    })
    const result = await training.train(f.binding.id, f.sources[1]!.id)
    expect(result.description).toBe('功能卖点图，强调金融级安全芯片。')
    expect(calls).toHaveLength(1)
    const messages = calls[0]!.messages
    expect(messages[0]).toEqual({ role: 'system', content: IMAGE_TRAINING_INSTRUCTION })
    expect(messages[1]).toEqual({
      role: 'user',
      content: JSON.stringify({ image_path: 'images/carousel_01.png' }),
    })
    expect(messages[2]).toEqual({
      role: 'assistant',
      content: JSON.stringify({
        image_path: 'images/carousel_01.png',
        description: '商品主图，展示黑色椭圆形NFC卡片。',
      }),
    })
    expect(JSON.stringify(messages.at(-1))).toContain('data:image/png;base64')
    expect(imageStatus(f.repository, 1)).toBe('待审核')
    expect(
      f.repository.listProducts({ storeId: 'a' }).items[0]!.sourceSummary.imageTraining?.[1]
        ?.description,
    ).toBe('暂未进行AI训练')
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
it('拒绝异步模型请求期间被同路径新图片替换的旧结果', async () => {
  const f = fixture()
  let resolve!: (value: string) => void
  const training = createKnowledgeImageTraining({
    repository: f.repository,
    assertActive: () => {},
    changed: () => {},
    model: {
      vision: () => ({ supported: true, reason: '', maxImages: 4 }),
      complete: () =>
        new Promise<string>((done) => {
          resolve = done
        }),
    },
  })
  try {
    const pending = training.train(f.binding.id, f.sources[0]!.id)
    await Promise.resolve()
    const source = f.repository.getSource(f.sources[0]!.id)!
    const asset = f.repository.addAsset(Buffer.from('replaced-pixels'), {
      name: 'same.png',
      mimeType: 'image/png',
    })
    const body = JSON.parse(source.text) as { image: { assetId: string; sha256: string } }
    body.image.assetId = asset.id
    body.image.sha256 = asset.sha256
    f.repository.saveSource({
      id: source.id,
      kind: source.kind,
      storeId: source.storeId,
      bindingId: source.bindingId,
      label: source.label,
      locator: source.locator,
      expectedRevision: source.revision,
      text: JSON.stringify(body),
      assetIds: [asset.id],
    })
    resolve(JSON.stringify({ image_path: 'images/carousel_01.png', description: '旧图片的描述' }))
    await expect(pending).rejects.toThrow(/来源版本或内容已变化/)
    expect(f.repository.rows('entries')).toHaveLength(0)
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
it('never writes when the model reports an error or breaks the path contract', async () => {
  const f = fixture()
  const model: KnowledgeModelPort = {
    vision: () => ({ supported: true, reason: '', maxImages: 4 }),
    learningPolicy: async () => null,
    complete: async () => JSON.stringify({ error: '未找到该图片的描述信息' }),
  }
  try {
    const training = createKnowledgeImageTraining({
      repository: f.repository,
      model,
      assertActive: () => {},
      changed: () => {},
    })
    await expect(training.train(f.binding.id, f.sources[0]!.id)).rejects.toThrow(
      '未找到该图片的描述信息',
    )
    expect(imageStatus(f.repository, 0)).toBe('暂未进行AI训练')
    const wrong = {
      ...model,
      complete: async () =>
        JSON.stringify({ image_path: 'images/other.png', description: '不对应任何来源' }),
    }
    const strict = createKnowledgeImageTraining({
      repository: f.repository,
      model: wrong,
      assertActive: () => {},
      changed: () => {},
    })
    await expect(strict.train(f.binding.id, f.sources[0]!.id)).rejects.toThrow(
      '模型返回的 image_path 与图片来源不一致',
    )
    expect(imageStatus(f.repository, 0)).toBe('暂未进行AI训练')
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
it('routes both image training actions through the source pipeline', async () => {
  const f = fixture()
  try {
    const pipeline = createKnowledgeSourcePipeline({
      repository: f.repository,
      model: {
        vision: () => ({ supported: true, reason: '', maxImages: 4 }),
        learningPolicy: async () => null,
        complete: async () =>
          JSON.stringify({ image_path: 'images/carousel_02.png', description: '路由描述' }),
      },
      assertActive: () => {},
      changed: () => {},
      chats: () => [],
      chooseFiles: async () => [],
    })
    expect(
      pipeline.handles({
        action: 'save-image-descriptions',
        storeId: 'a',
        bindingId: f.binding.id,
        items: [{ sourceId: f.sources[0]!.id, description: '人工说明' }],
      }),
    ).toBe(true)
    await expect(
      pipeline.request({
        action: 'save-image-descriptions',
        storeId: 'a',
        bindingId: f.binding.id,
        items: [{ sourceId: f.sources[0]!.id, description: '人工说明' }],
      }),
    ).resolves.toEqual({
      saved: 1,
      items: [{ sourceId: f.sources[0]!.id, imagePath: 'images/carousel_01.png' }],
    })
    await expect(
      pipeline.request({
        action: 'train-image-description',
        storeId: 'a',
        bindingId: f.binding.id,
        sourceId: f.sources[1]!.id,
      }),
    ).resolves.toEqual({
      sourceId: f.sources[1]!.id,
      imagePath: 'images/carousel_02.png',
      description: '路由描述',
    })
    expect(imageStatus(f.repository, 1)).toBe('待审核')
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
it('routes product-level training through the source pipeline with merged raw JSON', async () => {
  const f = fixture()
  const calls: Parameters<KnowledgeModelPort['complete']>[0][] = []
  try {
    f.repository.saveSource({
      kind: 'platform',
      storeId: 'a',
      bindingId: f.binding.id,
      label: '平台静态资料',
      text: JSON.stringify({
        productId: 'p1',
        title: '小米智能门锁NFC卡',
        attributes: [{ name: '材质', value: 'PVC' }],
      }),
      locator: {},
    })
    const pipeline = createKnowledgeSourcePipeline({
      repository: f.repository,
      model: {
        vision: () => ({ supported: false, reason: '', maxImages: 0 }),
        modelMode: () => 'local',
        complete: async (input) => {
          calls.push(input)
          return '商品知识库：黑色NFC卡，支持M1门锁。'
        },
      },
      assertActive: () => {},
      changed: () => {},
      chats: () => [],
      chooseFiles: async () => [],
    })
    const input = {
      action: 'train-product-knowledge' as const,
      storeId: 'a',
      bindingId: f.binding.id,
    }
    expect(pipeline.handles(input)).toBe(true)
    await expect(pipeline.request(input)).resolves.toEqual({
      content: '商品知识库：黑色NFC卡，支持M1门锁。',
    })
    expect(calls).toHaveLength(1)
    const message = calls[0]!.messages[0]!
    expect(typeof message.content).toBe('string')
    const text = message.content as string
    expect(text.startsWith(PRODUCT_TRAINING_PROMPT)).toBe(true)
    expect(text).toContain('"productId": "p1"')
    expect(text).toContain('"title": "小米智能门锁NFC卡"')
    expect(calls[0]!.maxTokens).toBe(32768)
    expect(calls[0]!.purpose).toBe('learning')
    expect(calls[0]!.localLearningThinking).toBe('provider-default')
    expect(calls[0]!.localInputBudget).toBe('unlimited')
    expect(calls[0]!.timeoutMs).toBe(0)
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
it('persists product training as a review draft that can be saved, approved and withdrawn', async () => {
  const f = fixture()
  const draftText = '# 商品知识库\n\n## 商品基本信息\n\n黑色NFC卡，支持M1门锁。'
  try {
    f.repository.saveSource({
      kind: 'platform',
      storeId: 'a',
      bindingId: f.binding.id,
      label: '平台静态资料',
      text: JSON.stringify({ productId: 'p1', title: '小米智能门锁NFC卡' }),
      locator: {},
    })
    const pipeline = createKnowledgeSourcePipeline({
      repository: f.repository,
      model: {
        vision: () => ({ supported: false, reason: '', maxImages: 0 }),
        modelMode: () => 'local',
        complete: async () => draftText,
      },
      assertActive: () => {},
      changed: () => {},
      chats: () => [],
      chooseFiles: async () => [],
    })
    await pipeline.request({
      action: 'train-product-knowledge',
      storeId: 'a',
      bindingId: f.binding.id,
    })
    const read = (await pipeline.request({
      action: 'product-training-read',
      storeId: 'a',
      bindingId: f.binding.id,
    })) as { status: string; text: string; approved: boolean; revision: number | null }
    expect(read.status).toBe('succeeded')
    expect(read.text).toBe(draftText)
    expect(read.approved).toBe(false)
    expect(read.revision).not.toBeNull()
    const edited = '# 商品知识库\n\n## 商品基本信息\n\n黑色NFC卡，人工补充支持M1门锁。'
    await pipeline.request({
      action: 'product-training-save',
      storeId: 'a',
      bindingId: f.binding.id,
      expectedJobRevision: read.revision!,
      text: edited,
    })
    const saved = (await pipeline.request({
      action: 'product-training-read',
      storeId: 'a',
      bindingId: f.binding.id,
    })) as { text: string }
    expect(saved.text).toBe(edited)
    const approved = (await pipeline.request({
      action: 'product-training-approve',
      storeId: 'a',
      bindingId: f.binding.id,
    })) as { publishedVersionId: string }
    expect(approved.publishedVersionId).toBeTruthy()
    const approvedRead = (await pipeline.request({
      action: 'product-training-read',
      storeId: 'a',
      bindingId: f.binding.id,
    })) as { approved: boolean; text: string }
    expect(approvedRead.approved).toBe(true)
    expect(approvedRead.text).toContain('人工补充支持M1门锁')
    await pipeline.request({
      action: 'product-training-withdraw',
      storeId: 'a',
      bindingId: f.binding.id,
    })
    const withdrawn = (await pipeline.request({
      action: 'product-training-read',
      storeId: 'a',
      bindingId: f.binding.id,
    })) as { approved: boolean }
    expect(withdrawn.approved).toBe(false)
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
it('refuses product-level training outside local key mode', async () => {
  const f = fixture()
  try {
    const pipeline = createKnowledgeSourcePipeline({
      repository: f.repository,
      model: {
        vision: () => ({ supported: false, reason: '', maxImages: 0 }),
        modelMode: () => 'managed',
        complete: async () => '不应调用',
      },
      assertActive: () => {},
      changed: () => {},
      chats: () => [],
      chooseFiles: async () => [],
    })
    await expect(
      pipeline.request({
        action: 'train-product-knowledge',
        storeId: 'a',
        bindingId: f.binding.id,
      }),
    ).rejects.toThrow('该训练预览仅支持本机 Key 模式')
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
it('explains an unreachable model service instead of leaking a raw fetch error', async () => {
  const f = fixture()
  const model: KnowledgeModelPort = {
    vision: () => ({ supported: true, reason: '', maxImages: 4 }),
    learningPolicy: async () => null,
    complete: async () => {
      throw TypeError('fetch failed')
    },
  }
  try {
    const training = createKnowledgeImageTraining({
      repository: f.repository,
      model,
      assertActive: () => {},
      changed: () => {},
    })
    await expect(training.train(f.binding.id, f.sources[0]!.id)).rejects.toThrow(
      '连接不上当前模型服务',
    )
    expect(imageStatus(f.repository, 0)).toBe('暂未进行AI训练')
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
it('通过新店引导的托管预检，只提交所选图片并保存待审核说明', async () => {
  const f = fixture()
  try {
    const { createManagedLearningPort } = await import('../electron/managed-learning')
    const { collectorMaterialLabels } = await import('../electron/knowledge/collector-materials')
    const image = f.sources[1]!
    const asset = f.repository.addAsset(createCanvas(750, 1500).toBuffer('image/png'), {
      name: 'selected.png',
      mimeType: 'image/png',
    })
    const body = JSON.parse(image.text)
    body.image.assetId = asset.id
    body.image.sha256 = asset.sha256
    const url = 'https://mobile.yangkeduo.com/goods.html?goods_id=1'
    f.repository.saveSource({
      id: image.id,
      kind: image.kind,
      storeId: image.storeId,
      bindingId: image.bindingId,
      label: image.label,
      expectedRevision: image.revision,
      text: JSON.stringify(body),
      locator: { url, imageAssetId: asset.id },
      assetIds: [asset.id],
    })
    f.repository.saveSource({
      kind: 'platform',
      storeId: 'a',
      bindingId: f.binding.id,
      label: collectorMaterialLabels.images,
      text: '',
      locator: { url },
      assetIds: [f.sources[0]!.assetIds[0]!, asset.id],
    })
    const calls: Parameters<KnowledgeModelPort['complete']>[0][] = []
    const model = createManagedLearningPort({
      repository: f.repository,
      platformForStore: () => 'pdd-web',
      policy: async () => ({ policyVersion: 42, maxTokens: 2048, maxCallsPerProduct: 8 }),
      base: {
        vision: () => ({ supported: true, reason: '', maxImages: 4 }),
        learningPolicy: async () => ({
          version: 42,
          maxOutputTokens: 2048,
          maxCallsPerProduct: 8,
          visionEnabled: true,
          allowedSources: ['pdd_detail_image'],
        }),
        complete: async (input) => {
          expect(input.isCurrent?.()).toBe(true)
          calls.push(input)
          return JSON.stringify({
            image_path: 'images/carousel_02.png',
            description: '仅所选图的说明',
          })
        },
      },
    })
    const pipeline = createKnowledgeSourcePipeline({
      repository: f.repository,
      model,
      assertActive() {},
      changed() {},
      chats: () => [],
      chooseFiles: async () => [],
    })
    await expect(
      pipeline.request({
        action: 'train-image-description',
        storeId: 'a',
        bindingId: f.binding.id,
        sourceId: image.id,
      }),
    ).resolves.toMatchObject({ description: '仅所选图的说明' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      purpose: 'learning',
      learningSource: 'pdd_detail_image',
      policyVersion: 42,
    })
    expect(JSON.stringify(calls[0]?.messages).match(/data:image/g)).toHaveLength(2)
    expect(imageStatus(f.repository, 0)).toBe('暂未进行AI训练')
    expect(imageStatus(f.repository, 1)).toBe('待审核')
  } finally {
    f.repository.dispose()
    rmSync(f.directory, { recursive: true, force: true })
  }
})
