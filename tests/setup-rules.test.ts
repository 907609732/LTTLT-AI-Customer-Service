// @vitest-environment jsdom
import { coreTempRoot } from './helpers/core-temp'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createKnowledgeRepository } from '../electron/knowledge'
import { syncShopPolicyAnswers } from '../electron/knowledge/shop-policy-answers'
import { savedShopPolicy } from '../src/modules/shops/setup-rules'
import { guardedProfileValues } from '../electron/shop-profile-write'
import { describe, expect, it, vi } from 'vitest'
import { createSetupFaqDrafts } from '../src/modules/knowledge/setup-faq-drafts'
import type { CommandInput, ModelProfile } from '../src/shared/contracts/backend'
import { createBlankSetupDraft, createSetupRules } from '../src/modules/shops/setup-rules'

function ready(draft: ReturnType<typeof createBlankSetupDraft>) {
  return Object.assign(draft, {
    origins: ['测试发货地'],
    carriers: ['测试快递'],
    designatedCourier: false,
    dispatchTime: '人工确认发货',
    freightInsurance: false,
    insuranceExcessPayer: '',
    exchangeSupported: false,
    exchangePolicy: '',
    returnSupported: false,
    returnPolicy: '',
    cashbackSupported: false,
    cashbackAmount: '',
    cashbackProcess: '',
    compensationSupported: false,
    compensationLimit: '',
    compensationPolicy: '',
  })
}

function fixture() {
  const state = {
    revision: 4,
    profiles: [
      { id: 'shared', version: 2, name: '共享方案', prompt: '原有规则', maxReplyChars: 321 },
    ],
    bindings: { a: 'shared', b: 'shared' } as Record<string, string>,
    globalPrompt: '全局规则',
    globalMaxReplyChars: 200,
  }
  const commands: CommandInput[] = []
  let current = true
  let before: ((command: CommandInput) => void) | undefined
  const execute = async (command: CommandInput) => {
    commands.push(command)
    before?.(command)
    let data: unknown = {}
    if (command.action === 'list-model-profiles') data = structuredClone(state)
    if (command.action === 'save-model-profile') {
      const input = command.values ?? {}
      const values =
        'bindingRevision' in input ? guardedProfileValues(state, command.storeId!, input) : input
      const index = state.profiles.findIndex((profile) => profile.id === values.id)
      if (index >= 0 && state.profiles[index]!.version !== values.version) throw Error('版本冲突')
      const saved = {
        ...values,
        id: values.id ?? 'new',
        version: Number(values.version ?? 0) + 1,
      } as ModelProfile
      if (index < 0) state.profiles.push(saved)
      else state.profiles[index] = saved
      state.revision++
      data = saved
    }
    if (command.action === 'bind-model-profile') {
      if (command.values?.revision !== state.revision) throw Error('版本冲突')
      state.bindings[command.storeId!] = String(command.values?.profileId)
      state.revision++
    }
    return { data }
  }
  return {
    state,
    commands,
    serviceExecute: execute,
    service: createSetupRules({
      execute,
      assertCurrent: () => {
        if (!current) throw Error('已切换店铺')
      },
    }),
    cancel: () => {
      current = false
    },
    intercept: (callback: typeof before) => {
      before = callback
    },
  }
}

it('客服风格载入旧模型提示词和字数上限，编辑仅保存到本店', async () => {
  const f = fixture()
  const draft = ready(await f.service.load('a'))
  expect(draft).toMatchObject({ customPrompt: '原有规则', maxReplyChars: 321 })
  Object.assign(draft, { customPrompt: '本店回复先回答问题，勿猜库存', maxReplyChars: 280 })
  await f.service.save('a', draft)
  expect(f.state.profiles[1]!.prompt).toContain('本店回复先回答问题，勿猜库存')
  expect(f.state.profiles[1]!.prompt).not.toContain('原有规则')
  expect(f.state.profiles[1]!.maxReplyChars).toBe(280)
  expect(f.state.bindings.b).toBe('shared')
  expect(f.state.profiles[0]!.prompt).toBe('原有规则')
  expect(await f.service.load('a')).toMatchObject({
    customPrompt: '本店回复先回答问题，勿猜库存',
    maxReplyChars: 280,
  })
})

