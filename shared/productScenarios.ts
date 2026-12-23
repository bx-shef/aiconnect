/** Scenario groups derived from concrete BitrixGPT prompt codes in the acceptance matrix. */
export const TEXT_SCENARIOS = {
  crmData: 'CRM — резюме и поля',
  crmQuality: 'CRM — оценка разговора',
  crmActions: 'CRM — автоматические дела',
  flows: 'Потоки',
  sites: 'Сайты',
  meetings: 'Видеовстречи'
} as const

export type TextScenario = keyof typeof TEXT_SCENARIOS
export type TextRoutes = Partial<Record<TextScenario, string>>

export const MISSING_USER_COMMAND_MESSAGE = 'Битрикс24 не передал текст команды. Введите исходный текст в редакторе и выберите команду «Исправь ошибки».'

export const JOB_FAILURE_LABELS = {
  missingUserCommand: 'нет текста команды',
  providerHttp: 'HTTP-ошибка AI-сервиса',
  incompleteAnswer: 'неполный ответ модели',
  invalidJson: 'некорректный JSON модели',
  invalidScenarioResult: 'ответ не соответствует формату сценария'
} as const

export type JobFailureReason = keyof typeof JOB_FAILURE_LABELS

export const SCENARIO_PROMPTS = {
  summarize_transcript: { scenario: 'crmData', json: false },
  summarize_transcript_v2: { scenario: 'crmData', json: true },
  extract_form_fields: { scenario: 'crmData', json: true },
  call_scoring: { scenario: 'crmQuality', json: true },
  dialog_script_selector: { scenario: 'crmQuality', json: true },
  dialog_quality_scorer: { scenario: 'crmQuality', json: true },
  dialog_quality_criteria_generator: { scenario: 'crmQuality', json: true },
  client_dialogue_action_extraction: { scenario: 'crmActions', json: true },
  flows_recommendations: { scenario: 'flows', json: true },
  landing_ai_site_input_enhance: { scenario: 'sites', json: true },
  landing_ai_site_structure: { scenario: 'sites', json: true },
  landing_ai_site_block_html: { scenario: 'sites', json: false },
  landing_ai_site_moderation: { scenario: 'sites', json: true },
  landing_markup_site_moderation: { scenario: 'sites', json: true },
  meeting_summarization: { scenario: 'meetings', json: true }
} as const satisfies Record<string, { scenario: TextScenario, json: boolean }>

export type ScenarioPrompt = keyof typeof SCENARIO_PROMPTS

export function scenarioPrompt(value: unknown, provider: unknown): ScenarioPrompt | undefined {
  if (provider !== 'prompt' || typeof value !== 'string' || !Object.hasOwn(SCENARIO_PROMPTS, value)) return undefined
  return value as ScenarioPrompt
}
