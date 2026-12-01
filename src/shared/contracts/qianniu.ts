import { z } from 'zod'
import type { ManagedState } from './managed'

export function qianniuAccessMessage(state: ManagedState) {
  if (state.active.mode !== 'managed' || state.configured.mode !== 'managed')
    return '千牛功能仅在服务端登录模式下可用'
  if (state.restartRequired) return '账号或服务端设置已更改，请重启后使用千牛功能'
  if (
    state.session.status !== 'signed_in' ||
    !state.session.account ||
    !state.session.expiresAt ||
    state.session.expiresAt <= Date.now() / 1000
  )
    return '请登录服务端后使用千牛功能'
  return ''
}

export const QIANNIU_PLATFORM_ID = 'qianniu'
export const qianniuAccountSchema = z.object({
  serviceId: z.string().trim().min(1).max(100),
  name: z.string().max(100),
  mallId: z.string().max(100),
  nativeReady: z.boolean(),
  online: z.boolean(),
})
export type QianniuAccount = z.infer<typeof qianniuAccountSchema>
export const qianniuAccountsSchema = z.array(qianniuAccountSchema).max(100)
