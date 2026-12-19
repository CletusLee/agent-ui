/**
 * CFG-01: Safe, strict YAML subset parser & canonical serializer (zero external deps).
 * Explicitly rejects:
 * - Duplicate keys at any nesting level
 * - YAML anchors (&), aliases (*), merge keys (<<), custom tags (!!)
 * - Tab indentation or prototype pollution keys (__proto__, constructor, prototype)
 * Guarantees Form, YAML, and Git inputs produce identical canonical JSON/YAML output.
 */

export class SafeYamlError extends Error {
  readonly code: string
  readonly line?: number
  constructor(code: string, message: string, line?: number) {
    super(line ? `Line ${line}: ${message}` : message)
    this.name = 'SafeYamlError'
    this.code = code
    this.line = line
  }
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

type ParsedLine = {
  lineNo: number
  indent: number
  text: string
}

function stripComment(line: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
    } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble
    } else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || line[i - 1] === ' ') {
        return line.slice(0, i)
      }
    }
  }
  return line
}

function parseScalar(raw: string, lineNo: number): unknown {
  const s = raw.trim()
  if (!s) return ''
  if (/^[&*!]/.test(s)) {
    throw new SafeYamlError('yaml_unsafe_construct', `Unsupported YAML anchor/alias/tag "${s}".`, lineNo)
  }
  if (s === 'null' || s === '~') return null
  if (s === 'true') return true
  if (s === 'false') return false
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s)
    } catch {
      throw new SafeYamlError('yaml_invalid_string', `Invalid double-quoted string.`, lineNo)
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'")
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim()
    if (!inner) return []
    const items: unknown[] = []
    let cur = ''
    let inSingle = false
    let inDouble = false
    let depth = 0
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i]
      if (ch === "'" && !inDouble) inSingle = !inSingle
      else if (ch === '"' && !inSingle && inner[i - 1] !== '\\') inDouble = !inDouble
      else if (!inSingle && !inDouble) {
        if (ch === '[' || ch === '{') depth++
        else if (ch === ']' || ch === '}') depth--
        else if (ch === ',' && depth === 0) {
          items.push(parseScalar(cur, lineNo))
          cur = ''
          continue
        }
      }
      cur += ch
    }
    if (cur.trim()) items.push(parseScalar(cur, lineNo))
    return items
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim()
    if (!inner) return {}
    const obj: Record<string, unknown> = {}
    const parts = inner.split(',')
    for (const part of parts) {
      const idx = part.indexOf(':')
      if (idx < 0) throw new SafeYamlError('yaml_invalid_inline_map', 'Invalid inline mapping.', lineNo)
      const k = part.slice(0, idx).trim().replace(/^['"]|['"]$/g, '')
      if (!k || FORBIDDEN_KEYS.has(k)) {
        throw new SafeYamlError('yaml_forbidden_key', `Forbidden key "${k}".`, lineNo)
      }
      if (Object.prototype.hasOwnProperty.call(obj, k)) {
        throw new SafeYamlError('yaml_duplicate_key', `Duplicate key "${k}".`, lineNo)
      }
      obj[k] = parseScalar(part.slice(idx + 1), lineNo)
    }
    return obj
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) {
    const num = Number(s)
    if (Number.isFinite(num)) return num
  }
  return s
}

function splitKeyValue(text: string, lineNo: number): { key: string; rest: string } | null {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === "'" && !inDouble) inSingle = !inSingle
    else if (ch === '"' && !inSingle && text[i - 1] !== '\\') inDouble = !inDouble
    else if (ch === ':' && !inSingle && !inDouble) {
      if (i + 1 === text.length || text[i + 1] === ' ') {
        const rawKey = text.slice(0, i).trim()
        const key = rawKey.replace(/^['"]|['"]$/g, '')
        if (!key) throw new SafeYamlError('yaml_empty_key', 'Empty mapping key.', lineNo)
        if (key === '<<') {
          throw new SafeYamlError('yaml_unsafe_construct', 'YAML merge keys (<<) are not allowed.', lineNo)
        }
        if (FORBIDDEN_KEYS.has(key)) {
          throw new SafeYamlError('yaml_forbidden_key', `Forbidden key "${key}".`, lineNo)
        }
        return { key, rest: text.slice(i + 1).trim() }
      }
    }
  }
  return null
}

