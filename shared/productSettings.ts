import type { TextRoutes } from './productScenarios'

export const PROVIDER_PRESETS = {
  deepseek: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash', 'deepseek-v4-pro'] },
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5.4-mini', 'gpt-5.4-nano'] },
  standAsr: { name: 'Распознавание речи (ASR)', baseUrl: '', models: ['large-v3-turbo'] },
  standExtract: { name: 'Файлы, OCR и зрение', baseUrl: '', models: ['file-extract'] },
  custom: { name: 'Свой OpenAI-совместимый сервер', baseUrl: '', models: [] }
} as const

export type ProviderKind = keyof typeof PROVIDER_PRESETS
export type ModelCategory = 'text' | 'audio' | 'file'
export type EmotionMode = 'off' | 'text' | 'ser'

export function modelCategory(provider: ProviderKind): ModelCategory {
  if (provider === 'standAsr') return 'audio'
  if (provider === 'standExtract') return 'file'
  return 'text'
}

export interface ConnectionView {
  id: string
  name: string
  provider: ProviderKind
  baseUrl: string
  hasBaseUrl?: boolean
  hasKey: boolean
}

export interface ModelTest {
  ok: boolean
  at: number
  message: string
}

export interface ModelView {
  id: string
  connectionId: string
  name: string
  model: string
  category: ModelCategory
  test?: ModelTest
}

export interface ProductSettingsView {
  connections: ConnectionView[]
  models: ModelView[]
  defaultTextModelId: string | null
  defaultAudioModelId: string | null
  textRoutes: TextRoutes
  privacyMask: boolean
  emotionMode: EmotionMode
  ser?: { mode: EmotionMode, available: boolean, configured: boolean, assigned: boolean, model?: string }
}

export function productModeEnabled(value: unknown): boolean {
  return value === true || value === 'true' || value === '1'
}
