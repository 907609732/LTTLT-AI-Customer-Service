// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import type { DraftQaHarness } from './helpers/product-draft-qa-contract'
import { productKnowledgePackageSchema } from '../src/shared/contracts/product-knowledge'
import { renderProductKnowledge } from '../src/shared/knowledge/product-package'
import { estimateContextTokens } from '../electron/context-compression'

const harnessPath = '../.local/artifacts/product-draft-qa-20261127/harness.ts'
const modules = import.meta.glob<DraftQaHarness>(
  '../.local/artifacts/product-draft-qa-20261127/harness.ts',
)
// 原实验验证器与本地金标从未入库。提供原件后自动启用；显式要求验证时缺原件应报错。
const experiment = it.skipIf(!modules[harnessPath] && process.env.LINGTU_REQUIRE_DRAFT_QA !== '1')
let harness: DraftQaHarness
beforeEach(async () => {
  const load = modules[harnessPath]
  if (!load)
    throw Error(
      `缺少历史 18 题实验验证器 ${harnessPath}。请恢复原始 harness.ts、完整 18 题及对应本地评分金标，再运行本实验。`,
    )
  harness = await load()
  if (
    typeof harness.DRAFT_QA_SYSTEM !== 'string' ||
    typeof harness.prepareDraftQa !== 'function' ||
    typeof harness.runPreparedDraftQa !== 'function'
  )
    throw Error(`${harnessPath} 需要导出 DRAFT_QA_SYSTEM、prepareDraftQa 和 runPreparedDraftQa。`)
})

/** 合成资料只用于免费离线smoke，不声称是真实店铺商品、真实草稿或自然语言验收金标。 */
function fixture(commonText = '模拟资料：安装前核对设备型号。') {
  const texts = [commonText, '模拟单支规格', '模拟两支规格']
  const scopes = [[], ['mock-single'], ['mock-double']]
  const content = productKnowledgePackageSchema.parse({
    schemaVersion: 1,
    title: '明确标记的模拟商品',
    coveredSkuIds: ['mock-single', 'mock-double'],
    inputs: texts.map((text, index) => ({
      id: `input${index}`,
      text,
      skuIds: scopes[index],
      kind: index ? 'sku' : 'static',
      evidence: [
        {
          kind: 'source',
          sourceId: 'mock-source',
          revision: 1,
          path: [index],
          fingerprint: 'mock-fingerprint',
        },
      ],
      anchors: [],
    })),
    sections: [
      {
        id: 'section',
        title: '模拟资料',
        facts: texts.map((text, index) => ({
          id: `fact${index}`,
          text,
          skuIds: scopes[index],
          inputFactIds: [`input${index}`],
        })),
      },
    ],
    coverage: texts.map((_, index) => ({
      inputFactId: `input${index}`,
      disposition: 'used',
      factIds: [`fact${index}`],
    })),
  })
  const identity = {
    storeId: 'mock-store',
    productId: 'mock-product',
    sourceId: 'mock-draft',
    sourceKind: 'draft' as const,
    singleSkuId: 'mock-single',
    doubleSkuId: 'mock-double',
  }
  return { content, identity }
}

experiment('18题完整复用生产render和估算口径，金标只留本地且明确不是正式首请求', () => {
  const f = fixture()
  const plan = harness.prepareDraftQa(f)
  expect(plan.requests).toHaveLength(18)
  expect(plan.localRubrics).toHaveLength(18)
  expect(plan.formalFirstRequestVerified).toBe(false)
  expect(plan.sourceFreshnessChecked).toBe(false)
  expect(plan.windowBasis).toBe('conservative-16k')
  expect(plan.contextWindowTokens).toBe(16384)
  expect(plan.renderedText).toBe(renderProductKnowledge(f.content))
  expect(plan.requests[0]!.messages[0]!.content).toBe(harness.DRAFT_QA_SYSTEM)
  expect(String(plan.requests[0]!.messages[1]!.content)).toContain(plan.renderedText)
  expect(plan.requests[0]!.estimatedInputTokens).toBe(
    estimateContextTokens(plan.requests[0]!.messages),
  )
  expect(plan.requests[0]!.messageBytes).toBe(
    Buffer.byteLength(JSON.stringify(plan.requests[0]!.messages), 'utf8'),
  )
  expect(JSON.stringify(plan.localRubrics)).toContain('28+25×2=78')
  expect(JSON.stringify(plan.requests.map((item) => item.messages))).not.toContain('28+25×2=78')
  expect(plan.localRubrics.every((item) => item.acceptance === 'pending-human-review')).toBe(true)
  expect(plan.blocked).toBe(false)
})

