// Personal data masking before a text is sent to a model — see docs/PRIVACY.md.
export { ALL_KINDS, KIND, PLACEHOLDER_WORD, WEIGHT } from './kinds'
export type { Kind, Span } from './kinds'
export { learn, mask, MaskError, Vault } from './masker'
export type { MaskResult } from './masker'
export { HOLD_MAX, holdFrom, StreamUnmasker, unmaskAnswer, unmaskData, unmaskText } from './unmasker'
export { NOTE, privacyEnabled, Shield } from './shield'
export type { ChatMessage } from './shield'
