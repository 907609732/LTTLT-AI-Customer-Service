import type { KnowledgeRepository } from './repository'
import { knowledgeRequire } from './node-loader'
import { isShopPolicyEntry, type KnowledgeEntry } from '../../src/shared/contracts/knowledge'
import type { KnowledgeExportFormat } from '../../src/shared/contracts/knowledge-client'
import {
  knowledgeSourceGroup,
  type KnowledgeSourceGroup,
} from '../../src/shared/knowledge/source-group'
import { collectorMaterialLabels } from './collector-materials'
import { IMAGE_TRAINING_INSTRUCTION } from './image-training'
const Papa = knowledgeRequire('papaparse') as {
  unparse(rows: object[], options: { escapeFormulae: RegExp }): string
}
export function exportKnowledge(
  repo: KnowledgeRepository,
  input: { storeId: string; canonicalId?: string; format: KnowledgeExportFormat },
) {
  const bindings = repo
    .listBindings()
    .filter(
      (b) =>
        b.storeId === input.storeId && (!input.canonicalId || b.canonicalId === input.canonicalId),
    )
  const sourceFormats: Partial<Record<KnowledgeExportFormat, KnowledgeSourceGroup>> = {
    'source-current-json': 'current',
    'source-materials-json': 'materials',
    'source-history-json': 'history',
  }
  const group = sourceFormats[input.format]
  if (group) {
    const ids = new Set(bindings.map((binding) => binding.id))
    const sources = repo
      .listSources({ storeId: input.storeId })
      .filter(
        (source) =>
          (!input.canonicalId || (!!source.bindingId && ids.has(source.bindingId))) &&
          knowledgeSourceGroup(source) === group,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
    return {
      text: JSON.stringify(sources, null, 2),
      count: sources.length,
      message: '已导出本分组保存的来源记录与原始正文。',
    }
  }
  if (input.format === 'image-training-jsonl') {
    const rows = repo.rows<KnowledgeEntry>('entries').flatMap((entry) => {
      const version = entry.approved
      const evidence = version?.modelEvidence
      if (!version || evidence?.kind !== 'pdd-image-description') return []
      const scope = version.scope
      const targetBindings =
        scope.kind === 'canonical'
          ? bindings.filter(
              (binding) => !binding.skuId && binding.canonicalId === scope.canonicalId,
            )
          : scope.kind === 'binding'
            ? bindings.filter((binding) => binding.id === scope.bindingId)
            : []
      if (!targetBindings.length) return []
      const source = version.sourceRefs
        .map((ref) => {
          const found = repo.getSource(ref.sourceId)
          return found?.revision === ref.revision ? found : null
        })
        .find(
          (found) =>
            !!found &&
            found.storeId === input.storeId &&
            found.label.startsWith(collectorMaterialLabels.imageDescriptionPrefix) &&
            !!found.bindingId &&
            targetBindings.some((binding) => binding.id === found.bindingId),
        )
      if (!source) return []
      try {
        const value = JSON.parse(source.text) as {
          image?: { image_path?: string | null; assetId?: string; download_status?: string }
        }
        if (
          value.image?.download_status !== 'saved' ||
          value.image.image_path !== evidence.imagePath ||
          value.image.assetId !== evidence.imageAssetId ||
          evidence.description !== version.answer
        )
          return []
        return [{ imagePath: evidence.imagePath, description: version.answer }]
      } catch {
        return []
      }
    })
    const instruction = IMAGE_TRAINING_INSTRUCTION
    const text = rows
      .map((row) =>
        JSON.stringify({
          instruction,
          input: JSON.stringify({ image_path: row.imagePath }),
          output: JSON.stringify({ image_path: row.imagePath, description: row.description }),
        }),
      )
      .join('\n')
    return {
      text,
      count: rows.length,
      message: rows.length
        ? '仅导出来源仍有效且已审核的拼多多图片描述；待审核、失败、过期来源和库存资料均未导出。'
        : '本店当前没有可导出的已审核图片描述。',
    }
  }
  const rows = repo.rows<KnowledgeEntry>('entries').flatMap((e) => {
    if (isShopPolicyEntry(e)) return []
    const v = e.draft,
      scope = v.scope
    const targets =
      scope.kind === 'canonical'
        ? bindings.filter((b) => !b.skuId && b.canonicalId === scope.canonicalId)
        : scope.kind === 'binding'
          ? bindings.filter((b) => b.id === scope.bindingId)
          : !input.canonicalId &&
              (scope.kind === 'store'
                ? scope.storeId === input.storeId
                : scope.storeIds.includes(input.storeId))
            ? [undefined]
            : []
    return targets.map((b) => ({
      productIds: b ? [b.productId] : [],
      skuId: b?.skuId ?? '',
      question: v.question,
      answer: v.answer,
      keywords: v.keywords,
      field: v.field,
      expiresAt: v.expiresAt,
    }))
  })
  const text =
    input.format === 'json'
      ? JSON.stringify(
          rows.map(({ productIds, ...entry }) => ({ productIds, entries: [entry] })),
          null,
          2,
        )
      : '\uFEFF' +
        Papa.unparse(
          rows.map((row) => {
            const value = {
              format: 'lingtu-knowledge-v1',
              productIds: JSON.stringify(row.productIds),
              skuId: row.skuId,
              question: row.question,
              answer: row.answer,
              keywords: JSON.stringify(row.keywords),
              field: row.field,
              expiresAt: row.expiresAt === null ? '' : String(row.expiresAt),
            }
            return {
              ...value,
              escapedFields: JSON.stringify(
                Object.entries(value)
                  .filter(([, v]) => /^[=+\-@\t\r]/.test(v))
                  .map(([k]) => k),
              ),
            }
          }),
          { escapeFormulae: /^[=+\-@\t\r]/ },
        )
  return {
    text,
    count: rows.length,
    message:
      '兼容导出仅含当前问答文本、商品/SKU映射与有效期；重新导入为未审核草稿。原件、历史、共享关联及审核记录请用备份。',
  }
}
