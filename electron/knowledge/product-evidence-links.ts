import type {
  ProductInputFact,
  ProductKnowledgePackage,
} from '../../src/shared/contracts/product-knowledge'
import { productRetainedUnknownInputs } from '../../src/shared/knowledge/product-scope'

export const PRODUCT_EVIDENCE_LINKS_VERSION = 'product-evidence-links-v1-location-only'

export type ProductEvidenceInputLink = Omit<ProductInputFact, 'id'> & { inputFactId: string }
export interface ProductEvidenceRegion {
  index: number
  count: number
}
export interface ProductEvidenceImageMatch {
  ordinaryInputFactId: string
  resultId: string
  imageSha256: string
  /** 现行image evidence没有普通观察的区域字段，不能从正文或步骤号猜区域匹配。 */
  regionRelation: 'unavailable'
  unknownRegion?: ProductEvidenceRegion
  ordinaryEvidenceIndexes: number[]
  unknownEvidenceIndexes: number[]
}
export interface ProductEvidenceUnknownCandidate {
  inputFactId: string
  /** 同像素同原SKU集合仅是审查候选，不证明未知内容在语义上适用于该事实。 */
  matches: ProductEvidenceImageMatch[]
}
export interface ProductFactEvidenceLinks {
  factId: string
  ordinaryRefs: ProductEvidenceInputLink[]
  retainedUnknownRefs: ProductEvidenceInputLink[]
  sameImageUnknownCandidates: ProductEvidenceUnknownCandidate[]
  missingInputFactIds: string[]
  ambiguousInputFactIds: string[]
}
export interface ProductEvidenceLinks {
  purpose: 'evidence-location-only'
  semanticApproval: false
  facts: ProductFactEvidenceLinks[]
}

type ImageLocation = { resultId: string; imageSha256: string; evidenceIndexes: number[] }
const imageKey = (resultId: string, sha: string) => JSON.stringify([resultId, sha])
const scopeKey = (input: ProductInputFact) => JSON.stringify([...input.skuIds].sort())

function imageLocations(input: ProductInputFact): Map<string, ImageLocation> {
  const locations = new Map<string, ImageLocation>()
  input.evidence.forEach((evidence, index) => {
    if (evidence.kind !== 'image') return
    const key = imageKey(evidence.resultId, evidence.imageSha256)
    const location = locations.get(key) ?? {
      resultId: evidence.resultId,
      imageSha256: evidence.imageSha256,
      evidenceIndexes: [],
    }
    location.evidenceIndexes.push(index)
    locations.set(key, location)
  })
  return locations
}

/** 只识别程序投影位于完整未知开头的定位格式，不搜索正文内的引用、步骤或模型自述。 */
function unknownRegion(input: ProductInputFact): ProductEvidenceRegion | undefined {
  if (input.kind !== 'image') return undefined
  const match = /^图片待核实限制：原图第([1-9]\d*)\/([1-9]\d*)区域：/u.exec(input.text)
  if (!match) return undefined
  const index = Number(match[1]),
    count = Number(match[2])
  return Number.isSafeInteger(index) && Number.isSafeInteger(count) && index <= count
    ? { index, count }
    : undefined
}

function inputLink(input: ProductInputFact): ProductEvidenceInputLink {
  // 独立副本让调用者不能借审查索引改写JSON真源；缺省限制字段仍保持缺省，不制造空数组。
  const { id, ...original } = structuredClone(input)
  return { inputFactId: id, ...original }
}

/**
 * 为模型逐条核查真实来源提供纯定位索引；不新增依据、不改关联、不判passed。
 * 原始包仍须完整提供：候选按同resultId+像素SHA及同原SKU集合列举，不能据此套用未知。
 * 现行公共契约没有普通观察的tile/region，故永远显式标记区域关系未知，不能声称跨区域匹配。
 */
export function buildProductEvidenceLinks(content: ProductKnowledgePackage): ProductEvidenceLinks {
  const byId = new Map<string, ProductInputFact[]>()
  for (const input of content.inputs) {
    const rows = byId.get(input.id) ?? []
    rows.push(input)
    byId.set(input.id, rows)
  }
  const retained = new Set(productRetainedUnknownInputs(content.inputs).map((input) => input.id))
  const unknownLocations = new Map<
    string,
    { input: ProductInputFact; location: ImageLocation; order: number }[]
  >()
  content.inputs.forEach((input, order) => {
    // 重复真实ID无法定位唯一原料；不得任选一条未知来限制事实。
    if (!retained.has(input.id) || byId.get(input.id)!.length !== 1) return
    for (const [key, location] of imageLocations(input)) {
      const scoped = JSON.stringify([scopeKey(input), key])
      const rows = unknownLocations.get(scoped) ?? []
      rows.push({ input, location, order })
      unknownLocations.set(scoped, rows)
    }
  })
  return {
    purpose: 'evidence-location-only',
    semanticApproval: false,
    facts: content.sections.flatMap((section) =>
      section.facts.map((fact) => {
        const ordinaryRefs: ProductEvidenceInputLink[] = []
        const retainedUnknownRefs: ProductEvidenceInputLink[] = []
        const missingInputFactIds: string[] = [],
          ambiguousInputFactIds: string[] = []
        const candidates = new Map<
          string,
          { candidate: ProductEvidenceUnknownCandidate; order: number }
        >()
        for (const id of fact.inputFactIds) {
          const rows = byId.get(id)
          if (!rows) {
            missingInputFactIds.push(id)
            continue
          }
          if (rows.length !== 1) {
            ambiguousInputFactIds.push(id)
            continue
          }
          const input = rows[0]!
          if (retained.has(id)) {
            retainedUnknownRefs.push(inputLink(input))
            continue
          }
          ordinaryRefs.push(inputLink(input))
          for (const [key, ordinary] of imageLocations(input))
            for (const unknown of unknownLocations.get(JSON.stringify([scopeKey(input), key])) ??
              []) {
              const group = candidates.get(unknown.input.id) ?? {
                candidate: { inputFactId: unknown.input.id, matches: [] },
                order: unknown.order,
              }
              const region = unknownRegion(unknown.input)
              group.candidate.matches.push({
                ordinaryInputFactId: id,
                resultId: ordinary.resultId,
                imageSha256: ordinary.imageSha256,
                regionRelation: 'unavailable',
                ...(region ? { unknownRegion: region } : {}),
                ordinaryEvidenceIndexes: [...ordinary.evidenceIndexes],
                unknownEvidenceIndexes: [...unknown.location.evidenceIndexes],
              })
              candidates.set(unknown.input.id, group)
            }
        }
        return {
          factId: fact.id,
          ordinaryRefs,
          retainedUnknownRefs,
          sameImageUnknownCandidates: [...candidates.values()]
            .sort((a, b) => a.order - b.order)
            .map((row) => row.candidate),
          missingInputFactIds,
          ambiguousInputFactIds,
        }
      }),
    ),
  }
}
