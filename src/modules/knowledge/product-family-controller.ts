import { ref, type Ref } from 'vue'
import type { CanonicalProduct, ProductBinding } from '@/shared/contracts/knowledge'
import type { KnowledgeDetail } from '@/shared/contracts/knowledge-client'
import type { createKnowledgeClient } from './manager-service'

/**
 * 商品家族维护只持有同款创建/元数据、解绑、整体重关联和删除预览状态。
 * 草稿、审核、工作区租约和编辑器生命周期仍由 manager 唯一持有；所有请求
 * 继续经过 manager 注入的受租约保护 client()。
 */
export function useKnowledgeProductFamily(options: {
  client: () => Pick<ReturnType<typeof createKnowledgeClient>, 'query' | 'command' | 'deleteFamily'>
  storeId: Ref<string>
  detailBinding: Ref<ProductBinding | undefined>
  saveDraft(): Promise<void>
  closeEditor(): Promise<void>
  refresh(): Promise<void>
  notice: Ref<string>
}) {
  const deleteReview = ref<KnowledgeDetail>()
  const removing = ref(false)
  const addingProduct = ref(false),
    newTitle = ref(''),
    newProductId = ref(''),
    canonicalId = ref(''),
    canonicals = ref<CanonicalProduct[]>([])
  async function loadCanonicals() {
    const values: CanonicalProduct[] = []
    for (let offset = 0; ; offset += 100) {
      const result = await options
        .client()
        .query({ type: 'canonicals', page: { offset, limit: 100 } })
      values.push(...result.items)
      if (offset + result.items.length >= result.total) break
      if (!result.items.length) throw Error('共享商品分页不完整')
    }
    canonicals.value = values
  }
  async function previewDeleteFamily() {
    await options.saveDraft()
    if (!options.detailBinding.value) return
    deleteReview.value = await options.client().query({
      type: 'detail',
      canonicalId: options.detailBinding.value.canonicalId,
    })
    removing.value = false
  }
  async function confirmDeleteFamily() {
    const value = deleteReview.value
    if (!value?.canonical) return
    await options.client().deleteFamily({
      canonicalId: value.canonical.id,
      expectedRevision: value.canonical.revision,
      bindings: value.bindings.map((b) => ({ id: b.id, expectedRevision: b.revision })),
    })
    deleteReview.value = undefined
    await options.closeEditor()
    await options.refresh()
    options.notice.value = '已从全部店铺移除此同款；审核与来源历史保留，可从备份恢复。'
  }
  async function createProduct() {
    if (!newTitle.value.trim() || !newProductId.value.trim())
      throw Error('请填写商品名称和平台商品编号')
    const service = options.client()
    const canonical = canonicalId.value
      ? canonicals.value.find((c) => c.id === canonicalId.value)
      : ((await service.command({
          type: 'save-canonical',
          canonical: { title: newTitle.value, code: '' },
        })) as CanonicalProduct)
    if (!canonical) throw Error('共享商品不存在')
    await service.command({
      type: 'bind-product',
      binding: {
        canonicalId: canonical.id,
        storeId: options.storeId.value,
        productId: newProductId.value,
        title: newTitle.value,
        skuId: '',
      },
    })
    addingProduct.value = false
    newTitle.value = ''
    newProductId.value = ''
    canonicalId.value = ''
    await options.refresh()
  }
  async function removeBinding(binding: ProductBinding) {
    await options.client().command({
      type: 'unlink',
      bindingId: binding.id,
      expectedRevision: binding.revision,
    })
    options.notice.value = '已解除当前店铺商品及其SKU关联，共享内容仍保留'
    await options.closeEditor()
    await options.refresh()
  }
  return {
    deleteReview,
    removing,
    addingProduct,
    newTitle,
    newProductId,
    canonicalId,
    canonicals,
    loadCanonicals,
    previewDeleteFamily,
    confirmDeleteFamily,
    createProduct,
    removeBinding,
  }
}
