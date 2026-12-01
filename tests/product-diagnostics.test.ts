// @vitest-environment node
import { expect, it } from 'vitest'
import { productKnowledgePackageSchema } from '../src/shared/contracts/product-knowledge'
import { validateProductKnowledgeStructure } from '../src/shared/knowledge/product-package'
import { productKnowledgeDiagnostics } from '../electron/knowledge/product-diagnostics'

/** 合成输入只检验定位/范围，不作为真实商品参数或模型语义通过证明。 */
function fixture() {
  return productKnowledgePackageSchema.parse({
    schemaVersion: 1,
    title: '合成来源诊断',
    coveredSkuIds: ['single', 'double'],
    inputs: [
      {
        id: 'image',
        text: '配景手机屏幕显示108MP',
        kind: 'image',
        evidence: [{ kind: 'source', sourceId: 'src-image', revision: 1, fingerprint: 'image' }],
      },
      {
        id: 'service',
        text: '本店资料记载24小时发货，非已履约承诺',
        kind: 'service',
        evidence: [
          { kind: 'source', sourceId: 'src-service', revision: 1, fingerprint: 'service' },
        ],
      },
      {
        id: 'sku-missing',
        text: 'SKU图片上可读字样',
        kind: 'image',
        skuIds: ['single'],
        evidence: [{ kind: 'source', sourceId: 'src-sku', revision: 1, fingerprint: 'sku' }],
      },
    ],
    sections: [
      {
        id: 's',
        title: '采集规则',
        facts: [
          { id: 'ship', text: '本店资料记载24小时发货，非已履约承诺', inputFactIds: ['service'] },
        ],
      },
    ],
    coverage: [
      { inputFactId: 'image', disposition: 'used', factIds: ['ship'] },
      { inputFactId: 'service', disposition: 'used', factIds: ['ship'] },
    ],
  })
}

it('逐条定位真实错关联与未处置，给原文/当前事实/原SKU，不替模型补引用', () => {
  const value = fixture(),
    before = JSON.stringify(value)
  const details = productKnowledgeDiagnostics(value)
  expect(details).toHaveLength(2)
  expect(details[0]).toMatchObject({
    code: 'coverage-fact-mismatch',
    inputFactId: 'image',
    inputText: '配景手机屏幕显示108MP',
    inputSkuIds: [],
    factIds: ['ship'],
    factDetails: [{ id: 'ship', inputFactIds: ['service'] }],
  })
  expect(details[1]).toMatchObject({
    code: 'unhandled-input',
    inputFactId: 'sku-missing',
    inputSkuIds: ['single'],
    coverageRows: [],
    factDetails: [],
  })
  expect(JSON.stringify(value)).toBe(before)
  details[0]!.factDetails[0]!.inputFactIds.push('not-allowed')
  details[0]!.coverageRows[0]!.factIds.push('not-allowed')
  expect(JSON.stringify(value)).toBe(before)
  expect(validateProductKnowledgeStructure(value)).toContain('覆盖映射与事实依据不一致')
})

it('不把配景错关联自动改成事实依据，也不抹掉普通重复coverage', () => {
  const value = fixture()
  value.coverage.push({ ...value.coverage[0]!, factIds: ['ship'] })
  const before = JSON.stringify(value)
  const details = productKnowledgeDiagnostics(value)
  expect(
    details.some(
      (d) =>
        d.code === 'duplicate-coverage' && d.inputFactId === 'image' && d.coverageRows.length === 2,
    ),
  ).toBe(true)
  expect(
    details.some((d) => d.code === 'coverage-fact-mismatch' && d.inputFactId === 'image'),
  ).toBe(true)
  expect(JSON.stringify(value)).toBe(before)
})

it('程序拥有的未知coverage不混入普通诊断，真正冒用未知仍指出原文', () => {
  const value = fixture()
  value.inputs.push({
    ...value.inputs[0]!,
    id: 'unknown',
    text: '图片待核实限制：型号末位不可辨认',
  })
  value.coverage.push({
    inputFactId: 'unknown',
    disposition: 'used',
    factIds: ['ship'],
    reason: '',
  })
  expect(productKnowledgeDiagnostics(value).some((d) => d.inputFactId === 'unknown')).toBe(false)
  value.sections[0]!.facts[0]!.inputFactIds = ['unknown']
  expect(
    productKnowledgeDiagnostics(value).find((d) => d.code === 'unknown-used-as-proof'),
  ).toMatchObject({
    inputFactId: 'unknown',
    inputText: '图片待核实限制：型号末位不可辨认',
    factDetails: [{ id: 'ship', inputFactIds: ['unknown'] }],
  })
})

it('通用与专属同文仍分别诊断原范围，不根据文案合并或扩大', () => {
  const value = fixture()
  value.sections[0]!.facts[0]!.inputFactIds = ['image', 'sku-missing']
  value.sections[0]!.facts[0]!.skuIds = ['double']
  value.coverage.push({
    inputFactId: 'sku-missing',
    disposition: 'used',
    factIds: ['ship'],
    reason: '',
  })
  const details = productKnowledgeDiagnostics(value)
  expect(details.some((d) => d.code === 'common-input-narrowed' && d.inputFactId === 'image')).toBe(
    true,
  )
  expect(
    details.some((d) => d.code === 'sku-input-broadened' && d.inputFactId === 'sku-missing'),
  ).toBe(true)
  expect(
    details.some((d) => d.code === 'sku-input-incomplete' && d.inputFactId === 'sku-missing'),
  ).toBe(true)
})

it('虚构输入只报诊断不猜真实ID，辅助诊断不能取代原保护校验', () => {
  const value = fixture()
  value.sections[0]!.facts[0]!.inputFactIds.push('fabricated')
  expect(
    productKnowledgeDiagnostics(value).find((d) => d.code === 'unknown-input-reference'),
  ).toMatchObject({ inputFactId: 'fabricated', factIds: ['ship'] })
  value.inputs[1]!.protected = true
  value.sections[0]!.facts[0]!.text = '模型改写受保护原文'
  expect(validateProductKnowledgeStructure(value)).toContain('受保护人工知识被修改')
})
