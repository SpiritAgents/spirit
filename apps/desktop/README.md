# Spirit Desktop

**An AI agent built to multiply your productivity** — a native desktop workspace where models read your repo, run tools, and ship changes alongside you.

Spirit Desktop is the graphical host for [Spirit](https://github.com/SpiritAgents/spirit). It pairs a conversational agent with an integrated development surface: file explorer, terminal, Git panel, in-app browser, and Monaco-based editor — all bound to a workspace root so context stays grounded in your project.

## Features

### Conversational agent

- **Agent, Plan, and Ask modes** — full tool access, planning-only workflows, or read-only Q&A.
- **Multi-session history** — open, switch, and delete saved conversations per workspace.
- **Tool approval** — review and allow, deny, or always-trust host tool calls before they run.
- **Subagent viewer** — inspect delegated `subagent` runs in a dedicated overlay.
- **Structured questionnaires** — answer clarifying questions when the host needs input to continue.
- **Context usage** — see how much of the model context window the current thread consumes.
- **Rewind** — roll back recent edits and resubmit from an earlier point in the conversation.

### Workspace tools

Docked panels attach to the active workspace:

| Panel       | Description                                                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Files**   | Browse and edit workspace files; Markdown preview; plan files under `plans/`.                                                            |
| **Shell**   | Embedded PTY terminal (Electron only).                                                                                                   |
| **Git**     | Working tree changes, commit history graph, commit / push / merge actions, and built-in `/git-commit`, `/git-push`, `/git-merge` skills. |
| **Browser** | Probe local dev servers and browse pages inside the app (Electron only).                                                                 |

**Worktrees** — work in an isolated Git worktree per session; merge back when ready.

### Configuration and extensibility

- **Models** — configure inference providers, API keys, reasoning effort, and a secondary language model. The model inspector's **Service Tier** dropdown — or a **Fast** / **Priority** switch on rows with a single non-default tier (Anthropic Opus, SpaceXSI and equivalent aggregator rows) — sets the per-model _requested_ tier preference; the gray trigger suffix (Fast / Flex / Priority / Ultrafast) marks that requested preference, not the tier actually granted by the upstream provider.
- **Skills and Rules** — discover workspace and user-level skills; manage Spirit rule slots (`AGENTS.md`, `.spirit/AGENTS.md`, and user `AGENTS.md`).
- **MCP servers** — add stdio or HTTP Model Context Protocol servers from settings.
- **Extensions** — import ZIP packages from the Extensions page; extensions can contribute tools, Desktop CSS, CLI hooks, and settings pages.
- **Dreams** (beta) — background summarization of recent session trends for the current workspace and branch.
- **LSP** — optional language-server diagnostics after file edits.
- **General** — UI locale (English (United States) / 简体中文（中国） / 繁體中文（台灣） / 日本語 / 한국어 / Deutsch / Français / Español / Português (Brasil) / Русский), system notifications, and tray / menu bar icon.
- **Appearance** — light/dark appearance, translucency, pointer cursor, font, and macOS font smoothing.

### Platform

- **Electron shell** — native window, system notifications, title-bar integration, and OS terminal fallback.
- **Web host** — optional browser-based UI with remote pairing (`pnpm run dev:web`).
- **Packaged builds** — produce installable artifacts via `electron-builder`.

## Requirements

- **Node.js** 26.13.0
- **pnpm** 12.4.2 (install at the repo root with `npm install --global pnpm@12.4.2`)
- **Rust toolchain** — only when building the CLI from the monorepo root; not required for Desktop-only development after dependencies are built
- **Windows, macOS, or Linux** — Electron targets all three; some features (embedded shell, in-app browser) require the Electron shell

## Development

From the repository root:

```bash
npm install --global pnpm@12.4.2
pnpm install
pnpm run dev:desktop
```

This builds the shared packages, starts the `apps/web` Vite renderer on `http://127.0.0.1:1420`, and launches Electron.

While it runs, workspace package edits apply without a manual rebuild: the renderer resolves approved browser-safe workspace entry points, including wildcard exports, directly to their TypeScript sources (HMR, see `workspaceSourceAliases` in `apps/web/vite.config.ts`). Locale JSON updates replace i18next resources in both the renderer and Node hosts without reloading Electron. For runtime code changes, a development watcher rebuilds the edited packages in dependency order, preserves existing `dist` entry points during compilation, and reloads Electron only after the affected batch succeeds. When an edited workspace package feeds a built-in extension, every affected extension and the packed built-in registry are rebuilt in the same batch so their bundled dependencies cannot go stale. The production `web` static bundle and unrelated dependants are not rebuilt. The exception is `electron/preload.ts`: rerun `pnpm run build:electron` after changing it.

Runtime initialization and refresh failures are reported in the UI and logged to the host's stderr with `[desktop-host] runtime refresh failed`, the session bundle/workspace context, and the original error stack. In Electron development, these logs appear under the `[electron]` terminal prefix; request payloads and provider configuration are not included.

`config.json` uses `schemaVersion: 1`; saved chats independently use `chatSchemaVersion: 2`. These storage format versions are not the application release version. A daemon's presentation baseline may be empty for a new or reset session; it still replaces the previous local timeline before offline events are replayed. Saved chat files continue to require a non-empty timeline.

From `apps/desktop` (after `pnpm install` at the repo root):

```bash
pnpm run dev          # Electron + hot-reload renderer
pnpm run dev:web      # Browser UI + local web host
```

Other useful scripts:

```bash
pnpm run build:app    # Production renderer + Electron main/preload (via Turbo)
pnpm run build        # Electron main/preload only (used by Turbo ^build)
pnpm run dist         # Build and package installers (electron-builder)
pnpm run test         # Electron shell tests (requires dist-electron)
pnpm run test:lib     # Build Electron shell and run its tests
pnpm run test:host    # Shared web renderer and host tests (@spiritagent/web)
```

## Project layout

```
apps/desktop/
  electron/          # Main process, preload, PTY, notifications, browser views
  src/               # Native-shell shared types and platform-neutral helpers
  scripts/           # Build helpers, icon generation
```

Shared logic lives in monorepo packages:

- `packages/agent-core` — agent runtime, tool definitions, prompts
- `apps/web` — shared React renderer and static application
- `packages/workbench` — Workbench composition and standalone Host entry
- `packages/sessions` — session persistence and orchestration
- `packages/config` — configuration, credentials, and transport resolution
- `packages/tools` — built-in Host tool execution

Git sidebar actions (Commit / Push / Merge) send inline prompt text from `packages/sessions/src/host/git-chip-prompts.ts` as a normal user turn; they do not activate skills.

## License

See the [repository root LICENSE](https://github.com/SpiritAgents/spirit/blob/main/LICENSE).