function parseBlock(lines: ParsedLine[], startIdx: number, minIndent: number): { value: unknown; nextIdx: number } {
  if (startIdx >= lines.length) return { value: null, nextIdx: startIdx }
  const first = lines[startIdx]
  if (first.indent < minIndent) return { value: null, nextIdx: startIdx }

  // Sequence
  if (first.text === '-' || first.text.startsWith('- ')) {
    const arr: unknown[] = []
    let idx = startIdx
    const baseIndent = first.indent
    while (idx < lines.length) {
      const cur = lines[idx]
      if (cur.indent < baseIndent) break
      if (cur.indent > baseIndent) {
        throw new SafeYamlError('yaml_bad_indent', 'Unexpected indentation in sequence.', cur.lineNo)
      }
      if (!(cur.text === '-' || cur.text.startsWith('- '))) break
      const afterDash = cur.text.slice(1).trim()
      if (!afterDash) {
        const nested = parseBlock(lines, idx + 1, baseIndent + 1)
        arr.push(nested.value)
        idx = nested.nextIdx
      } else {
        const kv = splitKeyValue(afterDash, cur.lineNo)
        if (kv) {
          const itemObj: Record<string, unknown> = {}
          if (kv.rest) {
            itemObj[kv.key] = parseScalar(kv.rest, cur.lineNo)
            idx++
          } else {
            const nested = parseBlock(lines, idx + 1, baseIndent + 2)
            itemObj[kv.key] = nested.value
            idx = nested.nextIdx
          }
          // Parse additional keys belonging to this sequence object
          while (idx < lines.length && lines[idx].indent >= baseIndent + 2) {
            const subLine = lines[idx]
            const subKv = splitKeyValue(subLine.text, subLine.lineNo)
            if (!subKv) {
              throw new SafeYamlError('yaml_expected_mapping', 'Expected key: value inside sequence object.', subLine.lineNo)
            }
            if (Object.prototype.hasOwnProperty.call(itemObj, subKv.key)) {
              throw new SafeYamlError('yaml_duplicate_key', `Duplicate key "${subKv.key}".`, subLine.lineNo)
            }
            if (subKv.rest) {
              itemObj[subKv.key] = parseScalar(subKv.rest, subLine.lineNo)
              idx++
            } else {
              const nested = parseBlock(lines, idx + 1, subLine.indent + 1)
              itemObj[subKv.key] = nested.value
              idx = nested.nextIdx
            }
          }
          arr.push(itemObj)
        } else {
          arr.push(parseScalar(afterDash, cur.lineNo))
          idx++
        }
      }
    }
    return { value: arr, nextIdx: idx }
  }

  // Mapping
  const obj: Record<string, unknown> = {}
  let idx = startIdx
  const baseIndent = first.indent
  while (idx < lines.length) {
    const cur = lines[idx]
    if (cur.indent < baseIndent) break
    if (cur.indent > baseIndent) {
      throw new SafeYamlError('yaml_bad_indent', 'Unexpected indentation in mapping.', cur.lineNo)
    }
    const kv = splitKeyValue(cur.text, cur.lineNo)
    if (!kv) {
      throw new SafeYamlError('yaml_expected_mapping', `Expected "key: value", got "${cur.text}".`, cur.lineNo)
    }
    if (Object.prototype.hasOwnProperty.call(obj, kv.key)) {
      throw new SafeYamlError('yaml_duplicate_key', `Duplicate key "${kv.key}".`, cur.lineNo)
    }
    if (kv.rest) {
      obj[kv.key] = parseScalar(kv.rest, cur.lineNo)
      idx++
    } else {
      if (idx + 1 < lines.length && lines[idx + 1].indent > baseIndent) {
        const nested = parseBlock(lines, idx + 1, baseIndent + 1)
        obj[kv.key] = nested.value
        idx = nested.nextIdx
      } else {
        obj[kv.key] = null
        idx++
      }
    }
  }
  return { value: obj, nextIdx: idx }
}

