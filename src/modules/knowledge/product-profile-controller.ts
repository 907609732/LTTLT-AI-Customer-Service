import { computed, ref, type Ref } from 'vue'
import type { KnowledgeProductCard } from '@/shared/contracts/knowledge'
import type {
  KnowledgeProductProfile,
  KnowledgeProductProfileForm,
} from '@/shared/contracts/knowledge-product-profile'
import type { createKnowledgeClient } from './manager-service'

/**
 * The profile dialog owns only product-profile form/view state. Manager remains the
 * lifecycle owner for workspace/store leases, route leave, refresh and the Q&A editor.
 */
export function useKnowledgeProductProfile(options: {
  client: () => Pick<
    ReturnType<typeof createKnowledgeClient>,
    'productProfile' | 'saveProductProfile'
  >
  storeId: Ref<string>
  refresh(): Promise<void>
  notice: Ref<string>
  error: Ref<string>
}) {
  const profile = ref<KnowledgeProductProfile>(),
    form = ref<KnowledgeProductProfileForm>(),
    loading = ref(false),
    saving = ref(false),
    profileError = ref('')
  let generation = 0,
    baseline = ''
  const reason = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
  const dirty = computed(() => Boolean(form.value && JSON.stringify(form.value) !== baseline))
  async function close(contextChanged = false) {
    if (saving.value && !contextChanged) return false
    generation++
    profile.value = undefined
    form.value = undefined
    baseline = ''
    profileError.value = ''
    loading.value = false
    saving.value = false
    return true
  }
  async function open(row: KnowledgeProductCard) {
    if (saving.value) return
    const owner = ++generation,
      shop = options.storeId.value
    loading.value = true
    profileError.value = ''
    try {
      const next = await options.client().productProfile(shop, row.binding.id)
      if (owner !== generation || shop !== options.storeId.value) return
      if (next.storeId !== shop || next.binding.id !== row.binding.id)
        throw Error('商品资料与当前店铺不符，请刷新后重试')
      profile.value = next
      form.value = {
        title: next.title,
        specifications: next.specifications ?? '',
        manualPrice: next.manualPrice,
        notes: next.notes,
        copy: next.copy,
      }
      baseline = JSON.stringify(form.value)
    } catch (cause) {
      if (owner === generation) options.error.value = reason(cause)
    } finally {
      if (owner === generation) loading.value = false
    }
  }
  function updateForm(next: KnowledgeProductProfileForm) {
    if (profile.value && !saving.value) form.value = { ...next }
  }
  async function save() {
    if (!profile.value || !form.value || saving.value) return false
    const owner = generation,
      shop = options.storeId.value,
      current = profile.value,
      title = form.value.title.trim()
    if (!title) {
      profileError.value = '请填写商品标题'
      return false
    }
    saving.value = true
    profileError.value = ''
    let result: KnowledgeProductProfile
    try {
      result = await options.client().saveProductProfile({
        storeId: shop,
        bindingId: current.binding.id,
        expectedBindingRevision: current.binding.revision,
        expectedManualSourceId: current.manualSourceId,
        expectedManualSourceRevision: current.manualSourceRevision,
        title,
        specifications: form.value.specifications,
        manualPrice: form.value.manualPrice,
        notes: form.value.notes,
        copy: form.value.copy,
      })
    } catch (cause) {
      if (owner === generation) {
        profileError.value = reason(cause)
        saving.value = false
      }
      return false
    }
    if (owner !== generation || shop !== options.storeId.value) return false
    // The write is committed. Closing/refreshing is presentation-only and must never be
    // reported as a write failure or leave a re-submittable form.
    profile.value = result
    options.notice.value = '商品资料已保存'
    profileError.value = ''
    saving.value = false
    await close()
    try {
      await options.refresh()
    } catch (cause) {
      options.error.value = `商品资料已保存，但列表刷新失败：${reason(cause)}`
    }
    return true
  }
  async function prepareLeave() {
    if (saving.value || dirty.value) {
      profileError.value = saving.value
        ? '正在保存商品资料，请稍候再切换'
        : '商品资料有未保存修改，请先保存或取消'
      return false
    }
    return close()
  }
  function setError(message: string) {
    profileError.value = message
  }
  function reset() {
    void close(true)
  }
  return {
    profile,
    form,
    loading,
    saving,
    error: profileError,
    dirty,
    open,
    close,
    updateForm,
    save,
    prepareLeave,
    setError,
    reset,
  }
}
