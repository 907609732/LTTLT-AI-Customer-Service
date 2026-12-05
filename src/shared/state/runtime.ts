import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { getBackendBridge } from '../platform/backend'
import { emptySnapshot, type CommandInput } from '../contracts/backend'

/** 跨页面只共享真实快照与店铺选择，表单草稿属于各业务模块。 */
export const useRuntimeStore = defineStore('local-runtime', () => {
  const snapshot = ref(emptySnapshot()),
    loading = ref(false),
    error = ref(''),
    selected = ref('')
  const platformStoreId = ref('')
  const bridge = getBackendBridge(),
    available = Boolean(bridge)
  const onboardingSupported = ref(bridge?.onboardingPresentation === true)
  let ticket = 0,
    off: (() => void) | undefined,
    timer: ReturnType<typeof setTimeout> | undefined
  const selectedStoreId = computed({
    get: () =>
      snapshot.value.stores.some((s) => s.id === selected.value)
        ? selected.value
        : snapshot.value.selection.storeId || snapshot.value.stores[0]?.id || '',
    set: (id: string) => {
      selected.value = id
    },
  })
  const currentStore = computed(() =>
    snapshot.value.stores.find((s) => s.id === selectedStoreId.value),
  )
  let latestRefresh: Promise<void> = Promise.resolve()
  function refresh(): Promise<void> {
    latestRefresh = readSnapshot()
    return latestRefresh
  }
  async function readSnapshot(): Promise<void> {
    if (!bridge) return
    const current = ++ticket
    loading.value = true
    try {
      const next = await bridge.snapshot()
      if (current === ticket) {
        snapshot.value = next
        error.value = ''
      }
    } catch (cause) {
      if (current === ticket) error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (current === ticket) loading.value = false
    }
  }
  let waitingWrites = 0
  function scheduleRefresh(): void {
    if (timer) return
    timer = setTimeout(() => {
      timer = undefined
      if (waitingWrites) scheduleRefresh()
      else void refresh()
    }, 80)
  }
  function start(): void {
    if (!bridge || off) return
    off = bridge.subscribe(scheduleRefresh)
    void refresh()
  }
  async function run(command: CommandInput) {
    if (!bridge) throw new Error('此操作需要桌面版；浏览器仅提供界面预览')
    if (!snapshot.value.workspaceId) await refresh()
    if (!snapshot.value.workspaceId) throw new Error(error.value || '本地服务尚未就绪')
    try {
      return await bridge.execute({
        ...command,
        values: command.values ?? {},
        workspaceId: snapshot.value.workspaceId,
      })
    } finally {
      // Opening a policy editor only reads profiles. Publishing another identical snapshot
      // would invalidate the knowledge list underneath the dialog.
      if (command.action !== 'list-model-profiles') {
        await refresh()
        // 保存调用方会立即回读；订阅刷新抢先时，等持有最新票号的快照落地。
        waitingWrites++
        try {
          while (loading.value) await latestRefresh
        } finally {
          waitingWrites--
        }
      }
    }
  }
  async function presentStore(
    storeId: string,
    visible: boolean,
    layout?: 'default' | 'onboarding-login',
  ): Promise<void> {
    if (bridge) await bridge.presentStore(storeId, visible, layout)
  }
  function dispose(): void {
    ticket++
    loading.value = false
    off?.()
    off = undefined
    clearTimeout(timer)
    timer = undefined
  }
  return {
    snapshot,
    available,
    onboardingSupported,
    loading,
    error,
    selectedStoreId,
    currentStore,
    platformStoreId,
    refresh,
    run,
    start,
    dispose,
    presentStore,
  }
})
