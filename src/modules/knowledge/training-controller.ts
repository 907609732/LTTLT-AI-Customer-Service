import { ref, type Ref } from 'vue'
import type { KnowledgeProductCard } from '@/shared/contracts/knowledge'
import type { createKnowledgeClient } from './manager-service'

export function useKnowledgeTraining(options: {
  workspace: Ref<string>
  storeId: Ref<string>
  client: () => Pick<ReturnType<typeof createKnowledgeClient>, 'query'>
  reason: (cause: unknown) => string
}) {
  const { workspace, storeId } = options
  let trainingTicket = 0
  const trainingProducts = ref<KnowledgeProductCard[]>([]),
    trainingProductId = ref(''),
    trainingSession = ref(0),
    trainingLoading = ref(false),
    trainingError = ref('')

  function selectProduct(id: string) {
    trainingProductId.value = id
    trainingError.value = ''
  }

  function reset() {
    trainingTicket++
    trainingProducts.value = []
    selectProduct('')
    trainingLoading.value = false
  }

  async function loadTrainingProducts() {
    if (!storeId.value || !workspace.value) {
      trainingProducts.value = []
      return
    }
    const id = ++trainingTicket,
      w = workspace.value,
      shop = storeId.value,
      service = options.client()
    const isCurrent = () => id === trainingTicket && workspace.value === w && storeId.value === shop
    trainingLoading.value = true
    trainingError.value = ''
    try {
      const items: KnowledgeProductCard[] = []
      let offset = 0,
        revision: number | undefined
      while (true) {
        const result = await service.query({
          type: 'products',
          page: { storeId: shop, search: '', offset, limit: 100 },
        })
        if (!isCurrent()) return
        if (revision !== undefined && revision !== result.revision)
          throw Error('商品列表已变化，请重新读取')
        revision = result.revision
        items.push(...result.items.filter((row) => row.binding.storeId === shop))
        offset += result.items.length
        if (!result.items.length || offset >= result.total) break
      }
      if (!isCurrent()) return
      trainingProducts.value = items
      // Keep an invalid preset visible: clearing it would silently change a product test to a generic test.
    } catch (cause) {
      if (isCurrent()) trainingError.value = options.reason(cause)
    } finally {
      if (id === trainingTicket) trainingLoading.value = false
    }
  }
  return {
    trainingProducts,
    trainingProductId,
    trainingSession,
    trainingLoading,
    trainingError,
    selectProduct,
    reset,
    loadTrainingProducts,
  }
}
