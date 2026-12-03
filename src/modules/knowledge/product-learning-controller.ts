import { ref, type Ref } from 'vue'
import type { ProductBinding, KnowledgeSource } from '@/shared/contracts/knowledge'
import { isKnowledgeProductProfileSource } from '@/shared/contracts/knowledge-product-profile'
import type { KnowledgeEstimate, KnowledgeOcrPreview } from '@/shared/contracts/knowledge-pipeline'
import type { createKnowledgeClient } from './manager-service'

/**
 * 商品学习/识图只负责选择范围、估算与启动任务；打开商品详情仍由 manager
 * 的单一编辑器生命周期处理，这里仅通过 selectBinding 交回明确的领域结果。
 */
export function useKnowledgeProductLearning(options: {
  client: () => Pick<ReturnType<typeof createKnowledgeClient>, 'query' | 'pipeline'>
  storeId: Ref<string>
  notice: Ref<string>
  refresh: () => Promise<void>
  selectBinding: (binding: ProductBinding, sources: KnowledgeSource[]) => void
}) {
  const estimate = ref<KnowledgeEstimate>()
  const learningSelection = ref<{ bindingIds: string[]; sourceIds: string[] }>()
  const ocrPreview = ref<KnowledgeOcrPreview>()

  const preparingLearning = ref('')
  let generation = 0
  async function learnProducts(bindings: ProductBinding[], assertScope: () => void = () => {}) {
    const owner = ++generation
    const shop = options.storeId.value
    estimate.value = undefined
    learningSelection.value = undefined
    if (!bindings.length) throw Error('请先选择商品')
    if (bindings.some((binding) => binding.storeId !== shop))
      throw Error('商品范围已变化，请重新选择')
    const service = options.client()
    const sourceIds = new Set<string>()
    let firstSources: KnowledgeSource[] = []
    const assertCurrent = () => {
      assertScope()
      if (owner !== generation || shop !== options.storeId.value)
        throw Error('学习范围已变化，请重新选择')
    }
    try {
      for (const [index, binding] of bindings.entries()) {
        preparingLearning.value = `正在准备第 ${index + 1}/${bindings.length} 件商品 · ${binding.title || binding.productId}`
        const detail = await service.query({
          type: 'detail',
          canonicalId: binding.canonicalId,
          storeId: shop,
        })
        assertCurrent()
        if (binding === bindings[0]) firstSources = detail.sources
        for (const source of detail.sources) {
          if (
            !source.removed &&
            !isKnowledgeProductProfileSource(source) &&
            (source.bindingId === binding.id ||
              detail.bindings.some(
                (row) =>
                  row.id === source.bindingId &&
                  row.storeId === shop &&
                  row.productId === binding.productId,
              ))
          )
            sourceIds.add(source.id)
        }
      }
      const selected = {
        bindingIds: [...new Set(bindings.map((binding) => binding.id))],
        sourceIds: [...sourceIds],
      }
      preparingLearning.value = `正在估算 ${bindings.length} 件商品的学习用量…`
      const result = await service.pipeline({ action: 'estimate', storeId: shop, ...selected })
      assertCurrent()
      learningSelection.value = selected
      estimate.value = result
      if (bindings.length === 1) options.selectBinding(bindings[0]!, firstSources)
    } finally {
      if (owner === generation) preparingLearning.value = ''
    }
  }

  async function learnProduct(binding: ProductBinding) {
    await learnProducts([binding])
  }
  async function recognizeProduct(binding: ProductBinding) {
    const detail = await options.client().query({
      type: 'detail',
      canonicalId: binding.canonicalId,
      storeId: binding.storeId,
    })
    const sourceIds = detail.sources
      .filter(
        (source) =>
          !source.removed &&
          !isKnowledgeProductProfileSource(source) &&
          (source.bindingId === binding.id ||
            detail.bindings.some(
              (row) => row.id === source.bindingId && row.productId === binding.productId,
            )),
      )
      .map((source) => source.id)
    ocrPreview.value = await options.client().pipeline({
      action: 'recognize-images',
      storeId: binding.storeId,
      bindingIds: [binding.id],
      sourceIds,
    })
  }

  async function startLearn() {
    if (!estimate.value || !learningSelection.value) return
    await options.client().pipeline({
      action: 'start',
      storeId: options.storeId.value,
      kind: 'learn',
      ...learningSelection.value,
      estimateId: estimate.value.estimateId,
    })
    estimate.value = undefined
    options.notice.value = learningSelection.value.bindingIds.length
      ? '学习任务已创建，完成后可到「待审核」查看草稿。'
      : '已开始学习本店通用资料'
    await options.refresh()
  }

  async function learnStore() {
    const result = await options.client().pipeline({
      action: 'store-materials',
      storeId: options.storeId.value,
    })
    if (!result.sourceIds.length) {
      options.notice.value = '本店暂无可学习的通用资料，请先通过“导入”添加资料文件。'
      return
    }
    learningSelection.value = { bindingIds: [], sourceIds: result.sourceIds }
    estimate.value = await options.client().pipeline({
      action: 'estimate',
      storeId: options.storeId.value,
      ...learningSelection.value,
    })
  }

  /** 把图片训练说明直接写入知识库（已审核），返回写入张数。 */
  async function saveImageDescriptions(
    binding: ProductBinding,
    items: { sourceId: string; description: string }[],
  ) {
    const result = await options.client().pipeline({
      action: 'save-image-descriptions',
      storeId: binding.storeId,
      bindingId: binding.id,
      items,
    })
    options.notice.value = `已写入知识库 ${result.saved} 张图片训练说明。`
    await options.refresh()
    return result
  }

  /** 单图只完成图片理解，不把模型生成或付费确认冒充内容审核。 */
  async function trainImageDescription(binding: ProductBinding, sourceId: string) {
    const result = await options.client().pipeline({
      action: 'train-image-description',
      storeId: binding.storeId,
      bindingId: binding.id,
      sourceId,
    })
    options.notice.value = `图片理解已保存，尚未发布：${result.imagePath}。请在商品综合知识包中融合并审核。`
    await options.refresh()
    return result
  }

  /** 店铺切换或工作区切换时清掉估算、选择与识图预览。 */
  function reset() {
    generation++
    preparingLearning.value = ''
    estimate.value = undefined
    learningSelection.value = undefined
    ocrPreview.value = undefined
  }

  return {
    preparingLearning,
    estimate,
    learningSelection,
    ocrPreview,
    learnProduct,
    learnProducts,
    recognizeProduct,
    startLearn,
    learnStore,
    saveImageDescriptions,
    trainImageDescription,
    reset,
  }
}
