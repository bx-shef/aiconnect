# aiconnect

> Last reviewed: 2026-12-26

**AI Connect** для облачного Битрикс24 (`shef.aiconnect`) подключает собственные AI-модели к поддерживаемым сценариям BitrixGPT. Администратор настраивает модели текста и распознавания речи. AI Connect не поддерживает генерацию изображений. Для неё используются штатные модели Битрикс24.

Распознавание речи в голосовых сообщениях и видеокружках поддерживается через настроенный движок ASR. Автоматическое извлечение поручений и создание задач из этих сообщений выполняет сам Битрикс24 штатной моделью.

Исследовательский режим шпиона используется отдельно на тестовых порталах для диагностики протокола. План — [`docs/PLAN.md`](docs/PLAN.md), замеры — [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Быстрый старт

```bash
pnpm install
cp .env.example .env    # заполнить
pnpm build && node .output/server/index.mjs
```

Подключение к порталу и проверка установки — [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Документация

Указатель — [`docs/README.md`](docs/README.md). Главное: устройство —
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), вызовы REST и права —
[`docs/REST_METHODS.md`](docs/REST_METHODS.md), правила работы с репозиторием —
[`docs/AGENT_RULES.md`](docs/AGENT_RULES.md).

## Требования

Node.js 22+, pnpm 10 (версия — в `packageManager`). Публичный https-адрес для сервера.
Облачный Битрикс24 (в коробке `ai.engine.register` недоступен). Права приложения в портале:
`ai_admin`, `user_brief`; вебхуку для тестовых звонков (`scripts/spy-call.mjs`) — `telephony`, `crm`. Коробку-стенд шпиона и свои
локальные приложения на тестовых облачных порталах (`B24_SPY_APPS`) — `docs/DEPLOY.md` §4.

## Команды

| Команда | Что делает |
|---|---|
| `pnpm dev` | разработка |
| `pnpm check` | линт, проверка типов, тесты |
| `pnpm build` | сборка сервера |
| `pnpm test` | только тесты |
| `pnpm smoke` | смок на тестовом портале (`docs/SMOKE.md`) |

## Разработка

Ветка от `main` → PR → ревью (`/code-review` + панель из пяти) → зелёный CI → squash-мерж.
В `main` напрямую не коммитим. Подробно — [`docs/AGENT_RULES.md`](docs/AGENT_RULES.md).

## Лицензия

Все права защищены ООО «БэИксШефБай», см. [`LICENSE`](LICENSE).
