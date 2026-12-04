import path from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { dialog } from 'electron'
import type { Conversation } from '../../src/shared/contracts/backend'
import type { KnowledgeRepository } from '../knowledge'
import type {
  KnowledgeModelPort,
  KnowledgePipelinePort,
  KnowledgeRuntime,
} from '../knowledge-runtime'
import { createXianyuCollectionProvider, type XianyuCatalogPort } from '../knowledge/xianyu-catalog'
import { createKnowledgeCollector, type KnowledgeCollectorOptions } from '../knowledge/collector'
import { createKnowledgeDailyCheck } from '../knowledge/daily'
import { createKnowledgeImageOcr } from '../knowledge/image-ocr'
import { createKnowledgePipelineCoordinator } from '../knowledge/pipeline'
import { createKnowledgeSourcePipeline } from '../knowledge/source-pipeline'
import type { createPddLearningProvider } from '../pdd-learning-provider'

/** The knowledge runtime owns the registered pipeline; this assembly only supplies its live ports. */
export interface KnowledgePipelineOwner {
  setPipeline(port: KnowledgePipelinePort): void
  assertStore(storeId: string): void
  complete: KnowledgeRuntime['complete']
  prepareLearning?: KnowledgeRuntime['prepareLearning']
  learningPolicy?: KnowledgeRuntime['learningPolicy']
  vision: KnowledgeRuntime['vision']
  modelIdentity(): string
  modelMinimumIntervalMs(): number
  modelMode?(): 'local' | 'managed'
  receptionBusy?(): boolean
}
export type KnowledgeCollectionProvider = Pick<
  ReturnType<typeof createPddLearningProvider>,
  'identity' | 'collectProducts' | 'readProductImage'
>
export type KnowledgeImageRecognizer = NonNullable<
  Parameters<typeof createKnowledgeImageOcr>[0]['recognize']
>
type KnowledgePipelineCoordinator = ReturnType<typeof createKnowledgePipelineCoordinator>

/** Keep the model port live: managed mode and per-account limits change after startup. */
export function createKnowledgeSourceModel(
  knowledge: Pick<
    KnowledgePipelineOwner,
    | 'complete'
    | 'prepareLearning'
    | 'vision'
    | 'modelIdentity'
    | 'modelMinimumIntervalMs'
    | 'learningPolicy'
    | 'modelMode'
    | 'receptionBusy'
  >,
): KnowledgeModelPort {
  return {
    complete: knowledge.complete,
    // Never resolve this at assembly time: the runtime's model is installed
    // asynchronously by the backend and local Key must stay on the legacy path.
    get prepareLearning() {
      return knowledge.prepareLearning
    },
    vision: knowledge.vision,
    identity: knowledge.modelIdentity,
    minimumIntervalMs: knowledge.modelMinimumIntervalMs,
    learningPolicy: knowledge.learningPolicy,
    modelMode: knowledge.modelMode,
    receptionBusy: knowledge.receptionBusy,
  }
}

/**
 * Assembles collection, source import/learning and the daily check behind the single pipeline.
 * Read callbacks stay lazy because backend readiness and platform products are wired later.
 */
export function createKnowledgePipelineAssembly(options: {
  workspaceId: string
  repository: KnowledgeRepository
  knowledge: KnowledgePipelineOwner
  provider: KnowledgeCollectionProvider
  xianyuCatalog?: XianyuCatalogPort
  jdProvider?: Pick<KnowledgeCollectionProvider, 'collectProducts' | 'readProductImage'> &
    Pick<KnowledgeCollectorOptions['provider'], 'identity'>
  assertActive(): void
  getStore(storeId: string): { id: string; platform: string; storeName?: string } | undefined
  conversations(): Conversation[]
  dailyAvailable(): boolean
  dailyStores(): string[]
  changed(): void
  onJdCollectionLog?: KnowledgeCollectorOptions['onJdCollectionLog']
  recognizeImage?: KnowledgeImageRecognizer
  pipeline?: KnowledgePipelineCoordinator
  simulationSources?: Parameters<typeof createKnowledgeSourcePipeline>[0]['simulationSources']
}) {
  const pipeline = options.pipeline ?? createKnowledgePipelineCoordinator()
  const xianyu = options.xianyuCatalog && createXianyuCollectionProvider(options.xianyuCatalog)
  const sourceFor = (storeId: string) => {
    const platform = options.getStore(storeId)?.platform
    if (platform === 'pdd-web') return options.provider
    if (platform === 'xianyu' && xianyu) return xianyu
    if (platform === 'jd' && options.jdProvider) return options.jdProvider
    throw Error('店铺不存在或该平台尚未接入商品采集')
  }
  pipeline.register(
    createKnowledgeCollector({
      repository: options.repository,
      supportsXianyu: Boolean(xianyu),
      supportsJd: Boolean(options.jdProvider),
      provider: {
        identity: (id, diagnostics) => {
          const source = sourceFor(id)
          return diagnostics ? source.identity(id, true) : source.identity(id)
        },
        collectProducts: (input) => sourceFor(input.identity.storeId).collectProducts(input),
      },
      readImage: (input) => sourceFor(input.identity.storeId).readProductImage(input),
      onJdCollectionLog: options.onJdCollectionLog,
      assertActive: options.assertActive,
      getStore: options.getStore,
      changed: options.changed,
    }),
  )
  pipeline.register(
    createKnowledgeSourcePipeline({
      repository: options.repository,
      imageOcr: createKnowledgeImageOcr({
        repository: options.repository,
        assertActive: options.assertActive,
        assertStore: options.knowledge.assertStore,
        recognize: options.recognizeImage,
      }),
      assertStore: options.knowledge.assertStore,
      getStore: options.getStore,
      model: createKnowledgeSourceModel(options.knowledge),
      assertActive: options.assertActive,
      changed: options.changed,
      chats: options.conversations,
      simulationSources: options.simulationSources,
      chooseFiles: async () => {
        const result = await dialog.showOpenDialog({
          title: '选择知识资料',
          properties: ['openFile', 'multiSelections'],
          filters: [
            {
              name: '知识资料',
              extensions: [
                'pdf',
                'docx',
                'xlsx',
                'csv',
                'txt',
                'md',
                'png',
                'jpg',
                'jpeg',
                'webp',
                'gif',
                'bmp',
                'json',
              ],
            },
          ],
        })
        options.assertActive()
        if (result.canceled) return []
        if (result.filePaths.length > 100) throw Error('一次最多100份资料')
        return Promise.all(
          result.filePaths.map(async (file) => {
            const info = await stat(file)
            if (!info.isFile() || info.size > 100 * 1024 * 1024)
              throw Error('仅接受100MB以内普通文件')
            return { name: path.basename(file), bytes: await readFile(file) }
          }),
        )
      },
    }),
  )
  options.knowledge.setPipeline(pipeline)
  const daily = createKnowledgeDailyCheck({
    repository: options.repository,
    available: options.dailyAvailable,
    stores: options.dailyStores,
    start: (storeId, bindingIds) =>
      pipeline.request({ action: 'start', kind: 'daily-check', storeId, bindingIds }),
  })
  return { pipeline, daily }
}