/**
 * Parse a single safe YAML document into a plain JS object.
 * Rejects duplicate keys, anchors/aliases, tabs, and prototype keys.
 */
export function parseSafeYaml(input: string): Record<string, unknown> {
  if (typeof input !== 'string' || !input.trim()) {
    throw new SafeYamlError('yaml_empty', 'YAML content is empty.')
  }
  const rawLines = input.replace(/\r\n/g, '\n').split('\n')
  const parsedLines: ParsedLine[] = []
  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1
    const raw = rawLines[i]
    if (/^\t/.test(raw)) {
      throw new SafeYamlError('yaml_tabs_forbidden', 'Tab indentation is forbidden in YAML.', lineNo)
    }
    const trimmedAll = raw.trim()
    if (!trimmedAll || trimmedAll.startsWith('#') || trimmedAll === '---' || trimmedAll === '...') {
      continue
    }
    const noComment = stripComment(raw)
    if (!noComment.trim()) continue
    const indent = noComment.length - noComment.trimStart().length
    parsedLines.push({ lineNo, indent, text: noComment.trim() })
  }
  if (!parsedLines.length) {
    throw new SafeYamlError('yaml_empty', 'YAML document contains no keys.')
  }
  const { value, nextIdx } = parseBlock(parsedLines, 0, parsedLines[0].indent)
  if (nextIdx < parsedLines.length) {
    throw new SafeYamlError('yaml_trailing_content', 'Unexpected trailing YAML content.', parsedLines[nextIdx].lineNo)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SafeYamlError('yaml_root_must_be_object', 'YAML root document must be a mapping.')
  }
  return value as Record<string, unknown>
}

/**
 * Recursively sort object keys to produce deterministic canonical structure
 * (ensuring Form, YAML, and Git inputs yield identical normalized JSON/YAML).
 */
export function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    const keys = Object.keys(value as Record<string, unknown>).sort()
    for (const k of keys) {
      const v = (value as Record<string, unknown>)[k]
      if (v !== undefined) {
        out[k] = canonicalizeValue(v)
      }
    }
    return out
  }
  return value
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value))
}

function formatYamlScalar(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  const s = String(value)
  if (
    s === '' ||
    s === 'true' ||
    s === 'false' ||
    s === 'null' ||
    /[:#\[\]{}&*!|>'",]|^\s|\s$|^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)
  ) {
    return JSON.stringify(s)
  }
  return s
}

export function serializeCanonicalYaml(value: unknown, indent = 0): string {
  const canon = canonicalizeValue(value)
  const pad = ' '.repeat(indent)
  if (!canon || typeof canon !== 'object' || Array.isArray(canon)) {
    return `${pad}${formatYamlScalar(canon)}`
  }
  const lines: string[] = []
  for (const [k, v] of Object.entries(canon as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      if (v.length === 0) {
        lines.push(`${pad}${k}: []`)
      } else if (v.every((item) => item === null || typeof item !== 'object')) {
        lines.push(`${pad}${k}: [${v.map(formatYamlScalar).join(', ')}]`)
      } else {
        lines.push(`${pad}${k}:`)
        for (const item of v) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const sub = serializeCanonicalYaml(item, indent + 4).split('\n')
            lines.push(`${pad}  - ${sub[0].trimStart()}`)
            for (let i = 1; i < sub.length; i++) lines.push(sub[i])
          } else {
            lines.push(`${pad}  - ${formatYamlScalar(item)}`)
          }
        }
      }
    } else if (v && typeof v === 'object') {
      if (Object.keys(v as Record<string, unknown>).length === 0) {
        lines.push(`${pad}${k}: {}`)
      } else {
        lines.push(`${pad}${k}:`)
        lines.push(serializeCanonicalYaml(v, indent + 2))
      }
    } else {
      lines.push(`${pad}${k}: ${formatYamlScalar(v)}`)
    }
  }
  return lines.join('\n')
}
