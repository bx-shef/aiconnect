export const SETTINGS_SECTIONS = [
  { id: 'start', label: 'Начало', icon: 'i-bx24-outline-home', hint: 'Состояние настройки AI Connect на портале.' },
  { id: 'license', label: 'Лицензия', icon: 'i-bx24-outline-key', hint: 'Лицензия и сертификат этого портала.' },
  { id: 'connections', label: 'AI-сервисы и модели', icon: 'i-bx24-outline-link', hint: 'Подключения к AI-сервисам, модели и защита личных данных.' },
  { id: 'scenarios', label: 'Операции BitrixGPT', icon: 'i-bx24-outline-main-tool', hint: 'Выберите модели для операций AI в Битрикс24.' },
  { id: 'portal', label: 'Настройки Битрикс24', icon: 'i-bx24-outline-settings', hint: 'Регистрация AI Connect и выбор движка в Битрикс24.' },
  { id: 'diagnostics', label: 'Журнал запросов', icon: 'i-bx24-outline-list-ai', hint: 'Запросы, модели, маскирование и доставка ответов.' },
  { id: 'developer', label: 'Разработчикам', icon: 'i-bx24-outline-apps', hint: 'Временная запись протокола BitrixGPT для диагностики.' },
  { id: 'support', label: 'Поддержка', icon: 'i-bx24-outline-feedback', hint: 'Связь с разработчиком AI Connect.' }
] as const

export type SettingsSection = typeof SETTINGS_SECTIONS[number]['id']
