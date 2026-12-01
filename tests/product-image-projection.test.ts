// @vitest-environment node
import { expect, it } from 'vitest'
import type { ImageLearningResult } from '../src/shared/contracts/product-knowledge'
import { projectImageUnderstanding } from '../electron/knowledge/image-projection'
import type { ImageUnderstandingOutput } from '../electron/knowledge/image-understanding'

/** 合成区域按真实缓存契约装配；测试不调用模型，也不以预期品牌替换任何字串。 */
const visible = (text: string, conditions: string[] = []) => ({
  text,
  kind: 'visible' as const,
  conditions,
  sequence: null,
})
function image(regions: ImageUnderstandingOutput[]): ImageLearningResult {
  return {
    schemaVersion: 1,
    id: 'image-result',
    cacheKey: 'pixel-key',
    contentHash: 'pixel-sha',
    assetId: 'original',
    promptVersion: 'synthetic',
    preprocessingVersion: 'synthetic',
    modelFingerprint: 'synthetic',
    contextFingerprint: '',
    status: 'complete',
    rawResponse: JSON.stringify(regions.map((region) => JSON.stringify(region))),
    tileAssetIds: regions.map((_, index) => `region-${index}`),
    viewMode: 'single',
    result: {
      facts: regions.flatMap((region) =>
        region.facts.map((fact) => {
          const missing = fact.conditions.filter((condition) => !fact.text.includes(condition))
          const body = fact.text + (missing.length ? `；条件：${missing.join('；')}` : '')
          return {
            text: fact.sequence === null ? body : `步骤${fact.sequence}：${body}`,
            kind: fact.kind,
            anchors: [...fact.conditions],
          }
        }),
      ),
      unknowns: regions.flatMap((region) => region.unknowns),
    },
    createdAt: 1,
    finishReason: 'stop',
  }
}

it('长图末区域空白只限定真实2/2区域，保全部正文、原unknown和原缓存不变', () => {
  const blank = '提供的三个视图均为空白/纯色条带，未包含任何可辨认文字。'
  const result = image([
    { facts: [visible('本图写明发票需咨询确认。')], unknowns: [] },
    { facts: [], unknowns: [blank] },
  ])
  const before = JSON.stringify(result)
  const projected = projectImageUnderstanding(result)
  expect(projected.facts).toEqual([{ fact: result.result.facts[0], index: 0 }])
  expect(projected.unknowns).toEqual([`原图第2/2区域：${blank}`])
  expect(JSON.stringify(result)).toBe(before)
})

it('同文不同区域未知不合并，程序附加结束原因限制不猜配区域', () => {
  const result = image([
    { facts: [], unknowns: ['末位不可辨认'] },
    { facts: [], unknowns: ['末位不可辨认'] },
  ])
  result.result.unknowns.push('供应商未提供结束原因，需人工核对图片理解完整性。')
  expect(projectImageUnderstanding(result).unknowns).toEqual([
    '原图第1/2区域：末位不可辨认',
    '原图第2/2区域：末位不可辨认',
    '供应商未提供结束原因，需人工核对图片理解完整性。',
  ])
})

it('实际同区肯定xi eiX且原unknown明示字序歧义，只隔离该转写并保持原后续索引', () => {
  const text = '机身正面印有“xi eiX”字样。'
  const ambiguity = '机身印字“xi eiX”存在像素重影与顺序歧义，无法确认为完整连贯的品牌或型号字符串。'
  const result = image([
    {
      facts: [visible('外观为黑色。'), visible(text), visible('左上角有橙色图标。')],
      unknowns: [ambiguity],
    },
  ])
  const before = structuredClone(result)
  const projected = projectImageUnderstanding(result)
  expect(projected.facts.map(({ index }) => index)).toEqual([0, 2])
  expect(projected.unknowns[0]).toBe(ambiguity)
  expect(projected.unknowns[1]).toBe(`图片文字转写待核实：${text}；原始歧义：${ambiguity}`)
  expect(result).toEqual(before)
  expect(JSON.stringify(projected)).not.toContain('xiaomi')
})

