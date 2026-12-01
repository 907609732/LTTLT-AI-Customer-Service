import { z } from 'zod'
import type {
  KnowledgeJob,
  KnowledgeSource,
  ProductBinding,
} from '../../src/shared/contracts/knowledge'
import {
  knowledgePipelineInputSchema,
  type KnowledgePipelineInput,
} from '../../src/shared/contracts/knowledge-pipeline'
import {
  productHumanAnswerSchema,
  productHumanQuestionSchema,
  productHumanReviewStateSchema,
  productHumanReviewViewSchema,
  productAutoFillSuggestionSchema,
  productAutoFillIssueSchema,
  type ProductHumanQuestion,
  type ProductHumanReviewState,
  type ProductHumanReviewView,
  type ProductHumanStoredAnswer,
} from '../../src/shared/contracts/product-human-review'
import {
  productInputFactSchema,
  productKnowledgePackageSchema,
  type ProductInputFact,
} from '../../src/shared/contracts/product-knowledge'
import { productManualUnknownPrefix } from '../../src/shared/knowledge/product-scope'
import { productKnowledgeHash, productSourceValue } from './product-pack'
import type { KnowledgeRepository } from './repository'

/** 这类JSON只由任务的受控回答入口读取，普通原料提取不得把历史答案重新当成商品事实。 */
export const PRODUCT_HUMAN_ANSWER_LABEL = '商品学习人工补充（仅对应任务使用）'

const answerObjectSchema = z
  .object({
    questionId: productHumanQuestionSchema.shape.id,
    question: productHumanQuestionSchema.shape.text,
    decision: z.enum(['answer', 'keep-unknown']),
    text: z.string().max(10000),
    skuIds: productHumanQuestionSchema.shape.skuIds,
    inputFactIds: productHumanQuestionSchema.shape.inputFactIds,
    sourceRefs: productHumanQuestionSchema.shape.sourceRefs,
  })
  .strict()
const answerSourceSchema = z
  .object({
    schemaVersion: z.literal(1),
    ownerJobId: z.string().min(1).max(200),
    answer: answerObjectSchema,
  })
  .strict()

/** 保留来源的人工正文才是事实；问题、owner及校验意见只参与证据指纹，不拼成肯定能力。 */
export function productHumanAnswerInput(source: KnowledgeSource): ProductInputFact | null {
  if (source.label !== PRODUCT_HUMAN_ANSWER_LABEL) return null
  if (source.kind !== 'manual' || source.removed || source.revision !== 1 || !source.bindingId)
    throw Error('人工回答来源类型、版本或范围已变化')
  const parsed = answerSourceSchema.parse(JSON.parse(source.text))
  const answer = productHumanAnswerSchema.parse(
    parsed.answer && {
      questionId: parsed.answer.questionId,
      decision: parsed.answer.decision,
      text: parsed.answer.text,
    },
  )
  const text =
    answer.decision === 'answer'
      ? answer.text
      : `${productManualUnknownPrefix}${parsed.answer.question}${answer.text ? `；人工说明：${answer.text}` : ''}`
  const scoped = `${text}（${parsed.answer.skuIds.length ? `适用SKU：${[...parsed.answer.skuIds].sort().join('、')}` : '适用：商品通用'}）`
  if (answer.decision === 'keep-unknown' && scoped.length > 10000)
    throw Error('人工未知限制及完整SKU范围超过字段容量，请缩短问题或说明；未截断原文')
  return productInputFactSchema.parse({
    id: productKnowledgeHash({ sourceId: source.id, answer: parsed.answer }),
    text,
    kind: 'manual',
    skuIds: parsed.answer.skuIds,
    protected: answer.decision === 'answer',
    anchors: [],
    evidence: [
      {
        kind: 'source',
        sourceId: source.id,
        revision: source.revision,
        path: ['answer'],
        fingerprint: productKnowledgeHash(parsed.answer),
      },
    ],
  })
}