experiment('真实SKU映射和完整coverage必须存在，完整资料超窗时0调用而不裁正文', async () => {
  const f = fixture()
  expect(() =>
    harness.prepareDraftQa({ ...f, identity: { ...f.identity, doubleSkuId: 'missing' } }),
  ).toThrow('真实单支和两支SKU')
  expect(() => harness.prepareDraftQa({ ...f, content: { ...f.content, coverage: [] } })).toThrow(
    '结构不合格',
  )
  const long = fixture('模拟完整资料：安装前必须核对设备型号和方向。'.repeat(240))
  const plan = harness.prepareDraftQa({ ...long, verifiedContextWindowTokens: 4096 })
  expect(plan.blocked).toBe(true)
  expect(plan.renderedText).toContain(long.content.inputs[0]!.text)
  const complete = vi.fn(async () => '{}')
  await expect(harness.runPreparedDraftQa(plan, { beforeSubmit() {}, complete })).rejects.toThrow(
    '未裁正文或提交模型',
  )
  expect(complete).not.toHaveBeenCalled()
})

experiment(
  '免费mock逐题经过ledger回调并保留实际元数据，格式通过也始终等待人工语义判断',
  async () => {
    const plan = harness.prepareDraftQa(fixture())
    const submitted: string[] = []
    const recorded: string[] = []
    const report = await harness.runPreparedDraftQa(plan, {
      beforeSubmit(request) {
        submitted.push(request.id)
      },
      async complete(input) {
        input.onCompletionMetadata({
          finishReason: 'stop',
          usage: { inputTokens: 1, outputTokens: 1 },
        })
        const question = JSON.parse(String(input.messages[2]!.content)) as { caseId: string }
        const request = plan.requests.find((item) => item.id === question.caseId)!
        return JSON.stringify({
          caseId: request.id,
          reply: '仅为模拟回答，不代表真实商品结论。',
          outcome: request.requiredTool
            ? 'manual'
            : request.id === 'quantity-unresolved'
              ? 'clarify'
              : 'reply',
          requiredTools: request.requiredTool ? [request.requiredTool] : [],
          usedSkuIds: [],
          uncertainty: [],
        })
      },
      record(record) {
        recorded.push(record.caseId)
      },
    })
    expect(submitted).toEqual(plan.requests.map((item) => item.id))
    expect(recorded).toEqual(submitted)
    expect(report.records).toHaveLength(18)
    expect(
      report.records.every(
        (record) => record.status === 'received' && !record.automatedFlags.length,
      ),
    ).toBe(true)
    expect(
      report.records.every((record) => record.semanticAcceptance === 'pending-human-review'),
    ).toBe(true)
    expect(report.records[0]!.metadata!.usage).toEqual({ inputTokens: 1, outputTokens: 1 })
    expect(report.formalFirstRequestVerified).toBe(false)
  },
)

experiment('无metadata的未知网络结果保留不确定状态并停止，不自动重发或继续收费', async () => {
  const plan = harness.prepareDraftQa(fixture())
  const complete = vi.fn(async () => {
    throw Error('仅模拟网络中断')
  })
  const report = await harness.runPreparedDraftQa(plan, { beforeSubmit() {}, complete })
  expect(complete).toHaveBeenCalledTimes(1)
  expect(report.records).toHaveLength(1)
  expect(report.records[0]).toMatchObject({
    status: 'response-unknown',
    semanticAcceptance: 'pending-human-review',
  })
  expect(report.records[0]!.rawResponse).toBeUndefined()
})
