// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type {
  ImageLearningResult,
  ProductInputFact,
} from '../src/shared/contracts/product-knowledge'
import { productKnowledgePackageSchema } from '../src/shared/contracts/product-knowledge'
import {
  renderProductKnowledge,
  validateProductKnowledgeStructure,
} from '../src/shared/knowledge/product-package'
import {
  assembleProductImageUnknowns,
  productBatchSkuIds,
  productRetainedUnknownInputs,
} from '../src/shared/knowledge/product-scope'
import {
  PRODUCT_FUSION_SCOPED_WIRE_VERSION,
  createProductFusionScopedPartitions,
  productFusionScopedOutputWireSchema,
  restoreProductFusionScopedOutput,
  type ProductFusionScopedPartition,
  type ProductFusionScopedScopeRow,
} from '../electron/knowledge/product-fusion-scoped'
import {
  ProductFusionWireError,
  createProductFusionAliases,
  restoreProductFusionOutput,
  type ProductFusionWireErrorCode,
} from '../electron/knowledge/product-fusion-wire'
import {
  ProductFusionGroupsError,
  encodeProductFusionGroups,
  encodeProductFusionScopedGroups,
  restoreProductFusionCoverageGroupsOutput,
  restoreProductFusionGroupsOutput,
  restoreProductFusionGroupsWithLiteralCitations,
  restoreProductFusionScopedGroupsOutput,
  type ProductFusionGroupsOptions,
} from '../electron/knowledge/product-fusion-groups'
import { restoreProductFusionCoverageOutput } from '../electron/knowledge/product-fusion-coverage'
import {
  IMAGE_PREPROCESSING_VERSION,
  IMAGE_UNDERSTANDING_PROMPT_VERSION,
  imageUnderstandingCacheKey,
  imageUnderstandingContextFingerprint,
} from '../electron/knowledge/image-understanding'

type Wire = z.input<typeof productFusionScopedOutputWireSchema>
/** 合成数据仅检验传输、范围与原程序约束，不能代表真实商品语义或模型审查已通过。 */
function input(id: string, skuIds: string[] = []): ProductInputFact {
  return {
    id,
    text: `原文${id}：约4g，不含挂链，不支持复制。`,
    skuIds,
    kind: 'static',
    protected: false,
    anchors: ['约4g', '不含挂链', '不支持复制'],
    conditions: ['先确认型号M1'],
    exceptions: ['不含挂链'],
    steps: ['先核对型号', '再添加卡片', '最后验证开锁'],
    evidence: [
      {
        kind: 'source',
        sourceId: `source-${id}`,
        revision: 1,
        path: [],
        fingerprint: `hash-${id}`,
      },
    ],
  }
}
function fixture() {
  const common = input('a-common')
  const sku = { ...input('n-sku', ['sku-b', 'sku-a']), protected: true }
  const other = input('z-other')
  const unknown = {
    ...input('m-unknown', ['sku-a']),
    kind: 'image' as const,
    text: '图片待核实限制：原图第2/2区域：型号末位无法辨清。',
    anchors: [],
  }
  const inputs = [other, unknown, sku, common]
  const partitions = createProductFusionScopedPartitions(
    inputs
      .filter((row) => row !== unknown)
      .map((row) => ({ inputFactId: row.id, skuIds: row.skuIds, originalScopes: [row.skuIds] })),
  )
  return { inputs, common, sku, other, unknown, partitions, raw: output(inputs, partitions) }
}
function output(inputs: ProductInputFact[], partitions: ProductFusionScopedPartition[]): Wire {
  const aliases = createProductFusionAliases(inputs)
  const aliasByInput = new Map(
    Object.entries(aliases.aliasToInputId).map(([alias, id]) => [id, alias]),
  )
  return {
    title: '范围传输合成夹具',
    partitions: partitions.map((partition) => ({
      id: partition.id,
      sections: [
        {
          id: 'section',
          title: '规格及使用',
          facts: partition.inputFactIds.map((id, index) => {
            const row = inputs.find((input) => input.id === id)!
            return {
              id: `fact-${index + 1}`,
              text: row.text,
              conditions: row.conditions ?? [],
              exceptions: row.exceptions ?? [],
              steps: row.steps ?? [],
              risk: 'normal',
              protected: row.protected,
            }
          }),
        },
      ],
      coverage: partition.inputFactIds.map((id, index) => ({
        inputFactId: aliasByInput.get(id)!,
        disposition: 'used',
        factIds: [`fact-${index + 1}`],
        reason: '',
      })),
    })),
    conflicts: [],
    unknowns: ['原文F001、S1/fact-1和型号M1不能被当作引用字段替换。'],
  }
}
function code(action: () => unknown, expected: ProductFusionWireErrorCode) {
  try {
    action()
    throw Error('预期的固定范围错误没有发生')
  } catch (cause) {
    expect(cause).toBeInstanceOf(ProductFusionWireError)
    expect((cause as ProductFusionWireError).code).toBe(expected)
  }
}
function groupCode(action: () => unknown, expected: string) {
  try {
    action()
    throw Error('预期的分组输入错误没有发生')
  } catch (cause) {
    expect(cause).toBeInstanceOf(ProductFusionGroupsError)
    expect((cause as ProductFusionGroupsError).code).toBe(expected)
  }
}

