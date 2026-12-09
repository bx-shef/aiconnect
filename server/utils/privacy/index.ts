// Personal data masking before a text is sent to a model — see docs/PRIVACY.md.
// The public surface of the module: import from here by a relative path. Nitro also auto-imports every export of
// every file in this directory into server code (names as generic as `mask`, `before`, `after`) — do not rely on that.
export { ALL_KINDS, KIND } from './kinds'
export type { Kind, Span } from './kinds'
export { decode, learn, mask, MaskError, Vault } from './masker'
export type { MaskResult } from './masker'
export { holdFrom, StreamUnmasker, unmaskAnswer, unmaskData, unmaskText } from './unmasker'
export { NOTE, privacyEnabled, Shield } from './shield'
export { caseOf, decline, FEMALE, label, labelIn, MALE, part } from './person'
export type { ChatMessage } from './shield'
