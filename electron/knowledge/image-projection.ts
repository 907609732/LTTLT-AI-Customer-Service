import { z } from 'zod'
import type { ImageLearningResult } from '../../src/shared/contracts/product-knowledge'
import {
  imageUnderstandingOutputSchema,
  type ImageUnderstandingOutput,
} from './image-understanding'

type ImageFact = ImageLearningResult['result']['facts'][number]

export interface ProjectedImageUnderstanding {
  /** 原缓存索引用于构造事实ID；隔离前面的事实不能改变后续事实身份。 */
  facts: { fact: ImageFact; index: number }[]
  unknowns: string[]
}

/** 与像素缓存写入时相同的无损组装，仅用于验证raw与持久结果能否逐项对应。 */
function returnedFactText(fact: ImageUnderstandingOutput['facts'][number]) {
  const conditions = fact.conditions.filter((condition) => !fact.text.includes(condition))
  const body = fact.text + (conditions.length ? `；条件：${conditions.join('；')}` : '')
  return fact.sequence === null ? body : `步骤${fact.sequence}：${body}`
}

/** 只有严格原响应与缓存正文/顺序完全对应时，才允许恢复区域归属；旧坏数据不猜配。 */
function verifiedRegions(result: ImageLearningResult): ImageUnderstandingOutput[] | null {
  try {
    const encoded = z.array(z.string()).min(1).max(500).parse(JSON.parse(result.rawResponse))
    if (result.tileAssetIds && result.tileAssetIds.length !== encoded.length) return null
    const regions = encoded.map((value) => imageUnderstandingOutputSchema.parse(JSON.parse(value)))
    const rawFacts = regions.flatMap((region) => region.facts)
    if (
      rawFacts.length !== result.result.facts.length ||
      rawFacts.some(
        (fact, index) =>
          returnedFactText(fact) !== result.result.facts[index]!.text ||
          fact.kind !== result.result.facts[index]!.kind,
      )
    )
      return null
    const rawUnknowns = regions.flatMap((region) => region.unknowns)
    if (rawUnknowns.some((value, index) => result.result.unknowns[index] !== value)) return null
    return regions
  } catch {
    // 兼容历史非标准raw，不修JSON、不按相似文字推断区域，更不能改写原像素缓存。
    return null
  }
}

/** 型号未显示不等于品牌字母不可读；仅匹配明确的文字/字序辨认歧义。 */
function explicitlyUncertainTranscription(unknown: string) {
  return /顺序歧义|字序歧义|字母(?:顺序|字样)?(?:不清|模糊|不可辨|无法|不能确定)|(?:字母顺序|字序|字符串)[^。；\n]{0,16}(?:无法|不能|不清|歧义)|(?:无法|不能|难以|未能)(?:可靠)?(?:确认|确定|辨认|识别)[^，,。；\n]{0,40}(?:字母|字序|字符串|品牌)|(?:拼写错误|遮挡)[^。；\n]{0,24}(?:无法|不能)(?:可靠)?(?:确认|确定|辨认)/u.test(
    unknown,
  )
}

/** 精确引述同一字串才有关联；不改大小写、不纠错字母、不用预期品牌或常识补答案。 */
function uncertainQuotes(unknown: string) {
  if (!explicitlyUncertainTranscription(unknown)) return []
  return [...unknown.matchAll(/[“「『"‘']([^”」』"’'\n]{1,80})[”」』"’']/gu)]
    .map((match) => match[1]!)
    .filter((quote) => /[A-Za-z\d]/u.test(quote))
}

/**
 * 商品融合前的保守投影：原缓存不可变，真实区域限制及自相矛盾的字样转写完整保留为待核。
 * 此函数不证明OCR正确，不携带商品/SKU，不把待核文字替换为商家或模型预期答案。
 */
export function projectImageUnderstanding(
  result: ImageLearningResult,
): ProjectedImageUnderstanding {
  const original: ProjectedImageUnderstanding = {
    facts: result.result.facts.map((fact, index) => ({ fact, index })),
    unknowns: [...result.result.unknowns],
  }
  const regions = verifiedRegions(result)
  if (!regions) return original

  const multi = regions.length > 1
  const scope = (index: number, text: string) =>
    multi ? `原图第${index + 1}/${regions.length}区域：${text}` : text
  const facts: ProjectedImageUnderstanding['facts'] = []
  const unknowns = regions.flatMap((region, index) =>
    region.unknowns.map((unknown) => scope(index, unknown)),
  )
  // 结束原因等程序附加限制不属于某一原区域，保留原文，不能强行归给最后一区。
  const rawUnknownCount = regions.reduce((sum, region) => sum + region.unknowns.length, 0)
  unknowns.push(...result.result.unknowns.slice(rawUnknownCount))
  let index = 0
  for (const [regionIndex, region] of regions.entries()) {
    for (let factIndex = 0; factIndex < region.facts.length; factIndex++) {
      const current = original.facts[index++]!
      const observations =
        current.fact.kind === 'visible' &&
        /字样|印字|印有|印着|字母|字序|字符串|文字|品牌(?:为|是|名|字|标识)/u.test(
          current.fact.text,
        )
          ? region.unknowns.filter((unknown) =>
              uncertainQuotes(unknown).some((quote) => current.fact.text.includes(quote)),
            )
          : []
      if (!observations.length) {
        facts.push(current)
        continue
      }
      // 只隔离本区域被原unknown明确指称的那条转写，全文与限制仍作为未知进入后续审核。
      unknowns.push(
        scope(
          regionIndex,
          `图片文字转写待核实：${current.fact.text}；原始歧义：${observations.join('；')}`,
        ),
      )
    }
  }
  return { facts, unknowns }
}
