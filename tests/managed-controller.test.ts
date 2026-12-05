import { coreTempRoot } from './helpers/core-temp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  createManagedController,
  validateModelSource,
  type ManagedSessionFactory,
} from '../electron/managed-controller'
import { defaultModelSource } from '../src/shared/contracts/managed'

const factory = createRequire(import.meta.url)(
  path.resolve('vendor/lingtu-runtime/electron/managed-session.cjs'),
) as ManagedSessionFactory
const disposals: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose()
  vi.useRealTimers()
})

function fixture(mode: 'local' | 'managed' = 'managed') {
  const rootDir = fs.mkdtempSync(path.join(coreTempRoot(), 'yunduo-managed-'))
  disposals.push(() => {
    const resolved = path.resolve(rootDir)
    if (
      path.dirname(resolved) !== path.resolve(coreTempRoot()) ||
      !path.basename(resolved).startsWith('yunduo-managed-')
    )
      throw new Error('Refusing cleanup outside the managed test directory')
    fs.rmSync(resolved, { recursive: true, force: true })
  })
  const source = {
    mode,
    apiOrigin: 'https://api.managed.test',
    portalOrigin: 'https://account.managed.test',
  }
  fs.writeFileSync(path.join(rootDir, 'model-source.json'), JSON.stringify(source))
  const key = randomBytes(32)
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString(value: string) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
    },
    decryptString(value: Buffer) {
      const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12))
      cipher.setAuthTag(value.subarray(12, 28))
      return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8')
    },
  }
  let userId = 1
  let chatError = ''
  let remaining = 19
  let vision = false
  let productTools = false
  let summaryAborted = false
  let summaryHangs = false
  const expiry = Math.floor(Date.now() / 1000) + 3600
  const calls: { url: string; body: Record<string, unknown> | null; bearer: string | null }[] = []
  const submitted = vi.fn()
  const browser = vi.fn(async () => {})
  const stopAi = vi.fn()
  const fetchImpl: typeof fetch = async (url, init) => {
    const endpoint = new URL(String(url)).pathname
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    calls.push({ url: String(url), body, bearer: new Headers(init?.headers).get('Authorization') })
    let result: unknown
    let status = 200
    if (endpoint.endsWith('/auth/device/authorize'))
      result = {
        device_code: 'fixture-device',
        user_code: 'ABCD-EFGH',
        expires_in: 600,
        interval: 1,
        verification_uri: source.portalOrigin + '/lingtu/device',
        verification_uri_complete: source.portalOrigin + '/lingtu/device?user_code=ABCD-EFGH',
      }
    else if (endpoint.endsWith('/auth/device/token') || endpoint.endsWith('/auth/refresh'))
      result = {
        access_token: 'fixture-access-secret',
        refresh_token: 'fixture-refresh-secret',
        user_id: userId,
        session_id: 'fixture-session-' + userId,
        token_type: 'Bearer',
        expires_at: expiry,
        access_expires_at: Math.floor(Date.now() / 1000) + 900,
      }
    else if (endpoint.endsWith('/me'))
      result = {
        user_id: userId,
        display_name: '测试账号' + userId,
        status: 'enabled',
        trial: { limit: 20, used: 20 - remaining, reserved: 0, remaining, expires_at: expiry },
        capabilities: {
          vision,
          model: 'managed-1',
          max_images: 4,
          product_tools_v1: productTools,
          product_stock_v1: productTools,
        },
      }
    else if (endpoint.endsWith('/chat/product-replies')) result = { stage: body?.stage }
    else if (endpoint.endsWith('/chat/completions')) {
      result = chatError
        ? { error: chatError }
        : { choices: [{ message: { content: '{"reply":"托管夹具回答"}' } }] }
      if (chatError) status = 409
    } else if (endpoint.endsWith('/chat/summaries')) {
      result = { choices: [{ message: { content: '服务端受限摘要' } }] }
      if (summaryHangs)
        await new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            summaryAborted = true
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        })
    } else if (endpoint.endsWith('/auth/logout')) result = { revoked: true }
    else if (endpoint === '/api/client/billing') result = { plans: [] }
    else throw new Error('Unexpected fixture request')
    return new Response(JSON.stringify(result), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }
  const make = () => {
    const controller = createManagedController({
      rootDir,
      factory,
      safeStorage,
      stopAi,
      changed: () => {},
      submitted,
      openExternal: browser,
      transport: { fetchImpl, openExternal: browser },
    })
    disposals.unshift(() => controller.dispose())
    return controller
  }
  return {
    rootDir,
    source,
    make,
    calls,
    submitted,
    browser,
    stopAi,
    setProductTools: (enabled: boolean) => {
      productTools = enabled
    },
    setVision: (value: boolean) => {
      vision = value
    },
    setUser: (id: number) => {
      userId = id
    },
    setError: (error: string) => {
      chatError = error
    },
    setRemaining: (value: number) => {
      remaining = value
    },
    setSummaryHang: (value: boolean) => {
      summaryHangs = value
    },
    summaryAborted: () => summaryAborted,
  }
}

