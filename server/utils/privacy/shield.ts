// Hides personal data in a whole model request: every message goes through one vault, a note about
// the tags is added to the system message, the answer comes back with the real values.
// One Shield — one request: the tag table lives in it and is never stored or logged.

import { learn, mask, Vault } from './masker'
import { StreamUnmasker, unmaskAnswer } from './unmasker'

/** What the model is told about the tags. Added only when something was hidden. Same text in PHP and Go. */
export const NOTE = 'Личные данные в тексте заменены метками вида [ИМЯ_1], [ТЕЛЕФОН_1], [АДРЕС_1], [EMAIL_1]. '
  + 'Где в ответе нужно такое значение — ставь метку как есть: не меняй её, не склоняй и не угадывай, что за ней.'

export interface ChatMessage {
  role: string
  content?: unknown
  [key: string]: unknown
}

const rtrim = (value: string): string => value.replace(/[ \t\n\r\0\v]+$/, '')

/**
 * Texts of one message: string content, text parts of a content array ({ type: 'text', text }) and
 * tool-call arguments (tool_calls[].function.arguments, a JSON string). Returns a copy when something changed.
 */
function texts<T extends ChatMessage>(message: T, fn: (text: string) => string): T {
  const out: ChatMessage = { ...message }
  if (typeof message.content === 'string' && message.content !== '') {
    out.content = fn(message.content)
  } else if (Array.isArray(message.content)) {
    out.content = message.content.map((part: unknown) => {
      const p = part as { text?: unknown } | null
      return p !== null && typeof p === 'object' && typeof p.text === 'string' && p.text !== '' ? { ...p, text: fn(p.text) } : part
    })
  }
  if (Array.isArray(message.tool_calls)) {
    out.tool_calls = message.tool_calls.map((call: unknown) => {
      const c = call as { function?: { arguments?: unknown } } | null
      const args = c?.function?.arguments
      return typeof args === 'string' && args !== '' ? { ...c, function: { ...c!.function, arguments: fn(args) } } : call
    })
  }
  return out as T
}

export class Shield {
  private readonly vault = new Vault()
  private readonly left: Record<string, number> = {}

  /**
   * Hides the string content of every message, whatever the role.
   * @throws MaskError — then the request must not be sent
   */
  mask<T extends ChatMessage>(messages: T[]): T[] {
    // Names of the whole request first: a surname from a later message is hidden in an earlier one too.
    for (const message of messages) {
      texts(message, (text) => {
        learn(text, this.vault)
        return text
      })
    }
    const out = messages.map(message => texts(message, (text) => {
      const result = mask(text, this.vault)
      for (const [kind, count] of Object.entries(result.residual)) this.left[kind] = (this.left[kind] ?? 0) + count
      return result.text
    }))
    if (this.vault.isEmpty()) return out
    const system = out.findIndex(m => m.role === 'system' && typeof m.content === 'string')
    if (system === -1) return [{ role: 'system', content: NOTE } as T, ...out]
    out[system] = { ...out[system]!, content: rtrim(out[system]!.content as string) + '\n\n' + NOTE }
    return out
  }

  /** The model answer with the real values; JSON stays parseable. Nothing hidden — the text as is. */
  restore(answer: string): string {
    return this.vault.isEmpty() ? answer : unmaskAnswer(answer, this.vault.map())
  }

  /** Unmasker for a streamed answer; null — nothing was hidden, chunks go as they are. */
  stream(): StreamUnmasker | null {
    return this.vault.isEmpty() ? null : new StreamUnmasker(this.vault.map())
  }

  /** How many values of each kind are hidden (numbers only — safe to log). */
  stats(): Record<string, number> {
    return this.vault.stats()
  }

  /** What the rules still found after the replacement. */
  residual(): Record<string, number> {
    return { ...this.left }
  }
}

/**
 * Setting PRIVACY_MASK: on unless it is explicitly "0", "false", "off" or "no".
 * An empty or unknown value means on — a typo must not open the data.
 */
export function privacyEnabled(value: string | undefined | null): boolean {
  return !['0', 'false', 'off', 'no', 'n'].includes((value ?? '').trim().toLowerCase())
}