it('实际xiac mi拼写或遮挡无法确认与任意新字串都按同一规则隔离，不靠品牌字典', () => {
  for (const glyph of ['xiac mi', 'Qz7r']) {
    const text = `产品表面印有字母标识，像素显示为“${glyph}”。`
    const ambiguity = `产品表面标识“${glyph}”是否为品牌名拼写错误或存在遮挡，按像素无法确认，未按常识替换为其他品牌。`
    const result = image([
      { facts: [visible('外观为扁平椭圆形。'), visible(text)], unknowns: [ambiguity] },
    ])
    const projected = projectImageUnderstanding(result)
    expect(projected.facts.map(({ index }) => index)).toEqual([0])
    expect(projected.unknowns.join('\n')).toContain(text)
    expect(projected.unknowns.join('\n')).toContain(ambiguity)
  }
})

it.each([
  '主体字样“AB12”可以看清，但具体产品型号无法确认。',
  '品牌“AB12”的具体型号无法确认，未按常识替换为其他品牌。',
  '未显示产品功能、尺寸或具体型号。',
  '其他字母顺序有歧义，但没有指明具体字串。',
])('型号未知或没有精确指称不能抹去已读字样：%s', (unknown) => {
  const result = image([{ facts: [visible('外壳印有“AB12”字样。')], unknowns: [unknown] }])
  expect(projectImageUnderstanding(result).facts).toEqual([
    { fact: result.result.facts[0], index: 0 },
  ])
})

it('不跨区域传播字串未知，也不因为精确引用型号而删掉NFC兼容能力', () => {
  const uncertainty = '字样“A1”存在顺序歧义，无法确认为品牌字符串。'
  const result = image([
    { facts: [visible('外壳印有“A1”字样。')], unknowns: [] },
    { facts: [visible('适用的门锁型号包括：“A1”。', ['具备 NFC 功能'])], unknowns: [uncertainty] },
  ])
  const projected = projectImageUnderstanding(result)
  expect(projected.facts.map(({ index }) => index)).toEqual([0, 1])
  expect(projected.facts[1]!.fact.text).toContain('；条件：具备 NFC 功能')
  expect(projected.facts[1]!.fact.anchors).toContain('具备 NFC 功能')
  expect(projected.unknowns).toEqual([`原图第2/2区域：${uncertainty}`])
})

it('精确匹配不折大小写或模糊纠正字符，未匹配转写保原文待后续人工审', () => {
  const result = image([
    { facts: [visible('印有“Ab12”字样。')], unknowns: ['字样“AB12”存在顺序歧义。'] },
  ])
  expect(projectImageUnderstanding(result).facts).toEqual([
    { fact: result.result.facts[0], index: 0 },
  ])
})

it('结构化条件及步骤正文能逐字还原时仍正确定位未知和原索引', () => {
  const result = image([
    {
      facts: [{ ...visible('固定配件。', ['先断电']), sequence: 2 }],
      unknowns: ['固定孔末位不可辨。'],
    },
    { facts: [visible('下一步完成。')], unknowns: [] },
  ])
  expect(projectImageUnderstanding(result)).toEqual({
    facts: result.result.facts.map((fact, index) => ({ fact, index })),
    unknowns: ['原图第1/2区域：固定孔末位不可辨。'],
  })
})

it.each([
  'invalid-json',
  'invalid-schema',
  'wrong-region-count',
  'fact-text-mismatch',
  'fact-kind-mismatch',
  'unknown-mismatch',
])('raw不能严格核对时保原缓存，不猜区域：%s', (mode) => {
  const result = image([
    { facts: [visible('主体字样“R3”')], unknowns: ['字样“R3”顺序歧义，无法确认为品牌。'] },
    { facts: [], unknowns: ['区域空白。'] },
  ])
  if (mode === 'invalid-json') result.rawResponse = 'not-json'
  if (mode === 'invalid-schema')
    result.rawResponse = JSON.stringify([
      JSON.stringify({ facts: [], unknowns: [], other: true }),
      JSON.stringify({ facts: [], unknowns: [] }),
    ])
  if (mode === 'wrong-region-count') result.tileAssetIds = ['one']
  if (mode === 'fact-text-mismatch') result.result.facts[0]!.text = '不同正文'
  if (mode === 'fact-kind-mismatch') result.result.facts[0]!.kind = 'marketing'
  if (mode === 'unknown-mismatch') result.result.unknowns[0] = '不一致的原未知'
  const before = structuredClone(result)
  expect(projectImageUnderstanding(result)).toEqual({
    facts: result.result.facts.map((fact, index) => ({ fact, index })),
    unknowns: result.result.unknowns,
  })
  expect(result).toEqual(before)
})
