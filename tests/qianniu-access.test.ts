import { expect, it } from 'vitest'
import { emptyManagedState } from '../src/shared/contracts/managed'
import { qianniuAccessMessage } from '../src/shared/contracts/qianniu'
import { QianniuService } from '../message-addons/qianniu-message-addon/service'

it('千牛仅允许当前有效的服务端会话，与模型试用余额无关', () => {
  const state = emptyManagedState()
  state.session.status = 'signed_in'
  state.session.account = {
    userId: 1,
    displayName: 'test',
    trial: { limit: 0, used: 0, remaining: 0, reserved: 0, expiresAt: 0 },
  }
  state.session.expiresAt = Date.now() / 1000 + 60
  expect(qianniuAccessMessage(state)).toContain('仅在服务端')
  state.active.mode = state.configured.mode = 'managed'
  expect(qianniuAccessMessage(state)).toBe('')
  state.restartRequired = true
  expect(qianniuAccessMessage(state)).toContain('重启')
  state.restartRequired = false
  state.session.expiresAt = 1
  expect(qianniuAccessMessage(state)).toContain('请登录')
  state.session.expiresAt = Date.now() / 1000 + 60
  state.session.status = 'offline'
  expect(qianniuAccessMessage(state)).toContain('请登录')
})
it('未获授权时在启动和请求入口拒绝访问', async () => {
  const service = new QianniuService('', '', () => {
    throw Error('未授权')
  })
  await expect(service.ensure()).rejects.toThrow('未授权')
  await expect(service.accounts()).rejects.toThrow('未授权')
})
