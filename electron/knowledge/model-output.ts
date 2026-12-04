import { jsonrepair } from 'jsonrepair'

// This allowlist verifies a repair; jsonrepair remains the JSON parser/repair implementation.
function onlyRedundantBraces(original: string, repaired: string) {
  let target = 0,
    removed = 0,
    quoted = false,
    escaped = false
  for (let source = 0; source < original.length; source++) {
    const character = original[source]!
    if (character === repaired[target]) {
      target++
      if (quoted) {
        if (escaped) escaped = false
        else if (character === '\\') escaped = true
        else if (character === '"') quoted = false
      } else if (character === '"') quoted = true
    } else if (!quoted && character === '}' && removed < 2) removed++
    else return false
  }
  return !quoted && target === repaired.length && removed > 0
}

// Match source metadata only outside JSON strings. Quoted evidence can itself contain this syntax.
function repairSourceIdDelimiters(json: string) {
  const field =
    /“sourceId”([ \t\r\n]*:[ \t\r\n]*)“([\da-fA-F]{8}(?:-[\da-fA-F]{4}){3}-[\da-fA-F]{12})”/y
  const parts: string[] = []
  let last = 0
  let quoted = false
  for (let i = 0; i < json.length; i++) {
    const ch = json[i]
    if (quoted && ch === '\\') i++
    else if (ch === '"') quoted = !quoted
    else if (!quoted && ch === '“') {
      field.lastIndex = i
      const match = field.exec(json)
      if (!match) continue
      parts.push(json.slice(last, i), `"sourceId"${match[1]}"${match[2]}"`)
      last = field.lastIndex
      i = last - 1
    }
  }
  return parts.length ? parts.join('') + json.slice(last) : undefined
}

export function parseKnowledgeModelOutput(raw: string): { value: unknown; repaired?: string } {
  if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw Error('模型返回超过解析上限')
  const text = raw.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*)\n```$/i.exec(text)
  const json = fenced?.[1] ?? text
  try {
    return { value: JSON.parse(json) as unknown }
  } catch (originalError) {
    const sourceIdRepair = repairSourceIdDelimiters(json)
    if (sourceIdRepair)
      return { value: JSON.parse(sourceIdRepair) as unknown, repaired: sourceIdRepair }
    let repaired: string
    try {
      repaired = jsonrepair(json)
    } catch {
      throw originalError
    }
    // No inserted values/brackets, changed strings, truncated JSON completion or prose removal.
    if (!onlyRedundantBraces(json, repaired)) throw originalError
    return { value: JSON.parse(repaired) as unknown, repaired }
  }
}
