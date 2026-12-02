import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import type { DashboardPeriod } from './dashboard'

export function useDashboard() {
  const runtime = useRuntimeStore()
  const period = ref<DashboardPeriod>('today'),
    now = ref(Date.now())
  const snapshotReadAt = ref<number | null>(null)
  const refreshing = ref(false)
  const ready = computed(() => runtime.available && Boolean(runtime.snapshot.workspaceId))
  const timer = setInterval(() => {
    now.value = Date.now()
  }, 10000)
  watch(
    () => runtime.snapshot,
    () => {
      snapshotReadAt.value = ready.value && !runtime.error ? Date.now() : null
    },
    { immediate: true },
  )
  async function refresh() {
    if (refreshing.value || !runtime.available) return
    refreshing.value = true
    try {
      await runtime.refresh()
      if (ready.value && !runtime.error) snapshotReadAt.value = Date.now()
      now.value = Date.now()
    } finally {
      refreshing.value = false
    }
  }
  const errors = computed(() => runtime.error)
  const busy = computed(() => refreshing.value || runtime.loading)
  onBeforeUnmount(() => clearInterval(timer))
  return { runtime, period, now, ready, busy, errors, snapshotReadAt, refresh }
}