it('只保存风格不会发布其他草稿，后续确认店铺政策时复用同一方案', async () => {
  const f = fixture()
  const draft = ready(await f.service.load('a'))
  draft.shippingNotes = '尚未确认的预售政策'
  await f.service.saveReplyStyle('a', 'professional', '保留用户补充规则')
  const saved = f.state.profiles[1]!
  expect(saved.prompt).toContain('"style":"professional"')
  expect(saved.prompt).not.toMatch(/exchangeSupported|shippingNotes|预售政策/)
  expect(saved.maxReplyChars).toBe(321)
  expect(f.state.bindings.b).toBe('shared')
  expect(await f.service.readSource('a')).toMatchObject({ configured: false, styleOnly: true })
  await f.service.saveReplyStyle('a', 'practical', '简短回答')
  expect(f.state.profiles).toHaveLength(2)
  await f.service.save('a', { ...draft, style: 'practical', customPrompt: '简短回答' })
  expect(f.state.profiles).toHaveLength(2)
  expect(f.state.bindings.a).toBe(saved.id)
  await f.service.saveReplyStyle('a', 'soft', '售后先核对订单')
  const final = await f.service.load('a')
  expect(final.shippingNotes).toBe(draft.shippingNotes)
  expect(final.customPrompt).toBe('售后先核对订单')
  expect(await f.service.readSource('a')).toMatchObject({ configured: true })
})

it('独占方案在风格保存期间被其他店绑定时按绑定版本拒绝覆盖', async () => {
  const f = fixture()
  await f.service.load('a')
  await f.service.saveReplyStyle('a', 'warm', '原来的规则')
  const original = f.state.profiles[1]!.prompt
  f.intercept((command) => {
    if (command.action === 'save-model-profile') {
      f.state.bindings.b = f.state.bindings.a!
      f.state.revision++
    }
  })
  await expect(f.service.saveReplyStyle('a', 'soft', '新的规则')).rejects.toThrow(/冲突|绑定已更新/)
  expect(f.state.profiles[1]!.prompt).toBe(original)
})

