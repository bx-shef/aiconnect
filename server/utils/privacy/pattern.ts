// The detector patterns are written once, in PCRE dialect, and are the same text in PHP, Go and here.
// JavaScript differs from PCRE in ways that matter, all fixed by `rx()`:
//  - `\s` in PHP's `/u` mode is exactly `Rx::SPACE` of the canon: the five ASCII controls, U+0085 (NEL),
//    U+180E and every Unicode separator (NBSP and narrow NBSP included) — the line-wide dialect
//    (toolsai docs/private/agent/core.md). JS `\s` lacks U+0085 and U+180E and also matches U+FEFF.
//    `\S` is the complement of that class: a house number before U+0085 must not stick to the next word;
//  - digits are ASCII only: the PHP canon spells them `[0-9]`, which is what `\d` means in JS;
//  - scoped modifiers `(?i:…)` are not available in the Node version we run.

const SPACE = '\\t\\n\\v\\f\\r\\u0085\\u180E\\p{Z}'
/** The same class for patterns written directly in JS: `Rx::SPACE` of the canon. */
export const SPACE_CLASS = `[${SPACE}]`
/** Its complement: what PCRE `\S` means. */
export const NON_SPACE_CLASS = `[^${SPACE}]`

function isLetter(ch: string): boolean {
  return ch.toLowerCase() !== ch.toUpperCase()
}

/** Both cases of a letter, without the brackets. */
function bothCases(ch: string): string {
  const lower = ch.toLowerCase()
  const upper = ch.toUpperCase()
  return lower === upper ? ch : lower + upper
}

/**
 * Translates a PCRE-dialect pattern to a JS one: PCRE `\s`, `\S`, `(?i:…)` expanded into
 * character classes. Supports exactly what the detector patterns use; `\S` inside a class has no
 * JS spelling and is refused.
 */
export function translate(source: string): string {
  let out = ''
  let inClass = false
  // Depth of the group that opened a case-insensitive scope, or -1.
  const ciDepths: number[] = []
  let depth = 0
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    const ci = ciDepths.length > 0
    if (ch === '\\') {
      const next = source[i + 1] ?? ''
      if (next === 's') {
        out += inClass ? SPACE : SPACE_CLASS
        i++
        continue
      }
      if (next === 'S') {
        if (inClass) throw new Error('\\S inside a character class is not supported')
        out += NON_SPACE_CLASS
        i++
        continue
      }
      if (next === 'p' || next === 'P') {
        const close = source.indexOf('}', i)
        out += source.slice(i, close + 1)
        i = close
        continue
      }
      out += ch + next
      i++
      continue
    }
    if (inClass) {
      if (ch === ']') inClass = false
      out += ci && isLetter(ch) ? bothCases(ch) : ch
      continue
    }
    if (ch === '[') {
      inClass = true
      out += ch
      continue
    }
    if (ch === '(') {
      depth++
      if (source.startsWith('(?i:', i)) {
        ciDepths.push(depth)
        out += '(?:'
        i += 3
        continue
      }
      out += ch
      continue
    }
    if (ch === ')') {
      if (ciDepths[ciDepths.length - 1] === depth) ciDepths.pop()
      depth--
      out += ch
      continue
    }
    out += ci && isLetter(ch) ? `[${bothCases(ch)}]` : ch
  }
  return out
}

/** Compiles a PCRE-dialect pattern; flags `u` is always on. */
export function rx(source: string, flags = ''): RegExp {
  return new RegExp(translate(source), flags.includes('u') ? flags : flags + 'u')
}

/** Global clones of the source patterns: compiled once per pattern, not on every call. */
const globals = new WeakMap<RegExp, RegExp>()

/** All matches with their offsets; group offsets come from the `d` flag. */
export function matchAll(re: RegExp, text: string): RegExpExecArray[] {
  let global = globals.get(re)
  if (global === undefined) {
    const flags = new Set(re.flags.split(''))
    flags.add('g')
    flags.add('d')
    global = new RegExp(re.source, [...flags].join(''))
    globals.set(re, global)
  }
  // The clone is shared between calls: every scan starts from the beginning.
  global.lastIndex = 0
  const out: RegExpExecArray[] = []
  let m: RegExpExecArray | null
  while ((m = global.exec(text)) !== null) {
    out.push(m)
    if (m[0] === '') global.lastIndex++
  }
  return out
}

/** Up to `len` characters (code points) before `pos`. */
export function before(text: string, pos: number, len: number): string {
  return Array.from(text.slice(Math.max(0, pos - len * 2), pos)).slice(-len).join('')
}

/** Up to `len` characters (code points) after `pos`. */
export function after(text: string, pos: number, len: number): string {
  return Array.from(text.slice(pos, pos + len * 2)).slice(0, len).join('')
}

const TRIM_CHARS = ' \t\n\r\0\v'

/** PHP `trim()`: ASCII whitespace and NUL only. */
export function phpTrim(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && TRIM_CHARS.includes(value[start]!)) start++
  while (end > start && TRIM_CHARS.includes(value[end - 1]!)) end--
  return value.slice(start, end)
}

/** PHP `rtrim($value, $chars)`. */
export function rtrimChars(value: string, chars: string): string {
  let end = value.length
  while (end > 0 && chars.includes(value[end - 1]!)) end--
  return value.slice(0, end)
}

/** Length in characters (code points), as `mb_strlen`. */
export function charLength(value: string): number {
  let n = 0
  for (const _ of value) n++
  return n
}
