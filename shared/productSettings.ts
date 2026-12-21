import type { TextRoutes } from './productScenarios'

export const PROVIDER_PRESETS = {
  deepseek: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash', 'deepseek-v4-pro'] },
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5.4-mini', 'gpt-5.4-nano'] },
  custom: { name: 'Свой OpenAI-совместимый сервер', baseUrl: '', models: [] }
} as const

export type ProviderKind = keyof typeof PROVIDER_PRESETS

export interface ConnectionView {
  id: string
  name: string
  provider: ProviderKind
  baseUrl: string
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
  test?: ModelTest
}

export interface ProductSettingsView {
  connections: ConnectionView[]
  models: ModelView[]
  defaultTextModelId: string | null
  textRoutes: TextRoutes
}

export function productModeEnabled(value: unknown): boolean {
  return value === true || value === 'true' || value === '1'
}
