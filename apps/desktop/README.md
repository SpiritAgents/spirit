# Spirit Desktop

**An AI agent built to multiply your productivity** — a native desktop workspace where models read your repo, run tools, and ship changes alongside you.

Spirit Desktop is the graphical host for [Spirit](https://github.com/SpiritAgents/spirit). It pairs a conversational agent with an integrated development surface: file explorer, terminal, Git panel, in-app browser, and Monaco-based editor — all bound to a workspace root so context stays grounded in your project.

## Features

### Conversational agent

- **Multi-session history** — open, switch, and delete saved conversations per workspace.
- **Tool approval** — review and allow, deny, or always-trust host tool calls before they run.
- **Subagent viewer** — open nested threads from the conversation and return one level at a time.
- **Structured questionnaires** — answer clarifying questions when the host needs input to continue.
- **Context usage** — see how much of the model context window the current thread consumes.
- **Rewind** — roll back recent edits and resubmit from an earlier point in the conversation.

### Workspace tools

Docked panels attach to the active workspace:

| Panel       | Description                                                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Files**   | Browse and edit workspace files; Markdown preview.                                                                                       |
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
- **Appearance** — light/dark appearance, translucency, and font.

### Platform

- **Electron shell** — native window, system notifications, title-bar integration, and OS terminal fallback.
- **Web host** — optional browser-based UI with remote pairing (`pnpm run dev:web`).
- **Packaged builds** — produce installable artifacts via `electron-builder`.

## Requirements

- **Node.js** 26.13.0
- **pnpm** 12.4.2 (install at the repo root with `npm install --global pnpm@12.4.2`)
- **Rust toolchain** — only when building the CLI from the monorepo root; not required for Desktop-only development after dependencies are built
- **Windows, macOS, or Linux** — Electron targets all three; some features (embedded shell, in-app browser) require the Electron shell
- **Xcode 26 or later on macOS** — select a full Xcode installation for Icon Composer asset compilation.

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

The daemon stores conversations in `sessions.db`. The Desktop timeline contains settled turns. If Desktop detaches during the first turn, the stored timeline can still be empty when the session is reopened. Desktop restores the timeline, replays unacknowledged events from the daemon’s presentation journal, and saves the result once the turn settles.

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

## Worktree previews on macOS

Run `pnpm run preview:desktop` at the repository root to build the full workspace and open a background window from the local dist files. All worktrees use the same signed `apps/desktop/.dev-electron/Spirit.app` from the main Git worktree to preserve Keychain identity. The launcher checks its Electron version before replacing a preview. No Vite server or watcher is needed. The window name includes the branch label and a short worktree ID. A detached checkout uses Preview as the label.

- `pnpm run preview:desktop:status` reports the window name, readiness and process IDs.
- `pnpm run preview:desktop:stop` stops only this checkout's Desktop and daemon.
- Run `pnpm run preview:desktop` again to replace both after a successful build. A failed build leaves the previous processes running.

Each real checkout path gets a persistent profile under `~/.spirit-previews/<id>/`. Switching branches in place keeps that profile. The first launch imports providers, model selections, locale, translucency and onboarding preferences from the configured Spirit data directory. Sessions, workspace permissions, browser storage, automations and remote control stay separate. Appearance and font choices stored by Chromium start at their defaults.

Use trusted code only. Previews can make real provider requests, including automatic catalog refreshes. Inline provider credentials are included in the private copy of `config.json`. The preview can read the original providers' Keychain slots. If macOS asks for Keychain access, startup waits for your decision. Writes and deletions affect only its private Keychain service. Providers cannot rotate inherited refresh tokens. If an inherited session expires, sign in separately in the preview. Environment and external credential references still point to their configured sources.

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
