import { replyStylePrompts, withReplyStylePrompt } from './reply-style-prompts'
import { z } from 'zod'
import { profilesSchema, profileSchema, type CommandInput } from '../../shared/contracts/backend'

const text = z.string().max(2000)
const draftSchema = z
  .object({
    style: z.enum([
      'soft',
      'cute',
      'practical',
      'professional',
      'warm',
      'cool',
      'humorous',
      'gentle',
    ]),
    length: z.enum(['short', 'balanced', 'detailed']).default('balanced'),
    customPrompt: z.string().max(8000).optional(),
    maxReplyChars: z.number().int().min(1).max(2000).optional(),
    origins: z.array(z.string().min(1).max(200)).max(30),
    carriers: z.array(z.string().min(1).max(200)).max(30),
    designatedCourier: z.boolean().nullable(),
    dispatchTime: text,
    shippingNotes: text,
    freightInsurance: z.boolean().nullable(),
    insuranceExcessPayer: z.enum(['', 'merchant', 'buyer', 'negotiate']),
    insuranceNotes: text,
    exchangeSupported: z.boolean().nullable(),
    exchangePolicy: text,
    returnSupported: z.boolean().nullable(),
    returnPolicy: text,
    cashbackSupported: z.boolean().nullable(),
    cashbackAmount: z.string().max(30),
    cashbackProcess: text,
    compensationSupported: z.boolean().nullable(),
    compensationLimit: z.string().max(30),
    compensationPolicy: text,
    warrantyPolicy: text,
  })
  .strict()

export type SetupDraft = z.infer<typeof draftSchema>
export const topicFields = {
  origin: ['origins'],
  carrier: ['carriers'],
  courier: ['designatedCourier'],
  dispatch: ['dispatchTime', 'shippingNotes'],
  insurance: ['freightInsurance', 'insuranceExcessPayer', 'insuranceNotes'],
  exchange: ['exchangeSupported', 'exchangePolicy'],
  return: ['returnSupported', 'returnPolicy'],
  cashback: ['cashbackSupported', 'cashbackAmount', 'cashbackProcess'],
  compensation: ['compensationSupported', 'compensationLimit', 'compensationPolicy'],
  warranty: ['warrantyPolicy'],
} as const satisfies Record<
  keyof typeof import('../../shared/knowledge/setup-questions').setupQuestions,
  readonly (keyof SetupDraft)[]
>
type SetupTopic = keyof typeof topicFields

function validateTopic(topic: SetupTopic, draft: SetupDraft) {
  const money = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/
  switch (topic) {
    case 'origin':
      if (!draft.origins.some((v) => v.trim())) throw Error('请明确发货地')
      break
    case 'carrier':
      if (!draft.carriers.some((v) => v.trim())) throw Error('请明确物流快递')
      break
    case 'courier':
      if (draft.designatedCourier === null) throw Error('请明确指定快递政策')
      break
    case 'dispatch':
      if (!draft.dispatchTime.trim()) throw Error('请明确发货时效')
      break
    case 'insurance':
      if (draft.freightInsurance === null) throw Error('请明确是否提供运费险')
      if (draft.freightInsurance && !draft.insuranceExcessPayer)
        throw Error('请选择超出运费险部分的承担方')
      if (!draft.freightInsurance) {
        draft.insuranceExcessPayer = ''
        draft.insuranceNotes = ''
      }
      break
    case 'exchange':
      if (draft.exchangeSupported === null) throw Error('请明确换货政策')
      if (draft.exchangeSupported && !draft.exchangePolicy.trim()) throw Error('请填写换货说明')
      if (!draft.exchangeSupported) draft.exchangePolicy = ''
      break
    case 'return':
      if (draft.returnSupported === null) throw Error('请明确退货政策')
      if (draft.returnSupported && !draft.returnPolicy.trim()) throw Error('请填写退货说明')
      if (!draft.returnSupported) draft.returnPolicy = ''
      break
    case 'cashback':
      if (draft.cashbackSupported === null) throw Error('请明确返现政策')
      if (!draft.cashbackSupported) {
        draft.cashbackAmount = ''
        draft.cashbackProcess = ''
      } else {
        if (!draft.cashbackProcess.trim()) throw Error('请填写返现流程')
        if (!money.test(draft.cashbackAmount) || Number(draft.cashbackAmount) <= 0)
          throw Error('返现金额必须为正数，最多两位小数')
      }
      break
    case 'compensation':
      if (draft.compensationSupported === null) throw Error('请明确小额补偿政策')
      if (!draft.compensationSupported) {
        draft.compensationLimit = ''
        draft.compensationPolicy = ''
      } else {
        if (!draft.compensationLimit.trim() || !draft.compensationPolicy.trim())
          throw Error('请填写补偿限额与说明')
        if (!money.test(draft.compensationLimit))
          throw Error('补偿限额必须为非负金额，最多两位小数')
      }
      break
  }
}
const styleAliases = {
  soft: 'soft',
  gentle: 'soft',
  humorous: 'soft',
  professional: 'professional',
  practical: 'practical',
  cool: 'practical',
  warm: 'warm',
  cute: 'warm',
} as const
export function currentReplyStyle(style: SetupDraft['style']) {
  return styleAliases[style]
}
function stylePrompt(text: string, style: SetupDraft['style']): string {
  const canonical = currentReplyStyle(style)
  const existing = text.trim()
  if (!existing) return replyStylePrompts[canonical]
  const first = existing.split(/\r?\n/, 1)[0]
  return Object.values(replyStylePrompts).some((prompt) => prompt === first)
    ? withReplyStylePrompt(existing, canonical)
    : existing
}
export interface SetupSource {
  /** 来源是否存在指向本店的向导区块；false 表示从未通过向导保存。 */
  configured: boolean
  styleOnly?: boolean
  draft: SetupDraft
}
type Profiles = z.infer<typeof profilesSchema>
export function createBlankSetupDraft(): SetupDraft {
  return {
    style: 'soft',
    length: 'balanced',
    customPrompt: replyStylePrompts.soft,
    maxReplyChars: 200,
    origins: [],
    carriers: [],
    designatedCourier: false,
    dispatchTime: '24小时内',
    shippingNotes: '',
    freightInsurance: true,
    insuranceExcessPayer: 'merchant',
    insuranceNotes: '',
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
    warrantyPolicy: '',
  }
}

