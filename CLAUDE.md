# CLAUDE.md

> Last reviewed: 2026-12-21

Приложение Битрикс24 **`shef.aiconnect`** — **шпион протокола BitrixGPT**: регистрирует в
облачном портале сторонний AI-движок (`ai.engine.register`, коды `sh_aiconnect_spy_<category>`) и
записывает, что BitrixGPT присылает на `completions_url`. Разведка — bx-shef/aiconnect#19, для
bx-shef/toolsai-mcp#155. Продуктовый контур развивается в этом репозитории по `docs/PLAN.md`,
с отдельной регистрацией приложения и хранилищем. P1 добавляет настройки подключений и моделей.

**Правила процесса — [`docs/AGENT_RULES.md`](docs/AGENT_RULES.md): они главнее этого файла.**
В `main` изменения идут через PR. Роли независимых проверяющих и порядок повторной проверки описаны
в §3. Перед push и мержем проверьте, запускает ли действие публикацию или выкатку (§4.1).

**План — [`docs/PLAN.md`](docs/PLAN.md)**, исследование протокола —
[`docs/RESEARCH.md`](docs/RESEARCH.md), срез — [`docs/project-map.md`](docs/project-map.md).
По умолчанию работает шпион с полным журналом. В режиме `NUXT_PUBLIC_PRODUCT_MODE=true`
доступны административные настройки, проверка текстовой модели и продуктовый текстовый
движок с очередью и доставкой callback. Живая облачная приёмка P2 остаётся отдельной проверкой.

Этот файл — карта и конвенции. Держим коротким: журналы, замеры и история — в `docs/`.

## Команды

```bash
pnpm install          # + nuxt prepare (postinstall)
pnpm dev              # разработка; страницы работают только во фрейме портала
pnpm check            # lint + typecheck + test — перед каждым PR
pnpm build            # сборка сервера .output/server/index.mjs
```

## Карта

| Где | Что |
|---|---|
| `app/pages/` | `index` (публичная), `install` (установка: права, события, `installFinish`), `app` (главная в портале; администратору — что не настроено на сервере) |
| `app/composables/` | `useB24` (фрейм, REST v2), `useApi` (наш /api с фрейм-токеном) |
| `app/utils/` | `install` (шаги установки), `frameToken` (свежесть токена фрейма), `serverHealth` (что не настроено на сервере), `profile` (администратор ли) |
| `app/config/b24.ts` | права (`ai_admin`, `user_brief`), события, настройки SDK (без автоповторов записи) — одно место |
| `server/api/` | тонкие обёртки: `b24/events` (установка/удаление), `health` (флаги настроек и коммит сборки) |
| `server/middleware/` | `securityHeaders` (CSP для фрейма), `requestLimits` (размер тела) |
| `server/utils/` | `frameAuth` (кто пришёл), `requestContext` (обвязка обработчиков, IP), `b24Host` (SSRF-гард, CSP, серверы авторизации), `b24Client` (REST через B24OAuth), `spy` + `spyJournal` + `spyMask` (шпион протокола, его полный журнал, что скрываем), `keyLock` (очередь записи по ключу), `b24Events` (разбор события) + `b24EventsHandler` (решение по событию), `verifyInstallMember` (сверка member_id и домена), `tokenStore` + `secretCrypto` (токены установки), `requestLimits` + `rateLimit` (пределы, лимиты, IP за прокси), `buildInfo` (коммит сборки для health) |
| `server/utils/privacy/` | скрытие личных данных перед отправкой текста модели и возврат значений в ответ (`Shield`, `mask`, `unmaskAnswer`, `StreamUnmasker`; люди — склоняемые метки «Пользователь-N»/«Пользовательница-N», `person.ts`): порт правил `shef.toolsai` 1.101.0 (bx-shef/toolsai#823), единые эталоны `tests/fixtures/privacy-vectors.json` (версия 6, копия из bx-shef/toolsai, хеш сверяет тест); к модели пока не подключено — модели нет — `docs/PRIVACY.md` |
| `tests/` | юнит-тесты (vitest, node); `tests/server/` — серверные модули; `repoGuards` — гарды репо; `makefileProd` — цели `make` |
| `docker-compose.prod.yml`, `Makefile` | выкат: `main` → GHCR → Watchtower → nginx-proxy, `aiconnect.bx-shef.by`; проверка сервера — `make doctor` — `docs/DEPLOY.md` |
| `smoke/` | смок на тестовом портале (`pnpm smoke`, свой vitest-конфиг, не в CI): страж портала, формы REST — `docs/SMOKE.md` |

Подробно: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), вызовы REST —
[`docs/REST_METHODS.md`](docs/REST_METHODS.md), события установки —
[`docs/B24_EVENTS.md`](docs/B24_EVENTS.md).

## Конвенции

- **По Битрикс24 не гадаем — читаем.** REST — MCP `b24-dev-mcp` (подключён в `.mcp.json`);
  b24jssdk и b24ui — их `llms.txt` (навык `b24-docs`). Документация задаёт форму запроса, живой
  портал подтверждает результат. Протокол `ai.engine.register` — `docs/RESEARCH.md`, замеры —
  `docs/PROTOCOL.md`.
- **Добавил REST-метод — строка в `docs/REST_METHODS.md`.** Иначе краснеет `tests/repoGuards.test.ts`.
- **Чистые функции отдельно**, с тестами; REST и запись — тонким слоем поверх. Серверные модули
  с автоимпортами Nitro (`useStorage`, `createError`) — только в обработчиках, `server/middleware/`
  и `requestContext.ts`, чтобы чистые модули импортировались в тестах. Решение обработчика —
  в чистом модуле с внедряемыми зависимостями (`b24EventsHandler`); на клиенте — так же
  (`app/utils/install`, `serverHealth`, `profile`).
- **Секреты — только окружением** (`.env.example`). Токены, промпты и ответы моделей в журнал
  сервера не пишем; тексты запросов — только в журнал шпиона на тестовых порталах (`spyJournal`).
- **Язык** — по таблице `docs/AGENT_RULES.md` §0: код и коммиты — по-английски; комментарии, JSDoc
  и тесты — на языке файла, в новых файлах — по-английски, существующее не переводим; документация,
  навыки, PR, issues и отчёты — по-русски.
- **Штамп `> Last reviewed: YYYY-MM-DD`** под заголовком каждого `.md`.
- **Компоненты из подкаталогов — с приставкой каталога**: например, будущий `components/settings/General.vue` —
  тег `<SettingsGeneral>`. Незнакомый тег Vue рисует пустым без ошибки; ловит `pnpm typecheck`
  (`checkUnknownComponents` в `tsconfig.json`).
- **Тест должен краснеть при мутации кода** (`AGENT_RULES.md` §5.2); откат мутации — из копии,
  не `git checkout --`.
