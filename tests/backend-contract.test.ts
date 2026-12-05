import { describe, expect, it } from 'vitest'
import { commandSchema, emptySnapshot, snapshotSchema } from '../src/shared/contracts/backend'

describe('本地业务契约', () => {
  it('快照只返回模型配置状态，不允许携带密钥字段', () => {
    const safe = emptySnapshot()
    const parsed = snapshotSchema.parse({
      ...safe,
      config: { ...safe.config, ai: { ...safe.config.ai, apiKey: 'fixture-secret' } },
      secrets: { apiKey: 'fixture-secret' },
    })
    expect(JSON.stringify(parsed)).not.toContain('fixture-secret')
  })
  it('拒绝任意动作、畸形工作区和额外能力字段', () => {
    const workspaceId = '41895a31-2871-4e3c-a84a-3a5e5c0f5461'
    expect(commandSchema.safeParse({ workspaceId, action: 'refresh' }).success).toBe(true)
    expect(
      commandSchema.safeParse({ workspaceId, action: 'get-vision-model-settings', values: {} })
        .success,
    ).toBe(true)
    expect(
      commandSchema.safeParse({ workspaceId, action: 'probe-vision-model', values: {} }).success,
    ).toBe(true)
    expect(
      commandSchema.safeParse({ workspaceId, action: 'save-banned-words', values: { rules: [] } })
        .success,
    ).toBe(false)
    expect(commandSchema.safeParse({ workspaceId, action: 'exec-shell', values: {} }).success).toBe(
      false,
    )
    expect(commandSchema.safeParse({ workspaceId: 'broken', action: 'refresh' }).success).toBe(
      false,
    )
    expect(
      commandSchema.safeParse({ workspaceId, action: 'refresh', arbitraryPath: 'C:/' }).success,
    ).toBe(false)
  })
  it('空状态明确为本机模式，AI 与识图默认不启用', () => {
    const value = emptySnapshot()
    expect(value.capabilities.modelMode).toBe('local')
    expect(value.capabilities.apiKeyConfigured).toBe(false)
    expect(value.config.reply.enabled).toBe(false)
    expect(value.capabilities.vision.supported).toBe(false)
    expect(value.capabilities.visionModel).toMatchObject({
      mode: 'inherit',
      status: 'inherit',
      apiKeyConfigured: false,
    })
    expect(JSON.stringify(value.capabilities.visionModel)).not.toMatch(/ciphertext|digest|apiKey:/)
  })
})

it.each(['exec-shell', 'developer-debug:gm', 'delete-database', 'send-anything'])(
  'unregistered action %s is rejected before dispatch',
  (action) => {
    expect(
      commandSchema.safeParse({
        workspaceId: '41895a31-2871-4e3c-a84a-3a5e5c0f5461',
        action,
        values: {},
      }).success,
    ).toBe(false)
  },
)
it('empty snapshot instances do not share mutable shop collections', () => {
  const first = emptySnapshot(),
    second = emptySnapshot()
  first.stores.push({
    id: 'fixture',
    storeName: 'Fixture',
    platform: 'sim-local',
    group: '',
    aiEnabled: false,
    runtime: { open: false, online: false },
  })
  expect(second.stores).toEqual([])
})