const start = '<!-- lingtu-shop-setup:v1 -->'
const end = '<!-- /lingtu-shop-setup:v1 -->'
const legacyInstruction =
  '以下是本店商家确认的客服设置；空值和null表示未知，不得推断商业承诺。style风格：soft柔和、cute可爱、practical务实、professional专业、warm热情、cool简洁克制、humorous幽默、gentle温柔。length详略：short简短、balanced适中、detailed充分；不改变既有回复字数上限。返现和补偿仅说明政策，不代表已付款或已批准操作，禁止自动支付。\n'
const instruction =
  '以下是本店商家确认的客服设置；空值和null表示未知，不得推断商业承诺。style风格：soft自然友好，像日常聊天；professional专业严谨，先给结论再说明依据；practical高效简洁，直接回答重点；warm热情活泼，语气轻快。回复详略遵循商家填写的客服回复要求。返现和补偿仅说明政策，不代表已付款或已批准操作，禁止自动支付。\n'
const blockSchema = z
  .object({
    version: z.literal(1),
    storeId: z.string().min(1).max(64),
    draft: z.union([
      draftSchema
        .extend({ cutoffTime: text.optional() })
        .transform(({ cutoffTime: _legacyCutoff, ...draft }) => draft),
      draftSchema.pick({ style: true }),
    ]),
  })
  .strict()

function readBlock(prompt: string) {
  const begin = prompt.indexOf(start)
  if (begin < 0) {
    if (prompt.includes(end)) throw Error('店铺向导规则格式损坏，请在模型规则中核对后重试')
    return { base: prompt, block: null }
  }
  const finish = prompt.indexOf(end, begin + start.length)
  if (
    finish < 0 ||
    prompt.indexOf(start, begin + start.length) >= 0 ||
    prompt.indexOf(end, finish + end.length) >= 0
  ) {
    throw Error('店铺向导规则格式损坏，请在模型规则中核对后重试')
  }
  const content = prompt.slice(begin + start.length, finish).trim()
  const prefix = [instruction, legacyInstruction]
    .map((item) => item.trim())
    .find((item) => content.startsWith(item))
  if (!prefix) throw Error('店铺向导规则格式损坏')
  let value: unknown
  try {
    value = JSON.parse(content.slice(prefix.length).trim())
  } catch {
    throw Error('店铺向导规则格式损坏')
  }
  const parsed = blockSchema.safeParse(value)
  if (!parsed.success) throw Error('店铺向导规则格式损坏，请重新核对设置')
  const json = content.slice(prefix.length).trim()
  const jsonStart = prompt.indexOf(json, begin + start.length)
  function updateFields(patch: Partial<SetupDraft>) {
    // Modify only confirmed fields, preserving historical prompt text and unrelated legacy keys.
    const raw = JSON.parse(json)
    Object.assign(raw.draft, patch)
    return (
      prompt.slice(0, jsonStart) +
      JSON.stringify(raw).replaceAll('<', '\\u003c') +
      prompt.slice(jsonStart + json.length)
    )
  }
  return {
    base: prompt.slice(0, begin) + prompt.slice(finish + end.length),
    block: parsed.data,
    updateFields,
  }
}