/** 来源指纹不含可变任务revision；回答不会改变原料快照，但换来源/绑定的任务不能借用旧答。 */
export function humanReviewSourceFingerprint(job: KnowledgeJob): string {
  return productKnowledgeHash({
    jobId: job.id,
    bindingId: job.payload.bindingId,
    inputFingerprint: job.checkpoint.inputFingerprint ?? job.payload.inputFingerprint,
    bindingFingerprint: job.payload.bindingFingerprint,
  })
}

const unique = (values: readonly string[]) => [...new Set(values)].sort()
const equal = (left: unknown, right: unknown) =>
  productKnowledgeHash(left) === productKnowledgeHash(right)

function currentSource(repo: KnowledgeRepository, sourceId: string): KnowledgeSource {
  const source = repo.getSource(sourceId)
  if (!source || source.removed || repo.getMetadata(`cleared-source:${sourceId}`) === '1')
    throw Error('人工问题的来源已变化或移除，请重新核对')
  return source
}

/** 展示定位仅从真实输入与仓储派生；原始问题超字段上限时拒绝，不截掉否定或详细意见。 */
export function createProductHumanQuestion(
  repo: KnowledgeRepository,
  input: {
    kind: ProductHumanQuestion['kind']
    text: string
    details: string[]
    batchIndexes: number[]
    inputs: ProductInputFact[]
  },
): ProductHumanQuestion {
  const inputs = input.inputs.map((item) => productInputFactSchema.parse(item))
  if (unique(inputs.map((item) => item.id)).length !== inputs.length)
    throw Error('人工问题引用的输入ID重复')
  const references = new Map<string, ProductHumanQuestion['sourceRefs'][number]>()
  const sharedSourceIds = new Set<string>()
  for (const fact of inputs)
    for (const evidence of fact.evidence) {
      if (evidence.kind !== 'manual') continue
      const approved = repo.getEntry(evidence.entryId)?.approved
      if (approved?.scope.kind === 'canonical' && approved.revision === evidence.revision)
        for (const ref of approved.sourceRefs) sharedSourceIds.add(ref.sourceId)
    }
  const append = (sourceId: string, excerpt?: string) => {
    const source = currentSource(repo, sourceId)
    let imagePath: string | undefined
    try {
      const parsed: unknown = JSON.parse(source.text)
      const result = z
        .object({ image: z.object({ image_path: z.string().max(1000) }) })
        .safeParse(parsed)
      if (result.success) imagePath = result.data.image.image_path
    } catch {
      // 人工/文档来源可为纯文本，不猜造图片路径。
    }
    const key = productKnowledgeHash({ sourceId, excerpt })
    references.set(key, {
      sourceId,
      label: source.label,
      ...(imagePath ? { imagePath } : {}),
      // 已审同款知识可引用另一店的历史来源；这里只显示定位，不把外店私有原文当成问题正文。
      ...(excerpt === undefined || sharedSourceIds.has(sourceId) ? {} : { excerpt }),
    })
  }
  for (const fact of inputs)
    for (const evidence of fact.evidence) {
      if (evidence.kind === 'source') {
        const source = currentSource(repo, evidence.sourceId)
        const value = productSourceValue(source, evidence.path, evidence.quote)
        if (productKnowledgeHash(value) !== evidence.fingerprint)
          throw Error('人工问题引用的来源内容已变化')
        const text = typeof value === 'string' ? value : JSON.stringify(value)
        append(source.id, text.length <= 10000 ? text : undefined)
      } else if (evidence.kind === 'image') {
        const source = currentSource(repo, evidence.sourceId)
        if (source.bindingId !== evidence.bindingId || source.revision !== evidence.revision)
          throw Error('人工问题引用的图片范围或版本已变化')
        const image = z
          .object({ image: z.object({ assetId: z.string(), sha256: z.string() }) })
          .parse(JSON.parse(source.text)).image
        if (
          image.sha256 !== evidence.imageSha256 ||
          !source.assetIds.includes(image.assetId) ||
          repo.row<{ sha256: string }>('assets', image.assetId)?.sha256 !== evidence.imageSha256
        )
          throw Error('人工问题引用的图片像素已变化')
        append(source.id, fact.text.length <= 10000 ? fact.text : undefined)
      } else if (evidence.kind === 'manual') {
        const entry = repo.getEntry(evidence.entryId),
          approved = entry?.approved
        if (
          !approved ||
          entry.status === 'withdrawn' ||
          entry.status === 'stale' ||
          approved.revision !== evidence.revision
        )
          throw Error('人工问题引用的人工知识已变化')
        if (
          productKnowledgeHash({
            question: approved.question,
            answer: approved.answer,
            scope: approved.scope,
          }) !== evidence.fingerprint
        )
          throw Error('人工问题引用的人工知识内容已变化')
        for (const ref of approved.sourceRefs) append(ref.sourceId)
      }
    }
  const inputFactIds = unique(inputs.map((item) => item.id))
  const skuIds = unique(inputs.flatMap((item) => item.skuIds))
  return productHumanQuestionSchema.parse({
    id: productKnowledgeHash({
      kind: input.kind,
      text: input.text,
      inputs: [...inputs].sort((left, right) => left.id.localeCompare(right.id)),
      inputFactIds,
      skuIds,
    }),
    kind: input.kind,
    text: input.text,
    details: input.details,
    batchIndexes: [...new Set(input.batchIndexes)].sort((left, right) => left - right),
    inputFactIds,
    skuIds,
    sourceRefs: [...references.values()].sort((left, right) =>
      productKnowledgeHash(left).localeCompare(productKnowledgeHash(right)),
    ),
  })
}

