// @vitest-environment node
import { expect, it } from 'vitest'
import { knowledgeSettingsSchema } from '../src/shared/contracts/knowledge'

/** 用户明确容量绑定完整端点/模型身份，不冒充供应商校验，也不为其它模型猜窗口。 */
it('256K按262144保存且保留用户指定来源，旧容量记录继续兼容', () => {
  const identity = JSON.stringify(['local', 'http://127.0.0.1:8788/v1', 'configured-model'])
  const settings = knowledgeSettingsSchema.parse({
    verifiedModelWindows: [
      { modelIdentity: identity, contextWindowTokens: 262144, source: 'user' },
      { modelIdentity: 'older-model', contextWindowTokens: 32768 },
    ],
  })
  expect(settings.verifiedModelWindows?.find((row) => row.modelIdentity === identity)).toEqual({
    modelIdentity: identity,
    contextWindowTokens: 262144,
    source: 'user',
  })
  expect(
    settings.verifiedModelWindows?.find((row) => row.modelIdentity === 'another-model'),
  ).toBeUndefined()
  expect(settings.verifiedModelWindows?.[1]).toEqual({
    modelIdentity: 'older-model',
    contextWindowTokens: 32768,
  })
})

it('容量及来源仍严格校验，不接受超范围、非整数或伪造来源', () => {
  for (const contextWindowTokens of [8191, 2097153, 262144.5])
    expect(
      knowledgeSettingsSchema.safeParse({
        verifiedModelWindows: [{ modelIdentity: 'm', contextWindowTokens, source: 'user' }],
      }).success,
    ).toBe(false)
  expect(
    knowledgeSettingsSchema.safeParse({
      verifiedModelWindows: [
        { modelIdentity: 'm', contextWindowTokens: 262144, source: 'guessed-from-name' },
      ],
    }).success,
  ).toBe(false)
})