describe('托管账号和模式隔离', () => {
  it('preserves server-authorized vision on a configured connection alias', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.setVision(true)
    const login = f.make()
    await login.execute('managed-login', {})
    await vi.advanceTimersByTimeAsync(1100)
    login.dispose()
    const controller = f.make()
    await controller.init()
    expect(controller.snapshot().session.account?.capabilities).toMatchObject({
      vision: true,
      model: 'managed-1',
    })
    f.setVision(false)
    await controller.execute('managed-refresh', {})
    expect(controller.snapshot().session.account?.capabilities?.vision).toBe(false)
  })
  it('按服务端授权执行商品工具轮次，余量耗尽后仍能结算原请求', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const login = f.make()
    await login.execute('managed-login', {})
    await vi.advanceTimersByTimeAsync(1100)
    login.dispose()
    const controller = f.make()
    await controller.init()
    const client_request_id = '2aa2389b-4144-429f-833b-976988790aaa'
    const messages = [{ role: 'user' as const, content: '模拟查询' }]
    const start = {
      stage: 'start' as const,
      client_request_id,
      messages,
      product_codes: [],
      requires_details: false,
    }
    const options = { traceId: 'fixture-trace' }
    await expect(controller.productReply(start, options)).rejects.toMatchObject({
      code: 'model_not_ready',
    })
    expect(f.calls.filter((call) => call.url.endsWith('/chat/product-replies'))).toHaveLength(0)
    f.setProductTools(true)
    await controller.execute('managed-refresh', {})
    expect(controller.snapshot().session.account?.capabilities).toMatchObject({
      productTools: true,
      productStock: true,
    })
    await expect(controller.productReply(start, options)).resolves.toEqual({ stage: 'start' })
    f.setRemaining(0)
    await controller.execute('managed-refresh', {})
    await expect(controller.productReply(start, options)).rejects.toThrow('次数')
    await expect(
      controller.productReply(
        {
          stage: 'finish',
          client_request_id,
          messages,
          results: [{ tool_call_id: 'call1', content: '模拟结果' }],
        },
        options,
      ),
    ).resolves.toEqual({ stage: 'finish' })
    const requests = f.calls.filter((call) => call.url.endsWith('/chat/product-replies'))
    expect(requests.map((call) => call.body?.client_request_id)).toEqual([
      client_request_id,
      client_request_id,
    ])
    expect(requests.every((call) => call.bearer === 'Bearer fixture-access-secret')).toBe(true)
    expect(f.submitted.mock.calls.map(([id]) => id)).toEqual(['fixture-trace', 'fixture-trace'])
  })
  it('额度耗尽仍能读取充值与团队业务，AI生成继续拒绝', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.setRemaining(0)
    const login = f.make()
    await login.execute('managed-login', {})
    await vi.advanceTimersByTimeAsync(1100)
    login.dispose()
    const controller = f.make()
    await controller.init()
    expect(() => controller.ready()).toThrow('次数已用完。请点击左下角「添加客服」')
    await expect(controller.serviceRequest('/billing')).resolves.toEqual({ plans: [] })
  })
  it.each([
    'https://evil.test/billing/plans',
    '/billing/../auth/logout',
    '/billing/plans?x=1',
    '/admin',
    '//billing/plans',
  ])(
    '团队和计费请求仅在主进程使用现有授权，拒绝任意路径和账号切换后的请求 [%s]',
    async (endpoint) => {
      vi.useFakeTimers()
      const f = fixture()
      const login = f.make()
      await login.execute('managed-login', {})
      await vi.advanceTimersByTimeAsync(1100)
      login.dispose()
      const controller = f.make()
      await controller.init()
      const request = Reflect.get(controller, 'serviceRequest') as (
        endpoint: string,
        options?: { method?: string; body?: unknown },
      ) => Promise<unknown>
      expect(typeof request).toBe('function')
      await expect(request('/billing')).resolves.toEqual({ plans: [] })
      expect(f.calls.at(-1)?.bearer).toBe('Bearer fixture-access-secret')
      expect(JSON.stringify(controller.snapshot())).not.toContain('secret')
      const count = f.calls.length

      await expect(request(endpoint)).rejects.toThrow()

      expect(f.calls).toHaveLength(count)
      await controller.execute('managed-logout', {})
      await expect(request('/billing')).rejects.toThrow()
    },
  )
  it.each([
    'http://api.example.com',
    'http://127.0.0.1.evil.test:3000',
    'http://localhost:3000',
    'http://127.0.0.1',
    'https://user:password@api.example.com',
    'https://api.example.com/path',
    'https://api.example.com/?token=x',
  ])('默认保持本机模式，不恢复远程会话；仅为数字回环地址放行 HTTP [%s]', async (apiOrigin) => {
    expect(defaultModelSource.mode).toBe('local')

    expect(() => validateModelSource({ ...defaultModelSource, apiOrigin })).toThrow()

    expect(
      validateModelSource({ ...defaultModelSource, apiOrigin: 'http://127.0.0.1:3000' }).apiOrigin,
    ).toBe('http://127.0.0.1:3000')
    const localSession = factory.createManagedSession({
      origin: 'http://127.0.0.1:3000',
      portalOrigin: 'http://127.0.0.1:3000',
      credentialFile: path.join(coreTempRoot(), 'unused-local-session.enc'),
    })
    expect(localSession.snapshot()).toMatchObject({ status: 'signed_out' })
    localSession.dispose()
    const f = fixture('local')
    const controller = f.make()
    await controller.init()
    expect(f.calls).toHaveLength(0)
    expect(controller.dataDir).toBe(f.rootDir)
    expect(controller.partitionNamespace).toBe('yunduo-local')
    await controller.execute('save-model-source', { ...f.source, mode: 'managed' })
    expect(controller.snapshot().restartRequired).toBe(true)
    expect(f.calls).toHaveLength(0)
    expect(() => controller.ready()).toThrow('重启')
  })

  it('真实设备授权协议、加密持久化与恢复不泄漏 token，首次登录要求切换账号工作区', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const controller = f.make()
    await controller.execute('managed-login', {})
    expect(controller.snapshot().session.status).toBe('authorizing')
    expect(f.browser).toHaveBeenCalledWith(
      'https://account.managed.test/lingtu/device?user_code=ABCD-EFGH',
    )
    await vi.advanceTimersByTimeAsync(1100)
    expect(controller.snapshot().session.account?.userId).toBe(1)
    expect(controller.snapshot().restartRequired).toBe(true)
    expect(() => controller.ready()).toThrow('重启')
    expect(JSON.stringify(controller.snapshot())).not.toContain('secret')
    const authDirectory = path.join(
      f.rootDir,
      'managed-auth',
      fs.readdirSync(path.join(f.rootDir, 'managed-auth'))[0]!,
    )
    expect(
      fs
        .readFileSync(path.join(authDirectory, 'session.enc'))
        .includes(Buffer.from('fixture-refresh-secret')),
    ).toBe(false)
    controller.dispose()
    const restored = f.make()
    await restored.init()
    expect(restored.snapshot().restartRequired).toBe(false)
    expect(restored.snapshot().session.status).toBe('signed_in')
    expect(() => restored.ready()).not.toThrow()
    expect(restored.dataDir).toBe(controller.dataDir)
    expect(restored.dataDir).toBe(f.rootDir)
    expect(restored.partitionNamespace).toBe('yunduo-local')
  })

  it('聊天只走受限客户端协议；提交证据对应真实聊天 fetch，不对未知结果自动重试', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const login = f.make()
    await login.execute('managed-login', {})
    await vi.advanceTimersByTimeAsync(1100)
    login.dispose()
    const controller = f.make()
    await controller.init()
    const payload = {
      client_request_id: 'fixture-request-1',
      messages: [{ role: 'user', content: '物流不动了' }],
    }
    await controller.chat(payload, { traceId: 'fixture-trace' })
    const chatCalls = f.calls.filter((call) => call.url.endsWith('/chat/completions'))
    expect(chatCalls).toHaveLength(1)
    expect(chatCalls[0]?.body).toEqual(payload)
    expect(chatCalls[0]?.bearer).toBe('Bearer fixture-access-secret')
    expect(JSON.stringify(chatCalls[0]?.body)).not.toContain('fixture-trace')
    expect(f.submitted).toHaveBeenCalledTimes(1)
    expect(f.submitted).toHaveBeenCalledWith(
      'fixture-trace',
      '/api/client/chat/completions',
      expect.any(String),
    )
    f.setError('request_uncertain')
    await expect(
      controller.chat({ ...payload, client_request_id: 'fixture-request-2' }, {}),
    ).rejects.toMatchObject({ code: 'request_uncertain' })
    expect(f.calls.filter((call) => call.url.endsWith('/chat/completions'))).toHaveLength(2)
  })

  it('内部摘要只走独立认证端点，携带真实提交证据且不触碰回复接口', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const login = f.make()
    await login.execute('managed-login', {})
    await vi.advanceTimersByTimeAsync(1100)
    login.dispose()
    const controller = f.make()
    await controller.init()
    const input = {
      parent_request_id: '12345678-1234-4234-8234-123456789abc',
      history: JSON.stringify({ earlierMessages: [{ from: 'buyer', content: '合成历史' }] }),
      max_tokens: 200,
    }
    await expect(controller.summarize(input, 'summary-trace')).resolves.toBe('服务端受限摘要')
    const summaries = f.calls.filter((call) => call.url.endsWith('/chat/summaries'))
    expect(summaries).toHaveLength(1)
    expect(summaries[0]?.body).toEqual(input)
    expect(summaries[0]?.bearer).toBe('Bearer fixture-access-secret')
    expect(f.calls.filter((call) => call.url.endsWith('/chat/completions'))).toHaveLength(0)
    expect(f.submitted).toHaveBeenCalledWith(
      'summary-trace',
      '/api/client/chat/summaries',
      expect.any(String),
    )
    expect(JSON.stringify(summaries[0]?.body)).not.toContain('summary-trace')
  })

  it('内部摘要受预算、父请求标识与登录状态约束，登出即取消进行中的摘要', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const login = f.make()
    await login.execute('managed-login', {})
    await vi.advanceTimersByTimeAsync(1100)
    login.dispose()
    const controller = f.make()
    await controller.init()
    const base = {
      parent_request_id: '12345678-1234-4234-8234-123456789abc',
      history: JSON.stringify({ earlierMessages: [{ from: 'buyer', content: '合成历史' }] }),
      max_tokens: 200,
    }
    const before = f.calls.length
    for (const invalid of [
      { ...base, parent_request_id: '../summary' },
      { ...base, parent_request_id: '1234' },
      { ...base, history: 'x'.repeat(96 * 1024 + 1) },
      { ...base, max_tokens: 8000 },
      { ...base, max_tokens: 0 },
      { ...base, system_prompt: '伪造规则' },
    ])
      await expect(controller.summarize(invalid as never)).rejects.toThrow()
    expect(f.calls).toHaveLength(before)

    f.setSummaryHang(true)
    const pending = controller.summarize(base, 'summary-trace')
    await vi.advanceTimersByTimeAsync(1)
    await controller.execute('managed-logout', {})
    await expect(pending).rejects.toThrow()
    expect(f.summaryAborted()).toBe(true)
    await expect(controller.summarize(base)).rejects.toThrow('登录')
  })

  it('切换账号后共用本机工作区，AI 需重启但旧数据保留', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const login = f.make()
    await login.execute('managed-login', {})
    await vi.advanceTimersByTimeAsync(1100)
    login.dispose()
    const first = f.make()
    await first.init()
    fs.mkdirSync(first.dataDir, { recursive: true })
    fs.writeFileSync(path.join(first.dataDir, 'shared-workspace.txt'), 'local fixture')
    f.setUser(2)
    await first.execute('managed-login', {})
    await vi.advanceTimersByTimeAsync(1100)
    expect(first.snapshot().session.account?.userId).toBe(2)
    expect(first.canAccessWorkspace()).toBe(true)
    expect(() => first.ready()).toThrow('重启')
    first.dispose()
    const second = f.make()
    await second.init()
    expect(second.dataDir).toBe(first.dataDir)
    expect(second.partitionNamespace).toBe(first.partitionNamespace)
    expect(fs.existsSync(path.join(second.dataDir, 'shared-workspace.txt'))).toBe(true)
    expect(second.canAccessWorkspace()).toBe(true)
    expect(() => second.ready()).not.toThrow()
    await second.execute('managed-logout', {})
    expect(second.snapshot().session.status).toBe('signed_out')
    expect(second.canAccessWorkspace()).toBe(true)
    expect(() => second.ready()).toThrow('登录')
  })
})
