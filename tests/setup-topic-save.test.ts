import { expect, it } from 'vitest'
import { createBlankSetupDraft, createSetupRules } from '../src/modules/shops/setup-rules'
import type { ModelProfile } from '../src/shared/contracts/backend'

it('单主题更新沿用旧规则正文和其他政策，允许其他主题尚未配置', async () => {
  const oldInstruction =
    '以下是本店商家确认的客服设置；空值和null表示未知，不得推断商业承诺。style风格：soft柔和、cute可爱、practical务实、professional专业、warm热情、cool简洁克制、humorous幽默、gentle温柔。length详略：short简短、balanced适中、detailed充分；不改变既有回复字数上限。返现和补偿仅说明政策，不代表已付款或已批准操作，禁止自动支付。'
  const legacy = {
    ...createBlankSetupDraft(),
    style: 'cool',
    origins: ['原产地'],
    cutoffTime: '19:30',
  }
  const promptFor = (origins: string[]) =>
    [
      '既有客服要求',
      '<!-- lingtu-shop-setup:v1 -->',
      oldInstruction,
      JSON.stringify({ version: 1, storeId: 'a', draft: { ...legacy, origins } }).replaceAll(
        '<',
        '\u003c',
      ),
      '<!-- /lingtu-shop-setup:v1 -->',
      '既有补充说明',
    ].join('\n')
  let profile: ModelProfile = {
    id: 'owner',
    version: 1,
    name: '店铺助手-a',
    prompt: promptFor(legacy.origins),
    maxReplyChars: 123,
  }
  let revision = 1
  const rules = createSetupRules({
    assertCurrent() {},
    async execute(command) {
      if (command.action === 'list-model-profiles')
        return {
          data: {
            revision,
            profiles: [{ ...profile }],
            bindings: { a: profile.id },
            globalPrompt: '',
            globalMaxReplyChars: 200,
          },
        }
      if (command.action !== 'save-model-profile') throw Error(command.action)
      expect(command.values).toMatchObject({
        id: profile.id,
        version: profile.version,
        bindingRevision: revision,
      })
      profile = { ...profile, prompt: String(command.values!.prompt), version: profile.version + 1 }
      revision++
      return { data: profile }
    },
  })
  const draft = await rules.load('a')
  await expect(rules.saveTopic('a', 'origin', { ...draft, origins: [] })).rejects.toThrow('发货地')
  await rules.saveTopic('a', 'origin', {
    ...draft,
    origins: ['新仓库'],
    carriers: ['不应写入'],
    style: 'soft',
    maxReplyChars: 999,
  })
  expect(profile.prompt).toBe(promptFor(['新仓库']))
  expect(profile.maxReplyChars).toBe(123)
  expect(revision).toBe(2)
})
