import type { BackendSnapshot } from '../src/shared/contracts/backend'

export interface StoreReplyState {
  online: boolean
  aiEnabled: boolean
  paused?: boolean
}

export function readStoreReplyState(
  snapshot: Pick<BackendSnapshot, 'stores' | 'engine'>,
  storeId: string,
): StoreReplyState | undefined {
  const store = snapshot.stores.find((row) => row.id === storeId)
  if (!store) return
  return {
    online: store.runtime.online === true,
    aiEnabled: store.aiEnabled,
    paused: snapshot.engine[storeId]?.paused === true,
  }
}

const sendIssues = {
  missing: '发送前未找到当前店铺，未发送。',
  paused: '店铺 AI 已暂停，未发送。',
  offline: '发送前店铺连接状态为离线，未发送。',
  disabled: '发送前店铺 AI 开关为关闭，未发送。',
} as const

export function storeReplyIssue(state?: StoreReplyState) {
  if (!state) return { code: 'missing', message: sendIssues.missing } as const
  if (state.aiEnabled && state.paused)
    return { code: 'paused', message: sendIssues.paused } as const
  if (!state.online) return { code: 'offline', message: sendIssues.offline } as const
  if (!state.aiEnabled) return { code: 'disabled', message: sendIssues.disabled } as const
}
