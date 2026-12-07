<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../packages/brand/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="../packages/brand/assets/logo-light.svg" />
  <img alt="Spirit Logo" src="../packages/brand/assets/logo-dark.svg" width="120" />
</picture>

# Spirit

AI-агент с открытым исходным кодом, который оркестрирует модели любых провайдеров в одном harness.

[Desktop-приложение](#desktop) · [CLI](#cli) · [Архитектура](#архитектура) · [Agent Core](#agent-core) · [Server](#server) · [ACP Server](#acp-server) · [Site](#site) · [Разработка](#разработка)

> Проект активно развивается. Поведение и API могут меняться между релизами.

[English (United States)](../README.md) · [简体中文（中国）](README_zh-Hans-CN.md) · [繁體中文（台灣）](README_zh-Hant-TW.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Deutsch](README_de.md) · [Français](README_fr.md) · [Español](README_es.md) · [Português (Brasil)](README_pt-BR.md)

</div>

## Обзор

Spirit обеспечивает единый и последовательный опыт работы с агентом для моделей любых провайдеров. Сеансы, инструменты и конфигурация сохраняются при переключении моделей или переходе между Desktop и терминалом.

## Desktop

[Desktop-приложение](../apps/desktop) — основной графический хост: IDE-поверхность, привязанная к workspace, с conversational agent.

- **Dock-панели** — проводник файлов с Monaco, встроенный терминал (Electron), Git changes и history, in-app browser для локальных dev-серверов.
- **Сессии** — история нескольких диалогов, worktree-per-session workflows, одобрение инструментов, subagent viewer, структурированные опросники, использование контекста и rewind.
- **Настройки** — провайдеры моделей и API keys, Skills и Rules, MCP servers, расширения, Dreams (beta), LSP, внешний вид и язык UI (английский / упрощённый китайский / русский и др.).
- **Платформы** — Electron на Windows, macOS и Linux; опциональный web host с remote pairing.

См. [apps/desktop/README.md](../apps/desktop/README.md) для разработки Desktop.

## CLI

[Rust CLI](../apps/cli) (`spirit`) — terminal-first хост с опциональным Ratatui UI. Подключается к общему daemon Spirit Server по WebSocket; подходит для скриптов, SSH-сессий и минимальных окружений.

```bash
pnpm run dev:cli    # cargo run -p spirit
```

## Архитектура

```
┌───────────────────────────────────────────────────────┐
│  Hosts                                                │
│     ┌───────────────────────────────────────────┐     │
│     │   Desktop         CLI        ACP Server   │     │
│     │  (Electron)      (Rust)    stdio / ndJSON │     │
│     └──────┬─────────────┬─────────────┬────────┘     │
│            └─────────────┼─────────────┘              │
│                          ▼                            │
│                   packages/server                     │
│            sessions, streaming, approvals             │
│                          │                            │
│                          ▼                            │
│               TS host domain packages                 │
│         config, sessions, tools, workspace            │
│                          │                            │
│                          ▼                            │
│                 packages/agent-core                   │
│           runtime, prompts, tool contracts            │
└───────────────────────────────────────────────────────┘
```

## Agent Core

[`packages/agent-core`](../packages/agent-core) — **единственный источник семантики агента** в этом репозитории. Хосты его потребляют.

### Runtime и режимы

- **Turn machine** — потоковый вывод ассистента, раунды инструментов, компактирование и учёт использования контекста.
- **Режимы Agent / Plan / Ask / Debug** — полный доступ к инструментам, только планирование, read-only Q&A без edit-инструментов на уровне контракта или структурированный отладочный анализ с гипотезами точек журналирования.
- **Subagents** — `subagent` делегирует сфокусированную работу дочерним запускам со своей поверхностью инструментов.
- **Управление циклом** — опциональный `finish_task` при включённом multitask-цикле.
- **История с поддержкой rewind** — форматы архива для отката и повторной отправки на стороне хоста.

### Транспорты моделей

Agent Core маршрутизирует inference через несколько транспортов за единым runtime:

| Транспорт             | Типичные провайдеры                                                         |
| --------------------- | --------------------------------------------------------------------------- |
| **OpenAI-compatible** | OpenAI, DeepSeek, Moonshot, MiniMax, Volcengine, пользовательские endpoints |
| **Open Responses**    | OpenAI, SpaceXSI, Vercel AI Gateway, OpenRouter, Alibaba (Bailian)          |
| **Anthropic**         | Claude через Messages API                                                   |

Нативные возможности провайдера (веб-поиск Open Responses, встроенный поиск и интерпретатор кода Alibaba и т. д.) инжектируются через поле `tools`.

### Контракты инструментов хоста

Встроенные инструменты определяются один раз в Agent Core (имя, описание, JSON Schema). Хосты выполняют:

- **Workspace** — `read_file`, `write_file` / `create_file` / `edit_file` / `delete_file`, `apply_patch` (V4A на поддерживаемых транспортах), `glob`, `grep`, `ls`
- **Shell** — `shell` с одобрением, контролируемым хостом
- **Web** — `web_fetch`; поиск через инструменты провайдера или настроенный host search
- **Delegation** — `subagent`
- **Planning** — `create_plan`, session TODO tools (`todo_list`, `todo_write`)
- **Multimodal** — `generate_image`, `generate_video`
- **Dreams** — `dream_list`, `dream_read`, `dream_record`, `dream_update`, `dream_delete` для сводок памяти workspace
- **LSP** — диагностика language server после правок

### Сборка системного контекста

Agent Core определяет, как модель видит контекст проекта:

- **Rules** — `AGENTS.md`, `.spirit/AGENTS.md` и пользовательские rule-слоты в system-секциях.
- **Skills** — каталог и инъекция активного skill; хосты находят файлы на диске.
- **MCP** — клиент Model Context Protocol, реестр и мост tool/resource/prompt.
- **Mode prompts** — границы Agent, Plan, Ask и Debug без повторного перечисления инструментов в system-тексте.

### Качество и оценка

- **Smoke-наборы** — проверки контракта, runtime и live-провайдера в `packages/agent-core/src/smoke`.
- **Eval harness** — сравнение сценариев при изменении prompts или определений инструментов (`pnpm run eval` из корня репозитория).

`@spiritagent/agent-core` публикуется в npm; [TypeScript Host domain packages](../packages) содержит общий host discovery, extensions, workspace helpers и оркестрацию LSP для Desktop.

## Server

[`packages/server`](../packages/server) (`@spiritagent/server`, бинарь `spirit-server` / `spirit serve`) — **общий daemon-бэкенд** для собственных хостов. CLI и Desktop больше не встраивают рантайм в свой процесс, а подключаются к одному и тому же daemon по WebSocket (JSON-RPC 2.0): сессия, начатая в терминале, стримится в Desktop в реальном времени — и наоборот.

- **Единый источник истины** — сессии, потоковые события, выполнение инструментов и очереди подтверждений живут в daemon; клиенты только отрисовывают UI и отправляют ввод.
- **Инстансы на случайном порту** — привязка к `127.0.0.1` на выделенном ОС порту, регистрация в `{spiritDataDir}/server/instances/`; клиенты сначала пытаются подключиться к живому инстансу, иначе запускают новый. `spirit-server ps` / `kill` управляют инстансами.
- **Bearer-аутентификация** — токен уровня home в `{spiritDataDir}/server.token` (права 0600), принимается через заголовок `Authorization` или query `?token=`; `spirit-server rotate-token` ротирует его для новых подключений.
- **Без новых зависимостей** — слой WebSocket (RFC 6455) реализован внутри пакета.

**CLI и Desktop работают только через daemon для выполнения агента** (см. [Epic #274](https://github.com/SpiritAgents/spirit/issues/274)). Клиенты Desktop Web Host получают аутентифицированные snapshot-push от Desktop-хоста, а выполнение агента остаётся в daemon. Удалённый доступ (`--hostname 0.0.0.0`) зарезервирован для будущей фазы и по умолчанию выключен.

## ACP Server

[`packages/acp-server`](../packages/acp-server) — тонкий адаптер, предоставляющий Spirit как [Agent Client Protocol](https://agentclientprotocol.com) (ACP) server через stdio / ndJSON. Любой ACP-совместимый редактор — например **Zed** или **JetBrains Junie** — может подключить Spirit как AI coding engine без кастомной интеграции.

- **Terminal Auth** — `initialize` объявляет auth `type: "terminal"`; клиенты запускают `spirit-acp --setup` для интерактивной настройки provider, затем `authenticate` перед `session/new`.
- **Поверхность протокола** — `initialize`, `authenticate`, `logout`, `session/new`, `session/prompt`, `session/cancel`, `session/close`, `session/set_mode`.
- **Streaming & thinking** — realtime `agent_message_chunk` и `agent_thought_chunk` для reasoning модели.
- **Permission bridge** — одобрение инструментов через ACP `request_permission` (allow-once / always-allow / reject).
- **Slash-команды** — workspace и user Skills через `available_commands_update`; `/skill-name` активирует skill и инжектирует инструкции.
- **Выполнение через общий daemon** — подключается к общему Spirit Server daemon (или запускает его) по WebSocket JSON-RPC, используя тот же рантайм, инструменты, Hooks, LSP, MCP и provider host, что и Desktop с CLI (stdio зарезервирован для ACP ndJSON).

### Быстрый старт (Zed)

1. Сборка сервера: `pnpm run build:acp-server`
2. Добавить в `settings.json` Zed (без API key в `env`):

```json
"agent_servers": {
  "Spirit": {
    "command": "node",
    "args": ["path/to/packages/acp-server/dist/src/stdio-entry.js"]
  }
}
```

3. При аутентификации выбрать **Run in terminal** → `--setup`: provider, credentials, model.
4. Setup пишет в общий Spirit data directory (`config.json` + OS keyring — как Desktop/CLI). Затем `authenticate`, затем `session/new`.

Ручной setup вне редактора:

```bash
node path/to/packages/acp-server/dist/src/stdio-entry.js --setup
```

| Переменная окружения   | Обязательна | Описание                                                                         |
| ---------------------- | ----------- | -------------------------------------------------------------------------------- |
| `SPIRIT_ACP_WORKSPACE` | Нет         | Корень workspace (по умолчанию: `cwd` клиента)                                   |
| `SPIRIT_ACP_DATA_DIR`  | Нет         | Каталог данных Spirit (по умолчанию: Stable: `~/.spirit` · Dev: `~/.spirit-dev`) |

## Site

[Маркетинговый и документационный сайт](../apps/site) — приложение Next.js + Fumadocs (`@spiritagent/site`), деплой на Vercel.

```bash
pnpm run dev:site
```

Локальная разработка и переключение Git в Vercel — в [apps/site/README.md](../apps/site/README.md).

## Разработка

**Требования:** Node.js 26.13.0, pnpm 12.4.2 (установить через `npm install --global pnpm@12.4.2`). Для сборки CLI нужен Rust toolchain.

| Команда                    | Описание                                                                   |
| -------------------------- | -------------------------------------------------------------------------- |
| `pnpm install`             | Установить зависимости workspace (один раз в корне репозитория)            |
| `pnpm run dev:desktop`     | Сборка shared packages и запуск Desktop (Vite + Electron)                  |
| `pnpm run dev:desktop:web` | Desktop renderer с browser web host                                        |
| `pnpm run dev:site`        | Запуск маркетингового/документационного сайта (Next.js)                    |
| `pnpm run dev:cli`         | CLI с TUI                                                                  |
| `pnpm run build`           | Production build agent-core, workbench, server, acp-server, Desktop и site |
| `pnpm run eval`            | Eval-сравнение после изменений agent-core                                  |

### Структура репозитория

```
apps/
  desktop/           Electron + React host
  site/              Маркетинговый и документационный сайт (Next.js, Vercel)
  cli/               Rust CLI и TUI
  web/               Shared renderer and static application
packages/
  agent-core/        Agent runtime, prompts, tool definitions, transports, MCP, eval
  config/            Configuration and credentials
  sessions/          Session persistence and orchestration
  tools/             Built-in Host tool execution
  workbench/         Shared Workbench composition root
  server/            Общий daemon-бэкенд (WebSocket + JSON-RPC) для CLI / Desktop / Web
  acp-server/        ACP server adapter для интеграции с редакторами
scripts/             Release, eval и автоматизация репозитория
```

## Участие в разработке

Начните с [CONTRIBUTING.md](../CONTRIBUTING.md). О границах архитектуры, соглашениях о коммитах и руководстве по agent-core см. [AGENTS.md](../AGENTS.md). О проблемах безопасности см. [SECURITY.md](../SECURITY.md).

## Лицензия

[MIT](../LICENSE)
