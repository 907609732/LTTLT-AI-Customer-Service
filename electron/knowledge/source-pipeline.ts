import type { KnowledgeRepository } from './repository'
import type { KnowledgeCompletionMetadata, KnowledgeModelPort } from '../knowledge-runtime'
import type { KnowledgePipelineHandler } from './pipeline'
import type { Conversation } from '../../src/shared/contracts/backend'
import { createKnowledgeImporter } from './imports'
import { createKnowledgeLearner } from './learning'
import { createKnowledgeImageTraining } from './image-training'
import { createKnowledgeProductLearning } from './product-learning'
import type { createKnowledgeImageOcr } from './image-ocr'
import { productRawView } from '../../src/shared/knowledge/product-raw-material'
import {
  buildProductTrainingInput,
  PRODUCT_TRAINING_PROMPT,
} from '../../src/shared/knowledge/product-training-input'
export function createKnowledgeSourcePipeline(options: {
  repository: KnowledgeRepository
  model: KnowledgeModelPort
  assertStore?(storeId: string): void
  getStore?(storeId: string): { id: string; platform: string; storeName?: string } | undefined
  assertActive(): void
  changed(): void
  chooseFiles(): Promise<{ name: string; bytes: Uint8Array }[]>
  /**
   * 源码 GM 登记的模拟店固定样例。调用方必须先校验源码模式与登记元数据，
   * 这里只负责复用现有 importer 登记来源，不打开文件选择或访问真实平台。
   */
  simulationSources?(storeId: string): {
    platform: string
    fixture: string
    label: string
    files: { name: string; bytes: Uint8Array }[]
  }
  chats(): Conversation[]
  imageOcr?: ReturnType<typeof createKnowledgeImageOcr>
}): KnowledgePipelineHandler {
  const importer = createKnowledgeImporter(options),
    learner = createKnowledgeLearner({
      ...options,
      ocrText: options.imageOcr?.read,
      recognizeImages: options.imageOcr?.recognize,
    }),
    productLearning = createKnowledgeProductLearning(options),
    imageTraining = createKnowledgeImageTraining(options)
  let closed = false
  const active = () => {
    if (closed) throw Error('资料服务已关闭')
    options.assertActive()
  }
  return {
    handles(input) {
      return (
        [
          'simulation-sources',
          'choose-sources',
          'product-estimate',
          'product-start',
          'recognize-images',
          'preview-import',
          'archive-chat',
          'store-materials',
          'save-image-descriptions',
          'train-image-description',
          'train-product-knowledge',
          'product-training-read',
          'product-training-save',
          'product-training-approve',
          'product-training-withdraw',
          'review-targets',
          'estimate',
          'resolve-uncertain',
          'retry-received',
        ].includes(input.action) ||
        (input.action === 'start' && ['import', 'learn'].includes(input.kind)) ||
        ('jobId' in input &&
          ['learn', 'import'].includes(options.repository.getJob(input.jobId)?.kind ?? ''))
      )
    },
    async capabilities() {
      active()
      return { import: true, learn: true }
    },
    async request(input) {
      active()
      options.assertStore?.(input.storeId)
      if (input.action === 'product-estimate') return productLearning.estimate(input)
      if (input.action === 'product-start')
        return productLearning.start(input.storeId, input.bindingId, input.estimateId)
      if ('jobId' in input && productLearning.owns(input.jobId)) {
        if (input.action === 'product-collect-questions')
          return productLearning.collectQuestions(
            input.storeId,
            input.jobId,
            input.expectedRevision,
          )
        if (input.action === 'product-review-read')
          return productLearning.humanReview.read(input.storeId, input.jobId)
        if (input.action === 'product-review-save') return productLearning.humanReview.save(input)
        if (input.action === 'product-review-complete') return productLearning.completeReview(input)
        if (input.action === 'product-review-auto-fill')
          return productLearning.autoFillReview(input)
        if (input.action === 'product-review-organize') return productLearning.organizeReview(input)
        if (input.action === 'product-review-organize-read')
          return productLearning.organizeRead(input.storeId, input.jobId)
        if (input.action === 'product-review-organize-save')
          return productLearning.organizeSave(input)
        if (input.action === 'product-review-organize-approve')
          return productLearning.organizeApprove(input)
        if (input.action === 'product-review-organize-withdraw')
          return productLearning.organizeWithdraw(input)
        if (input.action === 'pause') return productLearning.pause(input.storeId, input.jobId)
        if (input.action === 'resume') return productLearning.resume(input.storeId, input.jobId)
        if (input.action === 'cancel') return productLearning.cancel(input.storeId, input.jobId)
        if (input.action === 'resolve-uncertain')
          return productLearning.resolveUncertain(input.storeId, input.jobId, input.decision)
        if (input.action === 'retry-received')
          return productLearning.retryReceived(input.storeId, input.jobId)
      }
      if (input.action === 'product-training-read')
        return productLearning.trainingRead(input.storeId, input.bindingId)
      if (input.action === 'product-training-save') return productLearning.trainingSave(input)
      if (input.action === 'product-training-approve') return productLearning.trainingApprove(input)
      if (input.action === 'product-training-withdraw')
        return productLearning.trainingWithdraw(input)
      if (input.action === 'recognize-images') {
        if (!options.imageOcr) throw Error('本机图片文字识别尚未接入')
        return options.imageOcr.recognize(input.storeId, input.bindingIds, input.sourceIds)
      }
      if (input.action === 'save-image-descriptions') {
        if (options.repository.getBinding(input.bindingId)?.storeId !== input.storeId)
          throw Error('商品不属于当前店铺')
        return imageTraining.save(input.bindingId, input.items)
      }
      if (input.action === 'train-image-description') {
        const binding = options.repository.getBinding(input.bindingId)
        if (binding?.storeId !== input.storeId) throw Error('商品不属于当前店铺')
        const material = options.repository.imageTrainingMaterial(input.bindingId, input.sourceId)
        if (
          (input.expectedSourceRevision !== undefined &&
            input.expectedSourceRevision !== material.revision) ||
          (input.expectedAssetId !== undefined && input.expectedAssetId !== material.assetId)
        )
          throw Error('平台图片已更新，请重新核对后训练')
        // 首期本机拼多多统一进入持久图片任务；其他已存在的学习路径保持兼容及审核边界。
        if (
          binding &&
          options.model.modelMode?.() === 'local' &&
          options.getStore?.(binding.storeId)?.platform === 'pdd-web'
        )
          return productLearning.trainSingle(input.bindingId, input.sourceId)
        return imageTraining.train(input.bindingId, input.sourceId)
      }
      if (input.action === 'simulation-sources') {
        if (!options.simulationSources) throw Error('模拟样例读取仅在源码调试模式可用')
        const sample = options.simulationSources(input.storeId)
        active()
        if (!sample.files.length) throw Error('模拟样例没有可导入资料')
        const sourceIds = importer.registerFiles(input.storeId, sample.files)
        active()
        return {
          sourceIds,
          platform: sample.platform,
          fixture: sample.fixture,
          label: sample.label,
          files: sample.files.length,
        }
      }
      if (input.action === 'choose-sources') {
        const files = await options.chooseFiles()
        active()
        return { sourceIds: importer.registerFiles(input.storeId, files, input.bindingId) }
      }
      if (input.action === 'preview-import')
        return importer.preview(input.storeId, input.sourceIds, input.bindingIds ?? [])
      if (input.action === 'archive-chat') {
        if (input.from > input.to) throw Error('聊天起止日期无效')
        const chats = options.chats().filter((c) => c.storeId === input.storeId)
        let textCount = 0,
          mediaCount = 0
        const times: number[] = []
        const files = chats.flatMap((chat) => {
          const ranged = chat.messages.filter((m) => m.ts >= input.from && m.ts <= input.to)
          mediaCount += ranged.filter((m) => m.type && m.type !== 'text').length
          const messages = ranged.filter(
            (m) =>
              ['buyer', 'seller'].includes(m.from) &&
              (!m.type || m.type === 'text') &&
              m.content.trim(),
          )
          textCount += messages.length
          times.push(...messages.map((m) => m.ts))
          return messages.length
            ? [
                {
                  name: `归档-${chat.uid.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 100)}.json`,
                  bytes: Buffer.from(JSON.stringify(messages)),
                },
              ]
            : []
        })
        const sourceIds = importer.registerFiles(input.storeId, files)
        return {
          sourceIds,
          range: `本机归档${files.length}个会话、${textCount}条文字，${mediaCount}条媒体未转写；实际文字时间：${times.length ? new Date(Math.min(...times)).toLocaleString() + ' 至 ' + new Date(Math.max(...times)).toLocaleString() : '无'}。每会话现有归档最多100条；不代表平台全部历史。`,
        }
      }
      if (input.action === 'review-targets')
        return {
          targets: Object.fromEntries(
            input.entryIds.map((id) => {
              const entry = options.repository.getEntry(id)
              if (!entry) throw Error('审核条目不存在')
              const scope = entry.draft.scope
              const bindings =
                scope.kind === 'canonical'
                  ? options.repository.listBindings(scope.canonicalId)
                  : scope.kind === 'binding'
                    ? [options.repository.getBinding(scope.bindingId)].filter((b) => b !== null)
                    : []
              return [
                id,
                bindings.length
                  ? bindings
                      .map(
                        (b) => `${b.storeId}/${b.productId}${b.skuId ? ' · SKU ' + b.skuId : ''}`,
                      )
                      .join('、')
                  : scope.kind === 'store'
                    ? `店铺 ${scope.storeId}`
                    : '通用模板',
              ]
            }),
          ),
        }
      if (input.action === 'store-materials')
        return {
          sourceIds: options.repository
            .listSources({ storeId: input.storeId })
            .filter((s) => !s.bindingId && !s.label.startsWith('原文件：'))
            .map((s) => s.id),
        }
      if (input.action === 'estimate')
        return learner.estimate(input.storeId, input.bindingIds, input.sourceIds)
      if (input.action === 'start') {
        if (input.kind === 'import') {
          if (!input.estimateId) throw Error('请先预览导入范围')
          return importer.apply(input.estimateId, input.storeId)
        }
        return learner.start(
          input.storeId,
          input.bindingIds ?? [],
          input.sourceIds ?? [],
          input.estimateId,
        )
      }
      if (input.action === 'pause')
        return (
          options.repository.getJob(input.jobId)?.kind === 'import' ? importer : learner
        ).pause(input.storeId, input.jobId)
      if (input.action === 'cancel')
        return (
          options.repository.getJob(input.jobId)?.kind === 'import' ? importer : learner
        ).cancel(input.storeId, input.jobId)
      if (input.action === 'resume')
        return (
          options.repository.getJob(input.jobId)?.kind === 'import' ? importer : learner
        ).resume(input.storeId, input.jobId)
      if (input.action === 'resolve-uncertain')
        return learner.resolveUncertain(input.storeId, input.jobId, input.decision)
      if (input.action === 'retry-received')
        return learner.retryReceived(input.storeId, input.jobId)
      if (input.action === 'train-product-knowledge') {
        const binding = options.repository.getBinding(input.bindingId)
        if (!binding?.active) throw Error('商品绑定不存在或已解除')
        // 该训练预览只走本机 Key；托管学习仍必须经估算与策略核准的正式流程。
        if (options.model.modelMode?.() !== 'local') throw Error('该训练预览仅支持本机 Key 模式')
        const bindingIds = new Set(
          options.repository
            .listBindings()
            .filter((row) => row.storeId === binding.storeId && row.productId === binding.productId)
            .map((row) => row.id),
        )
        const views = options.repository
          .listSources({ storeId: binding.storeId })
          .filter((source) => source.bindingId && bindingIds.has(source.bindingId))
          .flatMap((source) => {
            const view = productRawView(source)
            return view
              ? [{ json: view.json, removed: view.removed, updatedAt: view.updatedAt }]
              : []
          })
        // 图片说明以知识条目形式保存，不写回图片来源；按 imagePath 合并进训练 JSON 的 text。
        const descriptions: Record<string, string> = {}
        for (const id of bindingIds)
          for (const row of options.repository.listImageTrainingDescriptions(id))
            descriptions[row.imagePath] = row.description
        const productJson = buildProductTrainingInput(views, descriptions)
        if (!productJson) throw Error('暂无可用于训练的商品原始资料')
        let completion: KnowledgeCompletionMetadata = { finishReason: 'unknown' }
        // 只读取完成原因及字符计数，不把推理正文当作知识，也不自动重发付费请求。
        const completionError = () => {
          if (completion.finishReason === 'length')
            return Error(
              '模型输出达到32768 token上限（含思考与正文），未取得完整知识库，训练稿未保存。',
            )
          if (completion.finishReason === 'content_filter')
            return Error('模型服务拦截了本次输出，未返回可用知识库，训练稿未保存。')
          return Error(
            completion.response?.reasoningChars
              ? '模型只返回了思考内容，没有知识库正文，训练稿未保存；请检查当前模型服务的输出预算后重试。'
              : '模型未返回知识库正文，训练稿未保存；请检查当前模型服务后重试。',
          )
        }
        let content: string
        try {
          content = await options.model.complete({
            messages: [{ role: 'user', content: `${PRODUCT_TRAINING_PROMPT}\n${productJson}` }],
            // 用户指定32768总输出预算并保留服务商默认思考；不能把思考正文充作知识结果。
            purpose: 'learning',
            localLearningThinking: 'provider-default',
            maxTokens: 32768,
            // 此入口按用户选择取消本地资料输入预算；不裁剪JSON，容量错误由当前服务商返回。
            localInputBudget: 'unlimited',
            // 训练需等待模型完整返回，不设置本地超时。
            timeoutMs: 0,
            onCompletionMetadata: (metadata) => {
              completion = metadata
            },
          })
        } catch (error) {
          active()
          if (error instanceof Error && error.message === 'ai_empty_content')
            throw completionError()
          throw error
        }
        active()
        // 非空正文也可能被供应商截断或过滤；不能将半份结果保存成成功训练稿。
        if (
          !content.trim() ||
          completion.finishReason === 'length' ||
          completion.finishReason === 'content_filter'
        )
          throw completionError()
        // 训练稿作为可审核记录保存；保存不等于通过审核或进入正式知识。
        productLearning.saveTraining(binding.storeId, binding.id, content)
        return { content }
      }
      throw Error('资料操作不受支持')
    },
    removeStore(storeId) {
      options.imageOcr?.removeStore(storeId)
      importer.removeStore(storeId)
      learner.removeStore(storeId)
      productLearning.removeStore(storeId)
    },
    async quiesceStore(storeId) {
      const results = await Promise.allSettled([
        importer.quiesceStore(storeId),
        learner.quiesceStore(storeId),
      ])
      const errors = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      )
      if (errors.length) throw new AggregateError(errors, '资料任务未能完全停止')
    },
    dispose() {
      options.imageOcr?.dispose()
      importer.dispose()
      learner.dispose()
      productLearning.dispose()
      closed = true
    },
  }
}
