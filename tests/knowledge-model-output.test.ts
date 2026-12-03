// @vitest-environment node
import { expect, it } from 'vitest'
import { parseKnowledgeModelOutput } from '../electron/knowledge/model-output'
it('repairs only redundant closing braces while preserving every value and rejecting truncation or prose', () => {
  const raw = '{"candidates":[{"answer":"不是防水件🛠️ }", "field":"fact"}}]}'
  expect(parseKnowledgeModelOutput(raw)).toEqual({
    value: { candidates: [{ answer: '不是防水件🛠️ }', field: 'fact' }] },
    repaired: '{"candidates":[{"answer":"不是防水件🛠️ }", "field":"fact"}]}',
  })
  for (const bad of [
    '{"candidates":[{"answer":"未完整',
    '{"candidates":[{"answer":"完整"}',
    '说明\n{"candidates":[]}',
    '{candidates:[]}',
    '{"candidates":[{"answer":}]}',
  ])
    expect(() => parseKnowledgeModelOutput(bad)).toThrow()
  expect(parseKnowledgeModelOutput('```json\n{"candidates":[]}\n```').value).toEqual({
    candidates: [],
  })
})

it('recovers curly delimiters on source UUIDs without changing quotes in evidence or answers', () => {
  const id = '08254628-7fcd-4cf0-9c43-d4b8a29c2b7f'
  const curved = `“sourceId”:“${id}”`
  const answer = `原文包含 "引号" 和 ${curved}`
  const evidence = `资料写的是“保留原文”，并包含 ${curved}`
  const valid = JSON.stringify({ answer, evidence, sourceId: id })
  const raw = valid.replace(`"sourceId":"${id}"`, curved)
  expect(parseKnowledgeModelOutput(raw)).toEqual({
    value: { answer, evidence, sourceId: id },
    repaired: valid,
  })
  expect(parseKnowledgeModelOutput(valid)).toEqual({ value: { answer, evidence, sourceId: id } })
  for (const bad of [
    `{“answer”:“这是引文”,${curved}}`,
    `{"evidence":“错误引用”,${curved}}`,
    '{“sourceId”:“不是来源 UUID”}',
    `{${curved},}`,
  ])
    expect(() => parseKnowledgeModelOutput(bad)).toThrow()
})