describe('V5固定范围的纯传输', () => {
  it('固定真实范围，精确全局F转局部F，原条件/否定/单位/顺序及受保护SKU原序完整不变', () => {
    const f = fixture(),
      before = structuredClone(f)
    expect(PRODUCT_FUSION_SCOPED_WIRE_VERSION).toBe('product-fusion-scoped-coverage-v5')
    const restored = restoreProductFusionScopedOutput(f.raw, f.inputs, f.partitions)
    for (const row of [f.common, f.sku, f.other]) {
      const fact = restored.sections
        .flatMap((section) => section.facts)
        .find((fact) => fact.inputFactIds.includes(row.id))!
      expect(fact).toMatchObject({
        text: row.text,
        skuIds: row.skuIds,
        inputFactIds: [row.id],
        conditions: row.conditions,
        exceptions: row.exceptions,
        steps: row.steps,
        protected: row.protected,
      })
    }
    expect(
      restored.sections.find((section) => section.facts.some((fact) => fact.protected))!.facts[0]!
        .skuIds,
    ).toEqual(['sku-b', 'sku-a'])
    expect(restored.inputs).toEqual(f.inputs)
    expect(restored.coverage.map((row) => row.inputFactId)).toEqual([
      'z-other',
      'n-sku',
      'a-common',
    ])
    expect(restored.unknowns).toEqual(f.raw.unknowns)
    expect(Object.hasOwn(restored, 'passed')).toBe(false)
    const final = assembleProductImageUnknowns(restored)
    expect(validateProductKnowledgeStructure(final)).toEqual([])
    expect(final.unknowns).toContain(`${f.unknown.text}（适用SKU：sku-a）`)
    expect(final.coverage.find((row) => row.inputFactId === f.unknown.id)).toMatchObject({
      disposition: 'unclear',
      factIds: [],
    })
    expect(productKnowledgePackageSchema.safeParse(final).success).toBe(true)
    expect(f).toEqual(before)
  })

  it('分区及输入排序确定性，canonical同集合异顺序保守分开，原scope集合不同也分开', () => {
    const rows: ProductFusionScopedScopeRow[] = [
      { inputFactId: 'b', skuIds: [], originalScopes: [[], ['sku-a']] },
      { inputFactId: 'a', skuIds: [], originalScopes: [[]] },
      { inputFactId: 'c', skuIds: [], originalScopes: [['sku-a'], []] },
      { inputFactId: 'd', skuIds: ['b', 'a'], originalScopes: [['a', 'b']] },
      { inputFactId: 'e', skuIds: ['a', 'b'], originalScopes: [['b', 'a']] },
    ]
    const result = createProductFusionScopedPartitions(rows)
    expect(createProductFusionScopedPartitions([...rows].reverse())).toEqual(result)
    expect(result).toHaveLength(4)
    expect(result.find((partition) => partition.inputFactIds.includes('b'))!.inputFactIds).toEqual([
      'b',
      'c',
    ])
    expect(result.map((partition) => partition.id)).toEqual(['S1', 'S2', 'S3', 'S4'])
  })

  it('局部同名只属于各自命名空间，跨范围冲突必须精确引用完整存在ID', () => {
    const f = fixture()
    f.raw.conflicts = [
      {
        id: 'conflict',
        scope: 'facts',
        factIds: ['S1/fact-1', 'S2/fact-1'],
        sectionIds: ['S1/section'],
        skuIds: ['sku-a'],
        reason: '真实待核冲突，不作语义通过',
      },
    ]
    const restored = restoreProductFusionScopedOutput(f.raw, f.inputs, f.partitions)
    expect(restored.conflicts).toEqual(f.raw.conflicts)
    expect(
      new Set(restored.sections.flatMap((section) => section.facts.map((fact) => fact.id))).size,
    ).toBe(3)
    expect(validateProductKnowledgeStructure(assembleProductImageUnknowns(restored))).toEqual([])
  })

  it('每条普通输入显式排除仍要求真理由，保护输入排除与漏锚点仍由原校验拒绝', () => {
    const f = fixture()
    const skuPartition = f.raw.partitions.find(
      (partition) => partition.coverage[0]!.inputFactId === 'F003',
    )!
    skuPartition.sections = []
    skuPartition.coverage[0] = {
      inputFactId: 'F003',
      disposition: 'marketing',
      factIds: [],
      reason: '模型的明确排除',
    }
    const restored = restoreProductFusionScopedOutput(f.raw, f.inputs, f.partitions)
    expect(validateProductKnowledgeStructure(assembleProductImageUnknowns(restored))).toContain(
      '受保护人工知识被排除',
    )
    const wrong = fixture()
    const commonPartition = wrong.raw.partitions.find((partition) =>
      partition.coverage.some((row) => row.inputFactId === 'F001'),
    )!
    commonPartition.sections[0]!.facts[0]!.text = '约5g，包含挂链，支持复制。'
    commonPartition.sections[0]!.facts[0]!.exceptions = []
    const decoded = restoreProductFusionScopedOutput(wrong.raw, wrong.inputs, wrong.partitions)
    expect(validateProductKnowledgeStructure(assembleProductImageUnknowns(decoded))).toContain(
      '关键原文遗漏：约4g',
    )
    expect(validateProductKnowledgeStructure(assembleProductImageUnknowns(decoded))).toContain(
      '关键原文遗漏：不支持复制',
    )
  })

  it('一输入多事实和同scope多输入合并保留显式边，程序不从正文补出其他引用', () => {
    const f = fixture()
    const partition = f.raw.partitions.find((partition) => partition.coverage.length === 2)!
    partition.coverage[0]!.factIds = ['fact-1', 'fact-2']
    partition.coverage[1]!.disposition = 'duplicate'
    partition.coverage[1]!.factIds = ['fact-2']
    const restored = restoreProductFusionScopedOutput(f.raw, f.inputs, f.partitions)
    const section = restored.sections.find((section) => section.id === `${partition.id}/section`)!
    expect(section.facts.map((fact) => fact.inputFactIds)).toEqual([
      ['a-common'],
      ['a-common', 'z-other'],
    ])
    expect(section.facts.map((fact) => fact.skuIds)).toEqual([[], []])
  })

  it('S1与S10同局部ID精确隔离，命名空间冲突不按前缀模糊匹配', () => {
    const inputs = Array.from({ length: 10 }, (_, index) =>
      input(`input-${index}`, [`sku-${index}`]),
    )
    const partitions = createProductFusionScopedPartitions(
      inputs.map((row) => ({
        inputFactId: row.id,
        skuIds: row.skuIds,
        originalScopes: [row.skuIds],
      })),
    )
    const raw = output(inputs, partitions)
    raw.conflicts = [
      {
        id: 'c',
        scope: 'facts',
        factIds: ['S1/fact-1', 'S10/fact-1'],
        sectionIds: ['S10/section'],
        skuIds: [],
        reason: '两个确切范围的待核冲突',
      },
    ]
    const restored = restoreProductFusionScopedOutput(raw, inputs, partitions)
    const all = restored.sections.flatMap((section) => section.facts)
    expect(
      restored.conflicts[0]!.factIds.map((id) => all.find((fact) => fact.id === id)!.inputFactIds),
    ).toEqual([partitions[0]!.inputFactIds, partitions[9]!.inputFactIds])
    expect(validateProductKnowledgeStructure(restored)).toEqual([])
  })

  it('同集合不同数组顺序的保护输入分别保留原序，不通过排序制造保护知识变化', () => {
    const inputs = [
      { ...input('first', ['b', 'a']), protected: true },
      { ...input('second', ['a', 'b']), protected: true },
    ]
    const partitions = createProductFusionScopedPartitions(
      inputs.map((row) => ({
        inputFactId: row.id,
        skuIds: row.skuIds,
        originalScopes: [row.skuIds],
      })),
    )
    expect(partitions).toHaveLength(2)
    const restored = restoreProductFusionScopedOutput(
      output(inputs, partitions),
      inputs,
      partitions,
    )
    for (const source of inputs)
      expect(
        restored.sections
          .flatMap((section) => section.facts)
          .find((fact) => fact.inputFactIds.includes(source.id))!.skuIds,
      ).toEqual(source.skuIds)
    expect(validateProductKnowledgeStructure(restored)).toEqual([])
  })

  it('全部原料均为保留未知时零分区，原文/范围仍经原装配逐条保留', () => {
    const f = fixture(),
      inputs = [f.unknown]
    const encoded = encodeProductFusionScopedGroups(payload(inputs), inputs)
    expect(encoded.messagesPayload.scopedInputs).toEqual([])
    const raw: Wire = { title: '仅未知资料', partitions: [], conflicts: [], unknowns: [] }
    const decoded = restoreProductFusionScopedGroupsOutput(raw, inputs)
    expect(decoded.sections).toEqual([])
    const final = assembleProductImageUnknowns(decoded)
    expect(final.inputs).toEqual(inputs)
    expect(final.unknowns).toEqual([`${f.unknown.text}（适用SKU：sku-a）`])
    expect(final.coverage).toEqual([
      {
        inputFactId: f.unknown.id,
        disposition: 'unclear',
        factIds: [],
        reason: '仅作为待核实限制保留于unknowns，不作为已证实事实；适用SKU：sku-a',
      },
    ])
    expect(validateProductKnowledgeStructure(final)).toEqual([])
  })

  const invalid: {
    name: string
    code: ProductFusionWireErrorCode
    change(f: ReturnType<typeof fixture>): unknown
  }[] = [
    {
      name: '缺整个分区',
      code: 'missing-coverage',
      change: (f) => {
        f.raw.partitions.pop()
      },
    },
    {
      name: '重复整个分区',
      code: 'duplicate-reference',
      change: (f) => {
        f.raw.partitions.push(structuredClone(f.raw.partitions[0]!))
      },
    },
    {
      name: '未知分区',
      code: 'invalid-reference',
      change: (f) => {
        f.raw.partitions[0]!.id = 'S99'
      },
    },
    {
      name: '跨scope普通coverage',
      code: 'unknown-coverage',
      change: (f) => {
        f.raw.partitions[0]!.coverage[0]!.inputFactId =
          f.raw.partitions[1]!.coverage[0]!.inputFactId
      },
    },
    {
      name: '未知限制不得当普通依据',
      code: 'unknown-coverage',
      change: (f) => {
        f.raw.partitions[0]!.coverage[0]!.inputFactId = 'F002'
      },
    },
    {
      name: '未知限制也不得显式unclear',
      code: 'unknown-coverage',
      change: (f) => {
        f.raw.partitions[0]!.coverage.push({
          inputFactId: 'F002',
          disposition: 'unclear',
          factIds: [],
          reason: '仍由程序保留',
        })
      },
    },
    {
      name: '假全局F',
      code: 'unknown-alias',
      change: (f) => {
        f.raw.partitions[0]!.coverage[0]!.inputFactId = 'F999'
      },
    },
    {
      name: '直接真ID不是全局别名',
      code: 'unknown-alias',
      change: (f) => {
        f.raw.partitions[0]!.coverage[0]!.inputFactId = f.sku.id
      },
    },
    {
      name: '输入别名首尾空格',
      code: 'invalid-output-schema',
      change: (f) => {
        f.raw.partitions[0]!.coverage[0]!.inputFactId = ' F003'
      },
    },
    {
      name: '旧factSKU字段',
      code: 'invalid-output-schema',
      change: (f) => ({
        ...f.raw,
        partitions: [
          {
            ...f.raw.partitions[0],
            sections: [
              {
                ...f.raw.partitions[0]!.sections[0],
                facts: [{ ...f.raw.partitions[0]!.sections[0]!.facts[0], skuIds: [] }],
              },
            ],
          },
          ...f.raw.partitions.slice(1),
        ],
      }),
    },
    {
      name: '旧fact反引字段',
      code: 'invalid-output-schema',
      change: (f) => ({
        ...f.raw,
        partitions: [
          {
            ...f.raw.partitions[0],
            sections: [
              {
                ...f.raw.partitions[0]!.sections[0],
                facts: [{ ...f.raw.partitions[0]!.sections[0]!.facts[0], inputFactIds: [] }],
              },
            ],
          },
          ...f.raw.partitions.slice(1),
        ],
      }),
    },
    {
      name: '旧rootsections不能转换消费',
      code: 'invalid-output-schema',
      change: (f) => ({ ...f.raw, sections: [] }),
    },
    {
      name: '分区自行添加SKU字段',
      code: 'invalid-output-schema',
      change: (f) => ({
        ...f.raw,
        partitions: [{ ...f.raw.partitions[0], skuIds: [] }, ...f.raw.partitions.slice(1)],
      }),
    },
    {
      name: 'coverage假局部factID',
      code: 'coverage-fact-mismatch',
      change: (f) => {
        f.raw.partitions[0]!.coverage[0]!.factIds = ['missing']
      },
    },
    {
      name: 'coverage不能使用全命名空间',
      code: 'invalid-output-schema',
      change: (f) => {
        f.raw.partitions[0]!.coverage[0]!.factIds = ['S1/fact-1']
      },
    },
    {
      name: '局部factID冒充命名空间',
      code: 'invalid-output-schema',
      change: (f) => {
        f.raw.partitions[0]!.sections[0]!.facts[0]!.id = 'S9/fact'
      },
    },
    {
      name: '局部章节ID冒充命名空间',
      code: 'invalid-output-schema',
      change: (f) => {
        f.raw.partitions[0]!.sections[0]!.id = 'S9/section'
      },
    },
    {
      name: '过长局部ID不截断',
      code: 'invalid-output-schema',
      change: (f) => {
        f.raw.partitions[0]!.sections[0]!.facts[0]!.id = 'x'.repeat(181)
      },
    },
    {
      name: '缺普通coverage',
      code: 'missing-coverage',
      change: (f) => {
        f.raw.partitions[0]!.coverage = []
      },
    },
    {
      name: '重复coverage',
      code: 'duplicate-coverage',
      change: (f) => {
        f.raw.partitions[0]!.coverage.push(structuredClone(f.raw.partitions[0]!.coverage[0]!))
      },
    },
    {
      name: '重复factID',
      code: 'duplicate-fact-id',
      change: (f) => {
        f.raw.partitions[0]!.sections[0]!.facts.push(
          structuredClone(f.raw.partitions[0]!.sections[0]!.facts[0]!),
        )
      },
    },
    {
      name: '重复章节ID',
      code: 'duplicate-reference',
      change: (f) => {
        f.raw.partitions[0]!.sections.push({ id: 'section', title: '重复', facts: [] })
      },
    },
    {
      name: '孤立事实不补边',
      code: 'used-without-reference',
      change: (f) => {
        f.raw.partitions[0]!.sections[0]!.facts.push({
          ...f.raw.partitions[0]!.sections[0]!.facts[0]!,
          id: 'orphan',
        })
      },
    },
    {
      name: 'used空边',
      code: 'used-without-reference',
      change: (f) => {
        f.raw.partitions[0]!.coverage[0]!.factIds = []
      },
    },
    {
      name: '排除却被引用',
      code: 'excluded-with-reference',
      change: (f) => {
        f.raw.partitions[0]!.coverage[0]!.disposition = 'out-of-scope'
        f.raw.partitions[0]!.coverage[0]!.reason = '已有理由'
      },
    },
    {
      name: '排除空理由',
      code: 'excluded-without-reason',
      change: (f) => {
        f.raw.partitions[0]!.sections = []
        f.raw.partitions[0]!.coverage[0] = {
          inputFactId: 'F003',
          disposition: 'unclear',
          factIds: [],
          reason: '  ',
        }
      },
    },
    {
      name: '冲突局部factID不猜命名空间',
      code: 'invalid-reference',
      change: (f) => {
        f.raw.conflicts = [
          { id: 'c', scope: 'facts', factIds: ['fact-1'], sectionIds: [], reason: '未提供完整ID' },
        ]
      },
    },
    {
      name: '冲突假命名空间factID',
      code: 'invalid-reference',
      change: (f) => {
        f.raw.conflicts = [
          { id: 'c', scope: 'facts', factIds: ['S10/fact-1'], sectionIds: [], reason: '不存在' },
        ]
      },
    },
    {
      name: '冲突假章节ID',
      code: 'invalid-reference',
      change: (f) => {
        f.raw.conflicts = [
          { id: 'c', scope: 'section', factIds: [], sectionIds: ['S1/missing'], reason: '不存在' },
        ]
      },
    },
    {
      name: '冲突重复引用',
      code: 'duplicate-reference',
      change: (f) => {
        f.raw.conflicts = [
          {
            id: 'c',
            scope: 'facts',
            factIds: ['S1/fact-1', 'S1/fact-1'],
            sectionIds: [],
            reason: '重复',
          },
        ]
      },
    },
    {
      name: 'unknown对象不能静默转字串',
      code: 'invalid-output-schema',
      change: (f) => ({ ...f.raw, unknowns: [{ text: '未知' }] }),
    },
    {
      name: 'coverage必须显式factIds',
      code: 'invalid-output-schema',
      change: (f) => ({
        ...f.raw,
        partitions: [
          {
            ...f.raw.partitions[0],
            coverage: [{ inputFactId: 'F003', disposition: 'used', reason: '' }],
          },
          ...f.raw.partitions.slice(1),
        ],
      }),
    },
  ]
  for (const item of invalid)
    it(item.name, () => {
      const f = fixture(),
        changed = item.change(f)
      code(
        () => restoreProductFusionScopedOutput(changed ?? f.raw, f.inputs, f.partitions),
        item.code,
      )
    })

  it('总章节超公共容量显式拒绝，不裁剪后半分区', () => {
    const f = fixture()
    f.raw.partitions[0]!.sections.push(
      ...Array.from({ length: 199 }, (_, i) => ({
        id: `empty-${i}`,
        title: '完整保留',
        facts: [],
      })),
    )
    code(
      () => restoreProductFusionScopedOutput(f.raw, f.inputs, f.partitions),
      'invalid-output-schema',
    )
  })

  const proofInvalid: { name: string; change(f: ReturnType<typeof fixture>): void }[] = [
    {
      name: '程序范围漏普通输入',
      change: (f) => {
        f.partitions.find((p) => p.inputFactIds.length === 2)!.inputFactIds.pop()
      },
    },
    {
      name: '程序范围重复输入',
      change: (f) => {
        f.partitions[0]!.inputFactIds.push(f.partitions[0]!.inputFactIds[0]!)
      },
    },
    {
      name: '程序分区未知输入',
      change: (f) => {
        f.partitions[0]!.inputFactIds[0] = 'fake'
      },
    },
    {
      name: '程序分区使用未知限制',
      change: (f) => {
        f.partitions[0]!.inputFactIds[0] = f.unknown.id
      },
    },
    {
      name: '程序分区自行扩大SKU',
      change: (f) => {
        f.partitions[0]!.skuIds.push('other-sku')
      },
    },
    {
      name: '程序分区SKU重复不能洗掉',
      change: (f) => {
        f.partitions[0]!.skuIds.push(f.partitions[0]!.skuIds[0]!)
      },
    },
    {
      name: '程序原scope重复',
      change: (f) => {
        f.partitions[0]!.originalScopes.push([...f.partitions[0]!.originalScopes[0]!])
      },
    },
    {
      name: '程序原scope漏canonical',
      change: (f) => {
        f.partitions[0]!.originalScopes = [['other-sku']]
      },
    },
    {
      name: '程序分区不能空',
      change: (f) => {
        f.partitions[0]!.inputFactIds = []
      },
    },
    {
      name: '程序分区ID非确定性',
      change: (f) => {
        f.partitions[0]!.id = 'S99'
      },
    },
  ]
  for (const item of proofInvalid)
    it(item.name, () => {
      const f = fixture()
      item.change(f)
      code(
        () => restoreProductFusionScopedOutput(f.raw, f.inputs, f.partitions),
        'invalid-alias-table',
      )
    })
})