function effective(state: Profiles, storeId: string) {
  const profileId = state.bindings[storeId]
  const profile = state.profiles.find((item) => item.id === profileId)
  if (profileId && !profile) throw Error('本店模型规则绑定无效，请重新载入')
  return profile ?? { prompt: state.globalPrompt, maxReplyChars: state.globalMaxReplyChars }
}

export function savedShopPolicy(state: Profiles, storeId: string): SetupDraft | null {
  const { block } = readBlock(effective(state, storeId).prompt)
  return block?.storeId === storeId && 'origins' in block.draft ? block.draft : null
}

function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b)
}
function conflict(): never {
  throw Error('模型规则或店铺绑定已更新，无法确认本次保存，请重新载入后核对')
}

/** 每次打开向导创建实例。调用方的租约必须同时约束workspace和store，不能只检查界面是否可见。 */
export function createSetupRules(options: {
  execute(command: CommandInput): Promise<{ data?: unknown }>
  assertCurrent(): void
}) {
  let loaded: { storeId: string; state: Profiles } | null = null
  let saving = false
  let generation = 0
  async function request(command: CommandInput) {
    options.assertCurrent()
    const result = await options.execute(command)
    options.assertCurrent()
    return result.data
  }
  async function list() {
    const state = profilesSchema.parse(await request({ action: 'list-model-profiles' }))
    if (
      !Number.isInteger(state.revision) ||
      state.revision < 0 ||
      new Set(state.profiles.map((p) => p.id)).size !== state.profiles.length
    )
      throw Error('模型规则响应无效')
    return state
  }
  async function load(storeId: string): Promise<SetupDraft> {
    if (saving) throw Error('设置正在保存，请稍候')
    z.string().min(1).max(64).parse(storeId)
    const token = ++generation
    loaded = null
    const state = await list()
    if (token !== generation) throw Error('设置载入已过期')
    const source = readSetupSource(state, storeId)
    loaded = { storeId, state }
    return source.draft
  }
  function readSetupSource(state: Profiles, storeId: string): SetupSource {
    const source = effective(state, storeId)
    const { base, block } = readBlock(source.prompt)
    const own = block?.storeId === storeId ? block.draft : null
    const draft = { ...createBlankSetupDraft(), ...own }
    draft.customPrompt = stylePrompt(base, draft.style)
    draft.maxReplyChars = source.maxReplyChars
    return { configured: !!own && 'origins' in own, styleOnly: !!own && !('origins' in own), draft }
  }
  /**
   * 只读另一个店铺的规则，供向导“复用其他店铺配置”使用。
   * 不修改实例的 loaded 基线：来源读取失败或晚到都不得影响目标店铺的保存校验。
   */
  async function readSource(storeId: string): Promise<SetupSource> {
    options.assertCurrent()
    if (saving) throw Error('设置正在保存，请稍候')
    z.string().min(1).max(64).parse(storeId)
    const state = await list()
    options.assertCurrent()
    return readSetupSource(state, storeId)
  }
  async function saveTopic(storeId: string, topic: string, input: SetupDraft) {
    options.assertCurrent()
    if (saving) throw Error('设置正在保存，请勿重复提交')
    if (!loaded || loaded.storeId !== storeId) throw Error('请先载入当前店铺设置')
    const baseline = loaded.state
    const source = effective(baseline, storeId)
    const original = readBlock(source.prompt)
    if (
      original.block?.storeId !== storeId ||
      !('origins' in original.block.draft) ||
      !original.updateFields
    )
      throw Error('当前店铺的基础资料已改变，请重新打开问答')
    if (!Object.prototype.hasOwnProperty.call(topicFields, topic)) throw Error('未知的基础资料项目')
    const key = topic as SetupTopic
    const fields = topicFields[key]
    const patch = Object.fromEntries(fields.map((field) => [field, input[field]]))
    const draft = draftSchema.parse({ ...original.block.draft, ...patch })
    validateTopic(key, draft)
    const prompt = original.updateFields(
      Object.fromEntries(fields.map((field) => [field, draft[field]])),
    )
    await writeProfile(storeId, baseline, original.block.storeId, prompt, source.maxReplyChars)
  }
  async function save(storeId: string, input: SetupDraft): Promise<void> {
    const draft = draftSchema.parse(input)
    for (const key of Object.keys(topicFields) as SetupTopic[]) validateTopic(key, draft)
    const { customPrompt, maxReplyChars, ...policy } = draft
    await persist(storeId, policy, customPrompt, maxReplyChars)
  }
  async function saveReplyStyle(storeId: string, style: SetupDraft['style'], prompt?: string) {
    const choice = draftSchema
      .pick({ style: true, customPrompt: true })
      .parse({ style, customPrompt: prompt })
    await persist(storeId, { style: choice.style }, choice.customPrompt)
  }
  async function persist(
    storeId: string,
    change: Pick<SetupDraft, 'style'> | SetupDraft,
    customPrompt?: string,
    requestedLimit?: number,
  ) {
    options.assertCurrent()
    if (saving) throw Error('设置正在保存，请勿重复提交')
    if (!loaded || loaded.storeId !== storeId) throw Error('请先载入当前店铺设置')
    const baseline = loaded.state
    const source = effective(baseline, storeId)
    const original = readBlock(source.prompt)
    // 一个方案只保留一个受本适配器管理的区块；不能误删未知店铺的政策。
    if (original.block && original.block.storeId !== storeId)
      throw Error('当前方案包含其他店铺向导政策，请先核对本店模型规则')
    const full = 'origins' in change
    const policyDraft = full ? change : { ...original.block?.draft, style: change.style }
    const canonical = currentReplyStyle(change.style)
    const body = stylePrompt(customPrompt ?? original.base, canonical)
    if (customPrompt?.includes(start) || customPrompt?.includes(end))
      throw Error('客服回复要求中无需粘贴向导自动生成的政策区块，请只填写补充规则')
    const maxReplyChars = requestedLimit ?? source.maxReplyChars
    // 提示词本身保存在既有方案正文，避免在政策JSON再复制一份，兼容旧v1向导区块。
    const payload = JSON.stringify({
      version: 1,
      storeId,
      draft: {
        ...policyDraft,
        style: canonical,
        ...(full ? { length: undefined } : {}),
        customPrompt: undefined,
        maxReplyChars: undefined,
      },
    }).replaceAll('<', '\\u003c')
    const prompt = `${body}\n\n${start}\n${instruction}${payload}\n${end}`.trim()
    await writeProfile(storeId, baseline, original.block?.storeId, prompt, maxReplyChars)
  }
  async function writeProfile(
    storeId: string,
    baseline: Profiles,
    owner: string | undefined,
    prompt: string,
    maxReplyChars: number,
  ) {
    if (prompt.length > 8000) throw Error('现有模型规则与向导设置合计超过8000字符，请精简后重试')
    saving = true
    try {
      const current = await list()
      if (!same(current, baseline)) conflict()
      // 克隆使共享方案与全局规则完全不动。中途失败最多留下未绑定方案，绝不强行覆盖绑定。
      const name = `店铺助手-${storeId}`.slice(0, 100)
      const existing = baseline.profiles.find((p) => p.id === baseline.bindings[storeId])
      const owned =
        existing &&
        existing.name === name &&
        owner === storeId &&
        Object.values(baseline.bindings).filter((id) => id === existing.id).length === 1
          ? existing
          : null
      if (owned && owned.prompt === prompt && owned.maxReplyChars === maxReplyChars) return
      const saved = profileSchema.parse(
        await request({
          action: 'save-model-profile',
          ...(owned ? { storeId } : {}),
          values: {
            name,
            ...(owned
              ? { id: owned.id, version: owned.version, bindingRevision: baseline.revision }
              : {}),
            prompt,
            maxReplyChars,
          },
        }),
      )
      const afterSave = await list()
      if (
        saved.prompt !== prompt ||
        saved.maxReplyChars !== maxReplyChars ||
        (owned
          ? saved.id !== owned.id || saved.version !== owned.version + 1
          : baseline.profiles.some((p) => p.id === saved.id))
      )
        conflict()
      if (
        !same(afterSave, {
          ...baseline,
          revision: baseline.revision + 1,
          profiles: owned
            ? baseline.profiles.map((p) => (p.id === owned.id ? saved : p))
            : [...baseline.profiles, saved],
        })
      )
        conflict()
      if (owned) {
        loaded = { storeId, state: afterSave }
        return
      }
      await request({
        action: 'bind-model-profile',
        storeId,
        values: { profileId: saved.id, revision: afterSave.revision },
      })
      const confirmed = await list()
      if (
        !same(confirmed, {
          ...afterSave,
          revision: afterSave.revision + 1,
          bindings: { ...baseline.bindings, [storeId]: saved.id },
        })
      )
        conflict()
      loaded = { storeId, state: confirmed }
    } finally {
      saving = false
    }
  }
  return { load, save, saveTopic, saveReplyStyle, readSource }
}