export function createProductHumanReviewService(options: {
  repository: KnowledgeRepository
  jobFor: (storeId: string, jobId: string) => KnowledgeJob
  validate: (job: KnowledgeJob) => void
  /** 只核验已落盘建议自身上下文；可选以兼容仅父计划校验的旧注入。 */
  validateAutoFill?: (job: KnowledgeJob) => void
  changed: () => void
}) {
  const repo = options.repository
  function owner(job: KnowledgeJob): ProductBinding {
    const root =
      typeof job.payload.bindingId === 'string' ? repo.getBinding(job.payload.bindingId) : null
    if (
      job.kind !== 'learn' ||
      job.payload.productLearning !== true ||
      !root?.active ||
      root.skuId ||
      root.storeId !== job.storeId
    )
      throw Error('人工问题不属于当前店铺的商品学习任务')
    return root
  }
  function ownedJob(storeId: string, jobId: string) {
    const job = options.jobFor(storeId, jobId)
    if (job.id !== jobId || job.storeId !== storeId) throw Error('人工问题不属于当前店铺')
    owner(job)
    return job
  }
  function stateOf(job: KnowledgeJob): ProductHumanReviewState | null {
    if (job.checkpoint.humanReview === undefined) return null
    const state = productHumanReviewStateSchema.parse(job.checkpoint.humanReview)
    if (
      unique(state.questions.map((item) => item.id)).length !== state.questions.length ||
      unique(state.answers.map((item) => item.questionId)).length !== state.answers.length ||
      state.answers.some(
        (answer) => !state.questions.some((question) => question.id === answer.questionId),
      )
    )
      throw Error('人工问题或回答索引不完整')
    return state
  }
  function questionInputs(job: KnowledgeJob): ProductInputFact[] {
    const candidates: unknown[] = Array.isArray(job.payload.inputs) ? [...job.payload.inputs] : []
    const content = productKnowledgePackageSchema.safeParse(job.checkpoint.content)
    if (content.success) candidates.push(...content.data.inputs)
    if (Array.isArray(job.checkpoint.batches))
      for (const value of job.checkpoint.batches) {
        const batch = productKnowledgePackageSchema.safeParse(value)
        if (batch.success) candidates.push(...batch.data.inputs)
      }
    const results = z
      .array(z.object({ candidate: productKnowledgePackageSchema }).passthrough())
      .safeParse(job.checkpoint.batchResults)
    if (results.success)
      for (const result of results.data) candidates.push(...result.candidate.inputs)
    return candidates.flatMap((value) => {
      const parsed = productInputFactSchema.safeParse(value)
      return parsed.success ? [parsed.data] : []
    })
  }
  function imageAssetFor(
    root: ProductBinding,
    question: ProductHumanQuestion,
    ref: ProductHumanQuestion['sourceRefs'][number],
    inputs: ProductInputFact[],
  ): string | undefined {
    if (!ref.imagePath) return undefined
    const source = repo.getSource(ref.sourceId)
    const binding = source?.bindingId ? repo.getBinding(source.bindingId) : null
    // 已审同款的外店来源只保留原有定位；它不授予当前表单读取外店私有图片的权限。
    if (
      !source ||
      source.removed ||
      repo.getMetadata(`cleared-source:${source.id}`) === '1' ||
      source.storeId !== root.storeId ||
      !binding?.active ||
      binding.storeId !== root.storeId ||
      binding.productId !== root.productId
    )
      return undefined
    let raw: unknown
    try {
      raw = JSON.parse(source.text)
    } catch {
      return undefined
    }
    const parsed = z
      .object({
        image: z.object({
          image_path: z.string(),
          assetId: z.string(),
          sha256: z.string(),
        }),
      })
      .safeParse(raw)
    if (!parsed.success) return undefined
    const image = parsed.data.image
    if (
      image.image_path !== ref.imagePath ||
      !source.assetIds.includes(image.assetId) ||
      repo.row<{ sha256: string }>('assets', image.assetId)?.sha256 !== image.sha256
    )
      return undefined
    // 同路径换图不能显示成旧问题的原图；必须仍匹配任务中真实输入的版本、像素及范围。
    return inputs.some(
      (fact) =>
        question.inputFactIds.includes(fact.id) &&
        fact.evidence.some(
          (evidence) =>
            evidence.kind === 'image' &&
            evidence.sourceId === source.id &&
            evidence.bindingId === binding.id &&
            evidence.revision === source.revision &&
            evidence.imageSha256 === image.sha256,
        ),
    )
      ? image.assetId
      : undefined
  }
  function view(job: KnowledgeJob): ProductHumanReviewView {
    const state = stateOf(job)
    let currentSuggestions = state?.suggestions ?? []
    let currentIssues = state?.autoFillIssues ?? []
    const autoFill = state?.autoFillJobId ? repo.getJob(state.autoFillJobId) : null
    const automatic = autoFill?.payload.automaticFill
    const linkedAutoFill =
      autoFill &&
      autoFill.storeId === job.storeId &&
      autoFill.payload.bindingId === job.payload.bindingId &&
      automatic &&
      typeof automatic === 'object' &&
      'parentJobId' in automatic &&
      automatic.parentJobId === job.id
        ? autoFill
        : null
    let suggestionsFromAutoFillJob = false
    if (
      state &&
      linkedAutoFill &&
      automatic &&
      typeof automatic === 'object' &&
      'reviewRevision' in automatic &&
      automatic.reviewRevision === state?.revision &&
      'sourceFingerprint' in automatic &&
      automatic.sourceFingerprint === state.sourceFingerprint
    ) {
      // 已付费取得的逐批成果按需展示；后一批失败不能隐藏此前合格建议，也不提前作人工确认。
      const partial = z
        .array(productAutoFillSuggestionSchema)
        .safeParse(linkedAutoFill.checkpoint.autoFillSuggestions)
      const unresolved = z
        .array(productAutoFillIssueSchema)
        .safeParse(linkedAutoFill.checkpoint.autoFillIssues)
      if (partial.success) {
        currentSuggestions = partial.data
        suggestionsFromAutoFillJob = true
      }
      if (unresolved.success) {
        currentIssues = unresolved.data
        suggestionsFromAutoFillJob = true
      }
    }
    if (currentSuggestions.length || currentIssues.length) {
      try {
        // 已落盘建议只核验自身问题/资料上下文；父学习计划的模型配置或本任务整理发布版本
        // 变化不应让真实保存的建议从界面消失，也不能因此放宽建议本身的来源范围。
        if (suggestionsFromAutoFillJob && linkedAutoFill && options.validateAutoFill)
          options.validateAutoFill(linkedAutoFill)
        else options.validate(job)
      } catch {
        currentSuggestions = []
        currentIssues = []
      }
    }
    const root = owner(job)
    const inputs = questionInputs(job)
    const totalBatches = Array.isArray(job.checkpoint.batchInputIds)
      ? job.checkpoint.batchInputIds.length
      : 0
    const index = job.checkpoint.batchIndex
    const processedBatches =
      typeof index === 'number' && Number.isSafeInteger(index) && index >= 0
        ? Math.min(index, totalBatches)
        : 0
    return productHumanReviewViewSchema.parse({
      jobId: job.id,
      reviewRevision: state?.revision ?? 0,
      sourceFingerprint: state?.sourceFingerprint ?? humanReviewSourceFingerprint(job),
      phase: state?.phase ?? 'collecting',
      collectionComplete:
        !!state &&
        state.phase !== 'collecting' &&
        totalBatches > 0 &&
        processedBatches >= totalBatches,
      processedBatches,
      passedBatches: Array.isArray(job.checkpoint.batches) ? job.checkpoint.batches.length : 0,
      totalBatches,
      questions:
        state?.questions.map((question) => ({
          ...question,
          sourceRefs: question.sourceRefs.map((ref) => {
            const imageAssetId = imageAssetFor(root, question, ref, inputs)
            return { ...ref, ...(imageAssetId ? { imageAssetId } : {}) }
          }),
          ...(state.answers.find((answer) => answer.questionId === question.id)
            ? { answer: state.answers.find((answer) => answer.questionId === question.id) }
            : {}),
          ...(!state.answers.some((answer) => answer.questionId === question.id) &&
          currentSuggestions.find((suggestion) => suggestion.questionId === question.id)
            ? {
                suggestion: currentSuggestions.find(
                  (suggestion) => suggestion.questionId === question.id,
                ),
              }
            : {}),
          ...(!state.answers.some((answer) => answer.questionId === question.id) &&
          currentIssues.find((issue) => issue.questionId === question.id)
            ? { autoFillIssue: currentIssues.find((issue) => issue.questionId === question.id) }
            : {}),
        })) ?? [],
      ...(state?.childJobId ? { childJobId: state.childJobId } : {}),
      ...(linkedAutoFill
        ? {
            autoFill: {
              jobId: linkedAutoFill.id,
              status: linkedAutoFill.status,
              error: linkedAutoFill.error,
              submittedCalls:
                Number(linkedAutoFill.checkpoint.submittedCalls ?? 0) +
                (typeof automatic === 'object' &&
                automatic !== null &&
                'previousSubmittedCalls' in automatic &&
                typeof automatic.previousSubmittedCalls === 'number'
                  ? automatic.previousSubmittedCalls
                  : 0),
              totalBatches: linkedAutoFill.checkpoint.autoFillTotalBatches ?? 0,
              completedBatches: linkedAutoFill.checkpoint.autoFillIndex ?? 0,
              answerSuggestions: currentSuggestions.filter(
                (suggestion) => suggestion.decision === 'answer',
              ).length,
              unknownSuggestions: currentSuggestions.filter(
                (suggestion) => suggestion.decision === 'keep-unknown',
              ).length,
              unresolvedQuestions: currentIssues.length,
            },
          }
        : {}),
    })
  }
  function sharedReference(
    job: KnowledgeJob,
    question: ProductHumanQuestion,
    root: ProductBinding,
    source: KnowledgeSource,
  ) {
    // 权限只从真实任务里的已审manual输入反查，question/sourceRefs本身不是跨店授权。
    return questionInputs(job).some((input) => {
      if (
        !question.inputFactIds.includes(input.id) ||
        !equal(unique(input.skuIds), unique(question.skuIds))
      )
        return false
      if (!repo.productPacks.inputCurrent(input, root.id)) return false
      return input.evidence.some((evidence) => {
        if (evidence.kind !== 'manual') return false
        const entry = repo.getEntry(evidence.entryId),
          approved = entry?.approved
        return (
          !!approved &&
          entry.status !== 'withdrawn' &&
          entry.status !== 'stale' &&
          approved.field === 'fact' &&
          approved.revision === evidence.revision &&
          approved.scope.kind === 'canonical' &&
          approved.scope.canonicalId === root.canonicalId &&
          productKnowledgeHash({
            question: approved.question,
            answer: approved.answer,
            scope: approved.scope,
          }) === evidence.fingerprint &&
          approved.sourceRefs.some(
            (ref) => ref.sourceId === source.id && ref.revision === source.revision,
          )
        )
      })
    })
  }
  function assertQuestionScope(
    question: ProductHumanQuestion,
    root: ProductBinding,
    job: KnowledgeJob,
  ) {
    for (const ref of question.sourceRefs) {
      const source = currentSource(repo, ref.sourceId)
      const binding = source.bindingId ? repo.getBinding(source.bindingId) : null
      if (
        source.storeId !== root.storeId ||
        !binding?.active ||
        binding.storeId !== root.storeId ||
        binding.productId !== root.productId
      ) {
        if (sharedReference(job, question, root, source)) continue
        throw Error('人工问题引用了其他店铺或商品的来源')
      }
    }
    const skus = new Set(
      repo
        .listBindings(root.canonicalId)
        .filter(
          (binding) => binding.storeId === root.storeId && binding.productId === root.productId,
        )
        .map((binding) => binding.skuId),
    )
    if (question.skuIds.some((skuId) => !skus.has(skuId))) throw Error('人工问题的SKU范围已变化')
  }
  const answerObject = (
    question: ProductHumanQuestion,
    answer: Pick<ProductHumanStoredAnswer, 'questionId' | 'decision' | 'text'>,
  ) => ({
    questionId: question.id,
    question: question.text,
    decision: answer.decision,
    text: answer.text,
    skuIds: question.skuIds,
    inputFactIds: question.inputFactIds,
    sourceRefs: question.sourceRefs,
  })
  function inputFor(
    job: KnowledgeJob,
    question: ProductHumanQuestion,
    answer: ProductHumanStoredAnswer,
  ): ProductInputFact {
    productHumanAnswerSchema.parse({
      questionId: answer.questionId,
      decision: answer.decision,
      text: answer.text,
    })
    const root = owner(job)
    assertQuestionScope(question, root, job)
    const source = currentSource(repo, answer.sourceId)
    const parsed = answerSourceSchema.parse(JSON.parse(source.text))
    if (
      source.kind !== 'manual' ||
      source.storeId !== root.storeId ||
      source.bindingId !== root.id ||
      source.revision !== 1 ||
      source.updatedAt !== answer.savedAt ||
      parsed.ownerJobId !== job.id ||
      !equal(parsed.answer, answerObject(question, answer))
    )
      throw Error('人工回答来源、版本或适用范围已变化，请重新保存回答')
    const result = productHumanAnswerInput(source)
    if (!result) throw Error('人工回答来源标签已变化')
    if (!repo.productPacks.inputCurrent(result, root.id)) throw Error('人工回答来源或SKU已失效')
    return result
  }
  return {
    read(storeId: string, jobId: string): ProductHumanReviewView {
      return view(ownedJob(storeId, jobId))
    },
    save(
      raw: Extract<KnowledgePipelineInput, { action: 'product-review-save' }>,
    ): ProductHumanReviewView {
      const input = knowledgePipelineInputSchema.parse(raw)
      if (input.action !== 'product-review-save') throw Error('不是人工回答保存请求')
      const before = ownedJob(input.storeId, input.jobId),
        beforeState = stateOf(before)
      const sameAnswer = (
        job: KnowledgeJob,
        state: ProductHumanReviewState,
        answer: (typeof input.answers)[number],
      ) => {
        const old = state.answers.find((item) => item.questionId === answer.questionId)
        const question = state.questions.find((item) => item.id === answer.questionId)
        if (!old || !question || old.decision !== answer.decision || old.text !== answer.text)
          return false
        try {
          inputFor(job, question, old)
          return true
        } catch {
          return false
        }
      }
      const assertSave = (job: KnowledgeJob, state: ProductHumanReviewState | null) => {
        if (
          !state ||
          state.phase !== 'awaiting-answers' ||
          !view(job).collectionComplete ||
          ['running', 'queued', 'cancelled'].includes(job.status) ||
          job.checkpoint.state === 'submitted'
        )
          throw Error('资料尚未全部处理完成或当前阶段不允许保存回答')
        if (
          state.revision !== input.expectedReviewRevision ||
          state.sourceFingerprint !== input.sourceFingerprint ||
          state.sourceFingerprint !== humanReviewSourceFingerprint(job)
        )
          throw Error('revision conflict：人工问题或来源已变化，请刷新')
        if (
          unique(input.answers.map((answer) => answer.questionId)).length !== input.answers.length
        )
          throw Error('同一问题不能重复提交回答')
        options.validate(job)
      }
      // 自动保存未改变正文时不增加来源、任务或全仓储revision；所有归属和来源保护仍照常执行。
      assertSave(before, beforeState)
      if (beforeState && input.answers.every((answer) => sameAnswer(before, beforeState, answer)))
        return view(before)
      const result = repo.transaction(() => {
        const job = ownedJob(input.storeId, input.jobId),
          state = stateOf(job),
          root = owner(job)
        assertSave(job, state)
        if (!state) throw Error('人工问题尚未准备完成')
        const answers = new Map(state.answers.map((answer) => [answer.questionId, answer]))
        for (const answer of input.answers) {
          const question = state.questions.find((question) => question.id === answer.questionId)
          if (!question) throw Error('人工回答引用了不存在的问题')
          if (sameAnswer(job, state, answer)) continue
          assertQuestionScope(question, root, job)
          const source = repo.saveSource({
            kind: 'manual',
            storeId: root.storeId,
            bindingId: root.id,
            label: PRODUCT_HUMAN_ANSWER_LABEL,
            text: JSON.stringify({
              schemaVersion: 1,
              ownerJobId: job.id,
              answer: answerObject(question, answer),
            }),
          })
          const stored: ProductHumanStoredAnswer = {
            ...answer,
            sourceId: source.id,
            savedAt: source.updatedAt,
          }
          inputFor(job, question, stored)
          const previous = answers.get(question.id)
          if (previous) {
            const old = repo.getSource(previous.sourceId)
            // 更新只追加新答案；旧来源留历史并撤销当前适用，范围备份也不会复活被替换的答案。
            if (old && !old.removed)
              repo.saveSource({
                id: old.id,
                expectedRevision: old.revision,
                kind: old.kind,
                storeId: old.storeId,
                bindingId: old.bindingId,
                label: old.label,
                text: old.text,
                locator: old.locator,
                assetIds: old.assetIds,
                removed: true,
              })
          }
          answers.set(question.id, stored)
        }
        const humanReview = productHumanReviewStateSchema.parse({
          ...state,
          revision: state.revision + 1,
          answers: [...answers.values()],
          // 旧AI建议可能参考了被修改的真人说明；子任务保留历史，当前表单须重新核对。
          suggestions: [],
          autoFillIssues: [],
        })
        return view(
          repo.updateJob(job.id, {
            expectedRevision: job.revision,
            checkpoint: { ...job.checkpoint, humanReview },
          }),
        )
      })
      options.changed()
      return result
    },
    completionInputs(job: KnowledgeJob): ProductInputFact[] {
      const actual = ownedJob(job.storeId, job.id)
      if (actual.revision !== job.revision) throw Error('revision conflict：人工回答任务已更新')
      const state = stateOf(actual)
      if (
        !state ||
        !view(actual).collectionComplete ||
        state.sourceFingerprint !== humanReviewSourceFingerprint(actual)
      )
        throw Error('人工问题资料未完整收集或来源已变化')
      options.validate(actual)
      return state.questions.map((question) => {
        const answer = state.answers.find((answer) => answer.questionId === question.id)
        if (!answer) throw Error('请先回答全部待核实问题，或明确保留未知')
        return inputFor(actual, question, answer)
      })
    },
    answerReferences(inputs: ProductInputFact[]) {
      return inputs.flatMap((input) => {
        if (input.kind !== 'manual') return []
        return input.evidence.flatMap((evidence) => {
          if (evidence.kind !== 'source') return []
          const source = currentSource(repo, evidence.sourceId)
          const original = productHumanAnswerInput(source)
          if (!original) return []
          // 分批补全可给同一人工input建立局部ID；除ID外仍须完全匹配真实回答来源。
          if (!equal({ ...original, id: input.id }, input))
            throw Error('人工补充与来源内容不一致，不能构造图片回答对应关系')
          const { answer } = answerSourceSchema.parse(JSON.parse(source.text))
          return [
            {
              answerInputFactId: input.id,
              questionId: answer.questionId,
              question: answer.question,
              decision: answer.decision,
              skuIds: answer.skuIds,
              relatedInputFactIds: answer.inputFactIds,
              sources: answer.sourceRefs.map(({ sourceId, label, imagePath }) => ({
                sourceId,
                label,
                ...(imagePath ? { imagePath } : {}),
              })),
            },
          ]
        })
      })
    },
    sourceInputs(source: KnowledgeSource): ProductInputFact[] {
      if (source.label !== PRODUCT_HUMAN_ANSWER_LABEL) return []
      const current = repo.getSource(source.id)
      if (!current || current.removed || repo.getMetadata(`cleared-source:${source.id}`) === '1')
        return []
      if (!equal(current, source)) throw Error('人工回答来源已变化，请刷新原料')
      const parsed = answerSourceSchema.parse(JSON.parse(current.text))
      const job = repo.getJob(parsed.ownerJobId)
      if (!job) {
        // 范围备份会去掉任务；旧question.sourceRefs仅保留标签/原文历史定位快照，不冒充恢复后的当前来源ID。
        // 真正运行证据只指向当前人工source及完整answer tuple，旧removed来源不复活。
        const root = current.bindingId ? repo.getBinding(current.bindingId) : null
        const input = productHumanAnswerInput(current)
        if (
          !root?.active ||
          root.skuId ||
          root.storeId !== current.storeId ||
          !input ||
          !repo.productPacks.inputCurrent(input, root.id)
        )
          throw Error('恢复的人工回答来源或SKU范围已失效')
        return [input]
      }
      const root = owner(job),
        state = stateOf(job)
      if (current.storeId !== root.storeId || current.bindingId !== root.id || !state)
        throw Error('人工回答的商品范围不一致')
      const answer = state.answers.find((item) => item.sourceId === current.id)
      if (!answer) return []
      const question = state.questions.find((item) => item.id === answer.questionId)
      if (!question) throw Error('人工回答缺少所属问题')
      return [inputFor(job, question, answer)]
    },
  }
}