function pixel(): ImageLearningResult {
  const contentHash = 'fixture-sha',
    modelFingerprint = 'fixture-model'
  return {
    schemaVersion: 1,
    id: 'pixel',
    contentHash,
    assetId: contentHash,
    cacheKey: imageUnderstandingCacheKey({ contentHash, modelFingerprint }),
    promptVersion: IMAGE_UNDERSTANDING_PROMPT_VERSION,
    preprocessingVersion: IMAGE_PREPROCESSING_VERSION,
    modelFingerprint,
    contextFingerprint: imageUnderstandingContextFingerprint('single'),
    viewMode: 'single',
    status: 'complete',
    finishReason: 'stop',
    createdAt: 1,
    rawResponse: JSON.stringify({
      facts: [
        { text: '图中文字约4g，不含挂链。', kind: 'visible', conditions: [], sequence: null },
      ],
      unknowns: ['原图第2/2区域：不可读。'],
    }),
    result: {
      facts: [{ text: '图中文字约4g，不含挂链。', kind: 'visible', anchors: ['约4g', '不含挂链'] }],
      unknowns: ['原图第2/2区域：不可读。'],
    },
  }
}
function groupFixture() {
  const row = pixel()
  const image = (
    id: string,
    skuIds: string[],
    text = '图中文字约4g，不含挂链。',
  ): ProductInputFact => ({
    ...input(id, skuIds),
    kind: 'image',
    text,
    protected: false,
    anchors: text.startsWith('图片待核实限制') ? [] : ['约4g', '不含挂链'],
    evidence: [
      {
        kind: 'image',
        sourceId: `source-${id}`,
        revision: 1,
        resultId: row.id,
        imageSha256: row.contentHash,
        bindingId: `binding-${id}`,
      },
    ],
  })
  const common = image('z-common', []),
    sku = image('a-sku', ['sku-one'])
  const unknownCommon = image('u-common', [], '图片待核实限制：原图第2/2区域：不可读。')
  const unknownSku = image('u-sku', ['sku-one'], '图片待核实限制：原图第2/2区域：不可读。')
  const standalone = input('b-standalone')
  const inputs = [sku, unknownSku, common, unknownCommon, standalone]
  return {
    inputs,
    common,
    sku,
    unknownCommon,
    unknownSku,
    standalone,
    options: { pixelResults: [row] } satisfies ProductFusionGroupsOptions,
  }
}
function payload(inputs: ProductInputFact[]) {
  const retained = new Set(productRetainedUnknownInputs(inputs).map((row) => row.id))
  return {
    title: '完整原始标题F001',
    skuIds: productBatchSkuIds(inputs),
    inputFacts: structuredClone(inputs.filter((row) => !retained.has(row.id))),
    programRetainedUnknowns: inputs
      .filter((row) => retained.has(row.id))
      .map((row) => ({ inputFactId: row.id, text: row.text, skuIds: row.skuIds })),
    inputSourceGroups: [
      {
        sourceIds: inputs.flatMap((row) =>
          row.evidence.map((evidence) =>
            evidence.kind === 'source' || evidence.kind === 'image' ? evidence.sourceId : 'manual',
          ),
        ),
        inputFactIds: inputs.map((row) => row.id),
      },
    ],
    metadata: { hash: 'original-hash', extra: { keep: ['完整原文', 'F001', '不删除未知字段'] } },
  }
}
const compactInput = z.object({
  id: z.string(),
  text: z.string(),
  conditions: z.array(z.string()).optional(),
  exceptions: z.array(z.string()).optional(),
  steps: z.array(z.string()).optional(),
  protected: z.boolean(),
})
function modelOutput(
  scopedInputs: ReturnType<
    typeof encodeProductFusionScopedGroups
  >['messagesPayload']['scopedInputs'],
): Wire {
  return {
    title: '合成图分区输出',
    partitions: scopedInputs.map((partition) => ({
      id: partition.id,
      sections: [
        {
          id: 'section',
          title: '完整观察',
          facts: partition.inputFacts.map((value, index) => {
            const row = compactInput.parse(value)
            return {
              id: `fact-${index + 1}`,
              text: row.text,
              conditions: row.conditions ?? [],
              exceptions: row.exceptions ?? [],
              steps: row.steps ?? [],
              protected: row.protected,
              risk: 'normal',
            }
          }),
        },
      ],
      coverage: partition.inputFacts.map((value, index) => ({
        inputFactId: compactInput.parse(value).id,
        disposition: 'used',
        factIds: [`fact-${index + 1}`],
        reason: '',
      })),
    })),
    conflicts: [],
    unknowns: ['模型未知不能替代原图的逐scope限制。'],
  }
}