describe('店铺向导规则适配', () => {
  it('旧版八种风格区块可重新打开，再次保存后使用四种风格', async () => {
    const f = fixture()
    const draft = ready(await f.service.load('a'))
    const profile = f.state.profiles[0]!
    const before = profile.prompt
    const oldInstruction =
      '以下是本店商家确认的客服设置；空值和null表示未知，不得推断商业承诺。style风格：soft柔和、cute可爱、practical务实、professional专业、warm热情、cool简洁克制、humorous幽默、gentle温柔。length详略：short简短、balanced适中、detailed充分；不改变既有回复字数上限。返现和补偿仅说明政策，不代表已付款或已批准操作，禁止自动支付。\n'
    profile.prompt =
      before +
      '<!-- lingtu-shop-setup:v1 -->\n' +
      oldInstruction +
      JSON.stringify({
        version: 1,
        storeId: 'a',
        draft: { ...draft, style: 'cool', length: 'short' },
      }) +
      '\n<!-- /lingtu-shop-setup:v1 -->'
    const old = await f.service.load('a')
    expect(old.style).toBe('cool')
    await f.service.save('a', old)
    expect((await f.service.load('a')).style).toBe('practical')
  })
  it('自有区块严格解码，用户政策含标记文字也能安全回填，不接受损坏风格', async () => {
    const f = fixture()
    const draft = ready(await f.service.load('a'))
    draft.shippingNotes = '商家文本<!-- /lingtu-shop-setup:v1 -->必须保留'
    await f.service.save('a', draft)
    expect(await f.service.load('a')).toEqual({ ...draft, length: 'balanced' })
    f.state.profiles[1]!.prompt = f.state.profiles[1]!.prompt.replace(
      '"style":"soft"',
      '"style":"unknown"',
    )
    await expect(f.service.load('a')).rejects.toThrow(/格式损坏/)
    await expect(f.service.save('a', draft)).rejects.toThrow(/载入/)
  })

  it('真实持久化服务重建后回填，并通过正式resolve入口读取本店规则', async () => {
    interface GlobalConfig {
      ai: { systemPrompt: string }
      reply: { maxReplyChars: number }
    }
    interface ProfileStore {
      snapshot(): { revision: number; profiles: ModelProfile[]; bindings: Record<string, string> }
      save(value: unknown): ModelProfile
      bind(storeId: string, profileId: string, revision: number): void
      resolve(storeId: string, global: GlobalConfig): GlobalConfig
    }
    const { createModelProfiles } = createRequire(import.meta.url)(
      '../vendor/lingtu-runtime/electron/model-profiles.cjs',
    ) as { createModelProfiles(file: string): ProfileStore }
    const directory = mkdtempSync(join(coreTempRoot(), 'lingtu-setup-rules-'))
    if (
      !resolve(directory).startsWith(resolve(coreTempRoot()) + '\\') &&
      !resolve(directory).startsWith(resolve(coreTempRoot()) + '/')
    )
      throw Error('临时目录范围无效')
    const file = join(directory, 'profiles.json')
    const global: GlobalConfig = {
      ai: { systemPrompt: '原全局规则' },
      reply: { maxReplyChars: 270 },
    }
    try {
      let store = createModelProfiles(file)
      const shared = store.save({ name: '既有共享', prompt: '不得猜库存', maxReplyChars: 188 })
      store.bind('a', shared.id, store.snapshot().revision)
      store.bind('b', shared.id, store.snapshot().revision)
      const execute = async (command: CommandInput) => {
        if (command.action === 'list-model-profiles')
          return {
            data: {
              ...store.snapshot(),
              globalPrompt: global.ai.systemPrompt,
              globalMaxReplyChars: global.reply.maxReplyChars,
            },
          }
        if (command.action === 'save-model-profile') {
          const values = command.values ?? {}
          return {
            data: store.save(
              'bindingRevision' in values
                ? guardedProfileValues(store.snapshot(), command.storeId!, values)
                : values,
            ),
          }
        }
        if (command.action === 'bind-model-profile') {
          store.bind(
            command.storeId!,
            String(command.values?.profileId),
            Number(command.values?.revision),
          )
          return { data: {} }
        }
        throw Error('非预期命令')
      }
      const service = createSetupRules({ execute, assertCurrent: () => {} })
      const draft = ready(await service.load('a'))
      Object.assign(draft, {
        origins: ['测试发货地'],
        customPrompt: '不得猜库存\n先说明适配条件',
        maxReplyChars: 256,
        length: 'short',
        dispatchTime: '商家人工确认',
        cashbackSupported: true,
        cashbackAmount: '2.50',
        cashbackProcess: '仅人工核对后申请',
      })
      await service.save('a', draft)
      store = createModelProfiles(file)
      const reopened = createSetupRules({ execute, assertCurrent: () => {} })
      expect(await reopened.load('a')).toEqual({ ...draft, length: 'balanced' })
      const actual = store.resolve('a', global)
      expect(actual.ai.systemPrompt).toContain('测试发货地')
      expect(actual.ai.systemPrompt).toContain('不得猜库存')
      expect(actual.reply.maxReplyChars).toBe(256)
      expect(actual.ai.systemPrompt).toContain('先说明适配条件')
      expect(store.resolve('b', global).ai.systemPrompt).toBe('不得猜库存')
      expect(store.resolve('unbound', global)).toEqual(global)
      expect(store.snapshot().profiles.find((p) => p.id === shared.id)?.version).toBe(1)
      // 再次保存替换自有区块，保留原规则且不累积旧政策。
      draft.dispatchTime = '新确认时间'
      await reopened.save('a', draft)
      expect(store.resolve('a', global).ai.systemPrompt).not.toContain('商家人工确认')
      expect(
        store.resolve('a', global).ai.systemPrompt.match(/<!-- lingtu-shop-setup:v1 -->/g),
      ).toHaveLength(1)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  it('售后按用户截图预填，关闭政策仍清空隐藏条件', async () => {
    const f = fixture()
    const draft = ready(await f.service.load('a'))
    expect(createBlankSetupDraft()).toMatchObject({
      exchangeSupported: true,
      exchangePolicy: '协商：没拆封，没使用痕迹，不影响二次销售的情况下支持换货呢',
      returnSupported: true,
      returnPolicy: '没拆封，没使用痕迹，不影响二次销售的情况下支持退货退款呢',
      cashbackSupported: true,
      cashbackAmount: '1',
      cashbackProcess: '带图好评后截图',
      compensationSupported: true,
      compensationLimit: '1',
      compensationPolicy: '仅限商品破损，质量问题给予小额补偿',
    })
    Object.assign(draft, {
      freightInsurance: false,
      insuranceNotes: '旧条款',
      insuranceExcessPayer: 'buyer',
      exchangeSupported: false,
      exchangePolicy: '旧换货',
      returnSupported: false,
      returnPolicy: '旧退货',
      cashbackSupported: false,
      cashbackAmount: '1.00',
      cashbackProcess: '旧返现',
      compensationSupported: false,
      compensationLimit: '9.99',
      compensationPolicy: '旧赔付',
    })
    await f.service.save('a', draft)
    expect(await f.service.load('a')).toMatchObject({
      insuranceNotes: '',
      insuranceExcessPayer: '',
      exchangePolicy: '',
      returnPolicy: '',
      cashbackAmount: '',
      cashbackProcess: '',
      compensationLimit: '',
      compensationPolicy: '',
    })
  })

  it('启用返现必须确认正数金额且最多两位小数', async () => {
    const f = fixture()
    const draft = ready(await f.service.load('a'))
    Object.assign(draft, { cashbackSupported: true, cashbackAmount: '0' })
    await expect(f.service.save('a', draft)).rejects.toThrow(/返现|金额/)
    Object.assign(draft, { cashbackAmount: '1.001' })
    await expect(f.service.save('a', draft)).rejects.toThrow(/返现|金额/)
    expect(f.commands.some((c) => c.action === 'save-model-profile')).toBe(false)
    Object.assign(draft, { cashbackAmount: '1.20', cashbackProcess: '商家人工核对' })
    await f.service.save('a', draft)
    expect(await f.service.load('a')).toMatchObject({
      cashbackAmount: '1.20',
      cashbackProcess: '商家人工核对',
    })
    expect(f.state.profiles[1]!.prompt).toContain('不代表已付款')
  })

  it('服务拒绝跳步保存，要求明确物流、发货、运费险和售后政策', async () => {
    const f = fixture()
    const draft = await f.service.load('a')
    await expect(f.service.save('a', draft)).rejects.toThrow(/物流|发货/)
    ready(draft)
    Object.assign(draft, { exchangeSupported: true, exchangePolicy: '' })
    await expect(f.service.save('a', draft)).rejects.toThrow(/换货/)
    Object.assign(draft, {
      exchangeSupported: false,
      compensationSupported: true,
      compensationPolicy: '',
    })
    await expect(f.service.save('a', draft)).rejects.toThrow(/补偿/)
    expect(f.commands.some((c) => c.action === 'save-model-profile')).toBe(false)
  })
  it('物流默认选择与引导一致，各实例数组独立', () => {
    const a = createBlankSetupDraft()
    a.origins.push('测试地')
    expect(createBlankSetupDraft()).toMatchObject({
      style: 'soft',
      origins: [],
      carriers: [],
      designatedCourier: false,
      dispatchTime: '24小时内',
      freightInsurance: true,
      insuranceExcessPayer: 'merchant',
      warrantyPolicy: '',
    })
  })

  it('共享规则只克隆本店绑定，原规则、字数限制、其他店及全局不变，重开可回填', async () => {
    const f = fixture()
    const draft = ready(await f.service.load('a'))
    Object.assign(draft, {
      origins: ['杭州', '苏州'],
      carriers: ['顺丰'],
      designatedCourier: false,
      dispatchTime: '确认后处理',
      returnPolicy: '按商品页面',
      returnSupported: true,
      length: 'short',
    })
    await f.service.save('a', draft)
    expect(f.state.bindings).toEqual({ a: 'new', b: 'shared' })
    expect(f.state.profiles[0]).toMatchObject({
      version: 2,
      prompt: '原有规则',
      maxReplyChars: 321,
    })
    expect(f.state.profiles[1]).toMatchObject({ maxReplyChars: 321 })
    expect(f.state.profiles[1]!.prompt).toContain('原有规则')
    expect(f.state.globalPrompt).toBe('全局规则')
    expect(await f.service.load('a')).toEqual({ ...draft, length: 'balanced' })
    expect(f.commands.map((c) => c.action)).not.toContain('set-ai')
  })

  it('全局继承也克隆为本店方案，不修改全局或其他绑定', async () => {
    const f = fixture()
    delete f.state.bindings.a
    const draft = ready(await f.service.load('a'))
    await f.service.save('a', draft)
    expect(f.state.profiles[1]!.prompt).toContain('全局规则')
    expect(f.state.profiles[1]!.maxReplyChars).toBe(200)
    expect(f.state.bindings.b).toBe('shared')
  })

  it('载入后规则/绑定版本变化拒绝覆盖', async () => {
    const f = fixture()
    const draft = ready(await f.service.load('a'))
    f.state.profiles[0]!.version++
    await expect(f.service.save('a', draft)).rejects.toThrow(/更新|冲突/)
    expect(f.commands.some((c) => c.action === 'save-model-profile')).toBe(false)
  })

  it('保存克隆期间绑定变化不得使用刷新版本强行绑定', async () => {
    const f = fixture()
    const draft = ready(await f.service.load('a'))
    f.intercept((c) => {
      if (c.action === 'save-model-profile') {
        f.state.bindings.a = 'changed'
        f.state.revision++
      }
    })
    await expect(f.service.save('a', draft)).rejects.toThrow(/更新|冲突/)
    expect(f.commands.some((c) => c.action === 'bind-model-profile')).toBe(false)
  })

  it('取消后晚到保存不能继续绑定', async () => {
    const f = fixture()
    const draft = ready(await f.service.load('a'))
    f.intercept((c) => {
      if (c.action === 'save-model-profile') f.cancel()
    })
    await expect(f.service.save('a', draft)).rejects.toThrow('已切换店铺')
    expect(f.state.bindings.a).toBe('shared')
  })

  it('保存失败不得绑定或假成功，未load或不同店也拒绝', async () => {
    const f = fixture()
    await expect(f.service.save('a', createBlankSetupDraft())).rejects.toThrow()
    const draft = ready(await f.service.load('a'))
    await expect(f.service.save('b', draft)).rejects.toThrow()
    f.intercept((c) => {
      if (c.action === 'save-model-profile') throw Error('磁盘失败')
    })
    await expect(f.service.save('a', draft)).rejects.toThrow('磁盘失败')
    expect(f.state.bindings.a).toBe('shared')
  })
})
it('只读来源店铺规则不覆盖目标保存基线，并标明是否已配置', async () => {
  const f = fixture()
  const draft = ready(await f.service.load('a'))
  const source = await f.service.readSource('b')
  expect(source.configured).toBe(false)
  expect(source.draft.style).toBe('soft')
  expect(source.draft.customPrompt).toBe('原有规则')
  // 同一实例读取来源后仍能按目标原始基线保存，不得提示“请先载入”。
  await f.service.save('a', draft)
  expect(f.state.bindings.a).toBe('new')
  expect(f.state.bindings.b).toBe('shared')

  const seeded = fixture()
  const seededDraft = ready(await seeded.service.load('b'))
  await seeded.service.save('b', seededDraft)
  const configured = await seeded.service.readSource('b')
  expect(configured.configured).toBe(true)
  expect(configured.draft.origins).toEqual(['测试发货地'])
  expect(configured.draft.designatedCourier).toBe(false)
})
// @vitest-environment node
import { createRequire } from 'node:module'

it('基础设置与知识库共用发货地，地址变化保留问法、分类、图片和匹配开关', async () => {
  const directory = mkdtempSync(join(coreTempRoot(), 'policy-roundtrip-'))
  const repo = createKnowledgeRepository({ directory, workspaceId: 'isolated' })
  try {
    const f = fixture()
    const initial = ready(await f.service.load('a'))
    initial.origins = ['绍兴']
    await f.service.save('a', initial)
    const sync = () => syncShopPolicyAnswers(repo, 'a', savedShopPolicy(f.state, 'a'))
    sync()
    const entry = repo.listEntries({ storeId: 'a', search: '从哪里发货' }).items[0]!
    expect(entry.approved?.answer).toBe('从绍兴发货。')
    const image = repo.addAsset(Buffer.from('fixture'), { name: '示意.png', mimeType: 'image/png' })
    const edit = {
      entryId: entry.id,
      storeId: 'a',
      expectedRevision: entry.revision,
      question: '仓库在哪？',
      keywords: ['发货地址'],
      category: '物流',
      matchEnabled: false,
      answerImageIds: [image.id],
    }
    expect(() =>
      repo.execute({ type: 'edit-setup-answer', edit: { ...edit, storeId: 'b' } }),
    ).toThrow()
    repo.execute({ type: 'edit-setup-answer', edit })
    expect(() => repo.execute({ type: 'edit-setup-answer', edit })).toThrow()
    const command = vi.fn((input: Parameters<typeof repo.execute>[0]) =>
      Promise.resolve(repo.execute(input)),
    )
    const faq = createSetupFaqDrafts(() => ({
      command,
      general: async () => {
        sync()
        return repo.listEntries({ storeId: 'a' })
      },
    }))
    await faq.load('isolated', 'a')
    expect(faq.rows.value.origin!.draft.keywords).toBe('发货地址')
    faq.rows.value.origin!.draft.category = '仓储物流'
    faq.rows.value.origin!.draft.keywords = '仓库在哪发货\n从哪发'
    faq.reset(faq.pending())
    expect(faq.loaded.value).toBe(false)
    await faq.load('isolated', 'a')
    expect(faq.rows.value.exchange).toBeDefined()
    expect(faq.rows.value.origin!.draft.category).toBe('仓储物流')
    const updated = await f.service.load('a')
    await f.service.saveTopic('a', 'origin', { ...updated, origins: ['杭州', '宁波'] })
    command.mockRejectedValueOnce(Error('写入失败'))
    await expect(faq.save('isolated', 'a', () => {}, 'origin')).rejects.toThrow('写入失败')
    await faq.save('isolated', 'a', () => {}, 'origin')
    expect(faq.pending()).toEqual({})
    expect((await f.service.load('a')).origins).toEqual(['杭州', '宁波'])
    sync()
    expect(repo.getEntry(entry.id)?.approved).toMatchObject({
      answer: '从杭州、宁波发货。',
      question: edit.question,
      keywords: ['仓库在哪发货', '从哪发'],
      origin: 'setup',
      category: '仓储物流',
      matchEnabled: false,
      answerImageIds: [image.id],
    })
    expect(sync()).toBe(false)
    expect(() =>
      repo.execute({
        type: 'withdraw',
        entryId: entry.id,
        expectedRevision: repo.getEntry(entry.id)!.revision,
      }),
    ).toThrow('基础设置')
    syncShopPolicyAnswers(repo, 'a', null)
    expect(repo.getEntry(entry.id)?.approved).toBeNull()
    sync()
    expect(repo.getEntry(entry.id)?.approved).toMatchObject({
      scope: { kind: 'store', storeId: 'a' },
      question: edit.question,
      answer: '从杭州、宁波发货。',
      matchEnabled: false,
      answerImageIds: [image.id],
    })
    await faq.load('isolated', 'a')
    faq.rows.value.origin!.draft.category = '未提交的分类'
    repo.execute({
      type: 'edit-setup-answer',
      edit: {
        ...edit,
        expectedRevision: repo.getEntry(entry.id)!.revision,
        category: '另一窗口的分类',
      },
    })
    await expect(faq.save('isolated', 'a', () => {}, 'origin')).rejects.toThrow('载入本项最新问答')
    faq.acceptLatest()
    expect(faq.rows.value.origin!.draft.category).toBe('另一窗口的分类')
    expect(faq.pending()).toEqual({})
    expect(savedShopPolicy(f.state, 'b')).toBeNull()
  } finally {
    repo.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each(['origins', 'carriers'] as const)('new shop drafts do not share %s arrays', (field) => {
  const first = createBlankSetupDraft(),
    second = createBlankSetupDraft()
  const before = [...second[field]]
  first[field].push('fixture-private')
  expect(second[field]).toEqual(before)
})