describe('V5真实分组计划接线', () => {
  it('同像素跨scope和普通通用输入分不同分区，全部字面原文/来源/未知/metadata与globalF保留', () => {
    const f = groupFixture(),
      original = payload(f.inputs),
      before = structuredClone({ f, original })
    const old = encodeProductFusionGroups(original, f.inputs, f.options)
    const encoded = encodeProductFusionScopedGroups(original, f.inputs, f.options)
    expect(encoded.hasGroups).toBe(true)
    expect(encoded.messagesPayload).not.toHaveProperty('inputFacts')
    expect(encoded.messagesPayload.scopedInputs).toHaveLength(2)
    const flat = encoded.messagesPayload.scopedInputs.flatMap((p) => p.inputFacts)
    expect(flat).toEqual(expect.arrayContaining(old.messagesPayload.inputFacts))
    expect(flat).toHaveLength(old.messagesPayload.inputFacts.length)
    const { inputFacts: oldInputs, ...oldMetadata } = old.messagesPayload
    expect(oldInputs).toHaveLength(2)
    const { scopedInputs, ...metadata } = encoded.messagesPayload
    expect(metadata).toEqual(oldMetadata)
    expect(scopedInputs.find((partition) => partition.originalScopes.length === 2)!.skuIds).toEqual(
      [],
    )
    expect(encoded.contextFingerprint).not.toBe(old.contextFingerprint)
    expect(
      encodeProductFusionScopedGroups(original, [...f.inputs].reverse(), f.options)
        .contextFingerprint,
    ).toBe(encoded.contextFingerprint)
    const raw = modelOutput(scopedInputs),
      rawBefore = structuredClone(raw)
    const restored = restoreProductFusionScopedGroupsOutput(raw, f.inputs, f.options)
    expect(restored.inputs).toEqual(f.inputs)
    expect(restored.sections.flatMap((section) => section.facts)).toHaveLength(3)
    for (const source of [f.common, f.sku, f.standalone]) {
      const facts = restored.sections
        .flatMap((section) => section.facts)
        .filter((fact) => fact.inputFactIds.includes(source.id))
      expect(facts).toHaveLength(1)
      expect(facts[0]).toMatchObject({
        text: source.text,
        skuIds: source.skuIds,
        inputFactIds: [source.id],
        conditions: source.conditions,
        exceptions: source.exceptions,
        steps: source.steps,
      })
    }
    const final = assembleProductImageUnknowns(restored)
    expect(validateProductKnowledgeStructure(final)).toEqual([])
    expect(final.coverage).toHaveLength(f.inputs.length)
    expect(final.unknowns).toContain(f.unknownCommon.text + '（适用：商品通用）')
    expect(final.unknowns).toContain(f.unknownSku.text + '（适用SKU：sku-one）')
    expect(renderProductKnowledge(final)).toContain('约4g，不含挂链。')
    expect(raw).toEqual(rawBefore)
    expect({ f, original }).toEqual(before)
  })

  it('namespaced冲突随原scope展开映射到真实事实，章节不丢命名空间', () => {
    const f = groupFixture(),
      encoded = encodeProductFusionScopedGroups(payload(f.inputs), f.inputs, f.options)
    const raw = modelOutput(encoded.messagesPayload.scopedInputs)
    const group = encoded.messagesPayload.scopedInputs.find((p) => p.originalScopes.length === 2)!
    raw.conflicts = [
      {
        id: 'c',
        scope: 'facts',
        factIds: [`${group.id}/fact-1`],
        sectionIds: [`${group.id}/section`],
        skuIds: ['sku-one'],
        reason: '范围内真实待核，不作语义通过',
      },
    ]
    const restored = restoreProductFusionScopedGroupsOutput(raw, f.inputs, f.options)
    expect(restored.conflicts[0]!.factIds).toHaveLength(2)
    const all = restored.sections.flatMap((section) => section.facts)
    expect(
      restored.conflicts[0]!.factIds.map((id) => all.find((fact) => fact.id === id)!.skuIds),
    ).toEqual([[], ['sku-one']])
    expect(restored.conflicts[0]!.sectionIds).toEqual([`${group.id}/section`])
    expect(validateProductKnowledgeStructure(assembleProductImageUnknowns(restored))).toEqual([])
  })

  it('同scope多同文成员完整还原，不将本图其它范围合并为一条通用事实', () => {
    const f = groupFixture(),
      copy = structuredClone(f.sku)
    copy.id = 'c-same-sku'
    const evidence = copy.evidence[0]!
    if (evidence.kind !== 'image') throw Error('必须为合成图来源')
    evidence.sourceId = 'source-copy'
    evidence.bindingId = 'binding-copy'
    f.inputs.push(copy)
    const encoded = encodeProductFusionScopedGroups(payload(f.inputs), f.inputs, f.options)
    const restored = restoreProductFusionScopedGroupsOutput(
      modelOutput(encoded.messagesPayload.scopedInputs),
      f.inputs,
      f.options,
    )
    const sku = restored.sections
      .flatMap((s) => s.facts)
      .find((fact) => fact.skuIds.includes('sku-one'))!
    expect(sku.inputFactIds).toEqual(['a-sku', 'c-same-sku'])
    expect(restored.coverage.find((row) => row.inputFactId === copy.id)!.factIds).toEqual([sku.id])
    expect(validateProductKnowledgeStructure(assembleProductImageUnknowns(restored))).toEqual([])
  })

  it('没有合格像素证明也保守按各自真实scope分区，仍完整还原并不提升SKU', () => {
    const f = groupFixture(),
      options = { pixelResults: [] }
    const encoded = encodeProductFusionScopedGroups(payload(f.inputs), f.inputs, options)
    expect(encoded.hasGroups).toBe(false)
    const restored = restoreProductFusionScopedGroupsOutput(
      modelOutput(encoded.messagesPayload.scopedInputs),
      f.inputs,
      options,
    )
    expect(
      restored.sections
        .flatMap((section) => section.facts)
        .map((fact) => ({ skuIds: fact.skuIds, ids: fact.inputFactIds })),
    ).toEqual(
      expect.arrayContaining([
        { skuIds: [], ids: ['z-common'] },
        { skuIds: ['sku-one'], ids: ['a-sku'] },
        { skuIds: [], ids: ['b-standalone'] },
      ]),
    )
    expect(validateProductKnowledgeStructure(assembleProductImageUnknowns(restored))).toEqual([])
  })

  const payloadInvalid: {
    name: string
    code: string
    change(value: ReturnType<typeof payload>): unknown
  }[] = [
    {
      name: '无groups也不能缺普通input',
      code: 'invalid-payload',
      change: (value) => {
        value.inputFacts.pop()
      },
    },
    {
      name: '无groups也不能重复普通input',
      code: 'invalid-payload',
      change: (value) => {
        value.inputFacts.push(structuredClone(value.inputFacts[0]!))
      },
    },
    {
      name: '无groups也不能混入unknown',
      code: 'invalid-payload',
      change: (value) => {
        value.inputFacts.push({ ...value.inputFacts[0]!, id: 'u-common' })
      },
    },
    {
      name: '无groups也不能改正文',
      code: 'input-profile-mismatch',
      change: (value) => {
        value.inputFacts[0]!.text = '支持复制'
      },
    },
    {
      name: '无groups也不能改范围',
      code: 'input-profile-mismatch',
      change: (value) => {
        value.inputFacts[0]!.skuIds = []
      },
    },
    {
      name: '无groups也不能改否定例外',
      code: 'input-profile-mismatch',
      change: (value) => {
        value.inputFacts[0]!.exceptions = []
      },
    },
    {
      name: '不能覆盖未知scopedInputs',
      code: 'invalid-payload',
      change: (value) => ({ ...value, scopedInputs: [] }),
    },
    {
      name: '必须是普通input数组',
      code: 'invalid-payload',
      change: (value) => ({ ...value, inputFacts: null }),
    },
  ]
  for (const item of payloadInvalid)
    it(item.name, () => {
      const f = groupFixture(),
        original = payload(f.inputs),
        changed = item.change(original)
      groupCode(
        () =>
          encodeProductFusionScopedGroups(
            (changed ?? original) as Record<string, unknown>,
            f.inputs,
            { pixelResults: [] },
          ),
        item.code,
      )
    })

  it('分组payload原人工关联保护仍拒绝，不以分区绕过block范围', () => {
    const f = groupFixture(),
      value = { ...payload(f.inputs), humanAnswerReferences: [{ relatedInputFactIds: [f.sku.id] }] }
    groupCode(
      () => encodeProductFusionScopedGroups(value, f.inputs, f.options),
      'unsafe-human-context',
    )
    expect(
      encodeProductFusionScopedGroups(value, f.inputs, {
        ...f.options,
        blockedInputIds: [f.sku.id],
      }).hasGroups,
    ).toBe(false)
  })

  it('旧入口不接受新wire；旧V4坏scope响应也不能被新入口改造成成功', () => {
    const f = groupFixture(),
      encoded = encodeProductFusionScopedGroups(payload(f.inputs), f.inputs, f.options),
      raw = modelOutput(encoded.messagesPayload.scopedInputs)
    const oldActions = [
      () => restoreProductFusionOutput(raw, f.inputs),
      () => restoreProductFusionGroupsOutput(raw, f.inputs, f.options),
      () => restoreProductFusionGroupsWithLiteralCitations(raw, f.inputs, f.options),
      () => restoreProductFusionCoverageOutput(raw, f.inputs),
      () => restoreProductFusionCoverageGroupsOutput(raw, f.inputs, f.options),
    ]
    for (const action of oldActions) expect(action).toThrow()
    const oldRaw = {
      title: '旧响应不得转换',
      sections: [{ id: 's', title: '旧', facts: [{ id: 'f', text: '原文', skuIds: [] }] }],
      coverage: [],
      conflicts: [],
      unknowns: [],
    }
    code(
      () => restoreProductFusionScopedGroupsOutput(oldRaw, f.inputs, f.options),
      'invalid-output-schema',
    )
  })
})
