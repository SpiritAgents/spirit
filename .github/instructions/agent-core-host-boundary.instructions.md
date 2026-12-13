---
applyTo: "**/*"
---

# Spirit Capability And Host Boundaries

## Purpose

Spirit has one Agent capability library and a set of focused TypeScript host
domain packages. Desktop, CLI, Web, and ACP must compose those implementations
instead of maintaining parallel domain behavior.

The shared behavior baseline is the TypeScript implementation used by Desktop.
Rust retains command parsing, terminal presentation and interaction, signal
handling, and daemon process startup. Platform-specific native behavior stays
in the corresponding platform adapter.

## Agent Core

`packages/agent-core` is the only package allowed to own model semantics:

- System prompts and the assembly of Rules, Skills, Agent modes, Extensions,
  Dreams, and basic-info sections (provider display names come from the
  contribution's default-locale `displayName`, never instance IDs or custom
  labels)
- Full text for an explicitly activated Skill in the `<active_skill>` user
  message meta
- Built-in tool names, descriptions, JSON Schemas, and model-visible output
  semantics (`apply_patch` vs `create_file` / `edit_file` is driven by the
  resolved model profile's `applyPatch` flag)
- MCP protocol handling and MCP tool, resource, and prompt semantics
- Agent runtime, turn orchestration, compaction (via `chat.streamTurn` with
  `purpose: "utility"`), neutral history with producer-instance-namespaced
  `providerState`, streaming, and tool rounds

It does not scan workspaces or user directories, access keyrings, persist Host
metadata, execute local tools, or contain Electron, React, TUI, or CLI forms.

`agent-core` depends only on the zero-runtime-dependency root export of
`@spiritagent/provider`. Neither `agent-core` nor any host package may depend
on provider SDKs (`@ai-sdk/*`, `ai`, `@aws-sdk/*`, `google-auth-library`,
`@huggingface/inference`, etc.), own provider presets, model catalogs, model
knowledge, or provider-tool / file-upload declarations, or branch on
`extensionId` or `providerId`. All provider differences are expressed through
the `@spiritagent/provider` contract facets, extension manifest declarations,
or extension return values.

## Host Domain Packages

| Package           | Ownership                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`        | Production provider contract root export (zero runtime deps: neutral messages, stream events, capability facets, semantic knobs, errors, context) plus opt-in subpaths (`presets/*` for reusable industry-standard protocols and `model-knowledge` for read-only model metadata). No AI SDK types on the contract boundary                                                    |
| `extension-sdk`   | Zero-dependency, runtime-neutral extension runtime contracts (`SpiritExtensionContext`, desktop host/page/tab/view/WebView APIs, extension-hosted MCP transport contracts) and browser-safe page bridge, i18n, and context subscription helpers                                                                                                                               |
| `oauth`           | Shared OAuth 2.1 PKCE runtime, loopback callback listener with state and RFC 9207 `iss` verification, token lifecycle/revocation, atomic secret credential management, background refresh scheduling, MCP extension authorization adapter, and browser-safe `@spiritagent/oauth/ui` authorization view model                                                                  |
| `provider-host`   | Shared Provider Registry domain package: instance resolution, `<dataDir>/provider-models/` profile archive, unified semantic knob resolution, and provider connect and headless authorization orchestration                                                                                                                                                                   |
| `api`             | Runtime-neutral DTOs, Host commands, events, snapshots, tool payloads, approval and work-location contracts                                                                                                                                                                                                                                                                   |
| `config`          | `config.json` (`schemaVersion: 1`) shell schema, atomic I/O and locking, data paths, user-intent `providers[]` entries (`manualModels`, sparse `modelPreferences`), and credential slot channels (`value` / `env` / `keyring` / internal keyring `provider::{instanceId}::{slot}`). Does not depend on `agent-core` or own transport resolution, OAuth flows, or preset types |
| `i18n`            | Canonical locale resources, language matching, Host translations, and generated CLI resources (provider-specific strings live in each provider extension's `locales/`)                                                                                                                                                                                                        |
| `github`          | OAuth, credential storage, API/GraphQL, pull requests, repository operations, and polling                                                                                                                                                                                                                                                                                     |
| `lsp`             | Language-server processes, workspace caches, diagnostics, and lifecycle                                                                                                                                                                                                                                                                                                       |
| `code-completion` | Completion services, context, edit journal, apply/validate, and browser-safe Monaco adapters                                                                                                                                                                                                                                                                                  |
| `instructions`    | Rules, Skills, and Plans: discovery, parsing, ordering, activation, state, and contributed instruction data                                                                                                                                                                                                                                                                   |
| `tasks`           | Task discovery, schema, merging, variables, trust, execution, and task process pools                                                                                                                                                                                                                                                                                          |
| `mcp`             | File-backed MCP configuration, CRUD, and workspace service registries                                                                                                                                                                                                                                                                                                         |
| `hooks`           | Hook configuration, workspace capability trust, matching, execution, and output handling                                                                                                                                                                                                                                                                                      |
| `permissions`     | Permission rules, shell and path analysis, approval interpretation, and file approval previews                                                                                                                                                                                                                                                                                |
| `process`         | Shell selection, subprocess execution, supervision, environment, and exit behavior                                                                                                                                                                                                                                                                                            |
| `tools`           | Built-in tool parsing, authorization, execution, search, web fetch, output archives, and generated-resource support                                                                                                                                                                                                                                                           |
| `workspace`       | Git, worktrees, files, references, ignore handling, media, apply-diff, and rewind file restoration                                                                                                                                                                                                                                                                            |
| `sessions`        | The session store (SQLite), transcripts, leases, background tasks, TODOs, fork/rewind, and the Workbench session presentation                                                                                                                                                                                                                                                 |
| `automations`     | Automation and Dream definitions, persistence, scheduling, retention, progress, and logs                                                                                                                                                                                                                                                                                      |
| `extensions`      | Single-tree `<dataDir>/extensions/` installation, marketplaces, lifecycle, Daemon extension runtime, and contribution collection (`providers`, `ui`, `mcp`, `authorizations`, etc.)                                                                                                                                                                                           |

Domain packages implement Host contracts; they do not redefine model-visible
contracts from `agent-core`.

### Dependency Rules

- `agent-core` imports only the root export of `@spiritagent/provider` and carries
  zero provider SDK dependencies.
- `config` does not import `agent-core`.
- `provider-host` owns provider instance resolution, the model profile archive,
  knob resolution, and connect/auth orchestration. `extensions` collects
  `contributes.providers` as data and does not own provider domain semantics.
- Neither `agent-core` nor any host package may carry provider SDK dependencies
  or branch on `extensionId` or `providerId`. Vendor-specific logic and SDK
  dependencies are restricted to `extensions/providers/*`.
- `sessions` receives its daemon connector through injection. It does not
  import the server client.
- The session store (`sessions/src/store`) is opened only by the daemon
  (`server`). Workbench, HTTP, Web, CLI, and ACP never read or write session
  data themselves: they call the daemon by session ID.
- A session is identified by its session ID everywhere. Do not derive
  identity or behavior from a file path or from the shape of an identifier.
- `tools` receives TODO and Dream stores through narrow ports. Output archives
  stay in `tools`, preventing a session/tool cycle.
- `instructions`, `mcp`, and `hooks` receive extension contributions as data.
  They do not import `extensions`.
- `mcp` calls `agent-core` for protocol behavior. It does not implement a
  second MCP stack.
- `extensions` collects contributions but does not own Tasks, Rules, Skills,
  MCP configuration, Hooks, or Provider registry semantics.
- `@spiritagent/extension-toolkit` is an authoring/CLI package (`init`, `check`,
  `pack`, `publish`, marketplace schemas); extensions must never declare a
  runtime dependency on it or import it from extension source code. Runtime
  extension contracts and page helpers belong in `@spiritagent/extension-sdk`,
  and shared OAuth flows belong in `@spiritagent/oauth` (with browser-safe
  authorization UI state in `@spiritagent/oauth/ui`).
- `server` must not import `workbench`, `http`, or `web`.
- Domain Node entry points must not import Electron or React. React is limited
  to declared browser presentation entry points such as `sessions/src/lib`
  and the extension UI kit.
- Do not import a package through its own package name from inside that
  package. Use direct relative modules so package-root exports cannot create
  initialization cycles.

Run `node scripts/check-domain-boundaries.mjs` after changing package imports
or manifests. The domain dependency graph must remain acyclic.

## Composition And Clients

### Server

`packages/server` is the single Agent Runtime daemon, the single persistent
extension host, and the single persistent Provider host (composing
`@spiritagent/extensions` and `@spiritagent/provider-host`). It owns live
sessions, stored session data, turns, compaction, titles, worktree naming,
code completion, auto-approval review, dreams, direct-media generation,
catalog refreshes, provider connect/authorization orchestration, approvals,
client authentication, WebSocket/JSON-RPC transport, and the instance registry.

Extension host APIs (`ui.open`, `tabs.*`, `showMessageBox`, `openExternal`,
`automationTriggers.*`) are dispatched from the Daemon via capability-routed
reverse RPC to the requesting attached UI client (Desktop or Web Host), without
branching on client kind. `webViews.*` is the sole physically Electron-only
host API; every other host API must work on both Desktop and Web Host.

Daemon RPC names and HTTP command names are internal, evolvable contracts during
early development. Rename or reshape them together with their callers whenever a
cleaner design is needed; do not retain legacy aliases or add compatibility
fallbacks unless the user explicitly requests them. Domain errors use
`DomainError { code, params?, message }`; JSON-RPC carries the stable domain
error in `error.data.domainError`. Unknown system errors remain system errors.

### Workbench, HTTP, And Web

- `packages/workbench` is the Workbench composition root. It creates and
  connects domain services via Daemon RPC; it does not load extension backends
  or provider code and is not a second Agent Runtime.
- `packages/http` provides HTTP, authentication, NDJSON, static SPA, extension
  UI asset serving from `<dataDir>/extensions/` (in opaque-origin
  `sandbox="allow-scripts"` iframes without `allow-same-origin`, with strict
  path-escape checks and authenticated scoped grants), Daemon forwarding for
  extension views/tabs/actions, and connection lifecycle adapters without
  owning product state.
- `apps/web` is the shared renderer and static application used by both
  Desktop and Web Host with first-class extension UI parity (generic
  `connectForm` rendering, `setupView`, inline SVG provider icons). It uses
  `api` and explicitly approved browser-safe domain subpaths. Provider presets,
  catalog modules, Node builtins, keyrings, filesystem services, and process
  execution must not enter the renderer bundle.

### Desktop

`apps/desktop` is an Electron native shell: windows, preload, menus,
notifications, PTY, native files, and platform adapters. It does not load
extension backends or provider code; all LLM and provider operations go over
Daemon RPC. It exposes Electron-backed host APIs (including `webViews.*` and
native dialogs) as reverse RPC client capabilities to the Daemon, and consumes
the same Workbench and Web implementations as the Web Host.

### Rust CLI

`apps/cli` is a pure daemon client and terminal frontend. It must use typed RPC
for Provider/Model configuration (rendering `connectForm` and headless
authorization steps from the Daemon), MCP writes, Skill activation, stored
sessions, fork/rewind, and other shared domain behavior. It holds no provider
schemas, presets, or `SPIRIT_API_KEY` / `SPIRIT_API_BASE` overrides. Do not add
Rust business-logic fallbacks or direct Node helper implementations when the
daemon is unavailable: retain automatic discovery/startup and report startup
failure.

CLI-only interaction, display projection, argument precedence, and daemon
startup remain Rust responsibilities.

### ACP

`packages/acp-server` is a thin stdio/ndJSON adapter and pure Daemon client for
external ACP editors (such as Zed or JetBrains Junie). Like Desktop and the Rust
CLI, it connects to (or spawns) the single Spirit Server daemon over WebSocket
JSON-RPC with `clientKind: "acp"`, delegating sessions, turns, tools, hooks,
LSP, MCP, Skills, approvals, session persistence, and `--setup` Terminal Auth
to Daemon RPCs without embedding a second runtime, provider host, or session
store writer.

## Configuration, Secrets, And Localization

`config.json` (`schemaVersion: 1`) remains the only user configuration document
and stores only user intent for `providers[]` (instance ID, `extensionId`,
`provider`, opaque `config`, credential slot channels, optional `manualModels`
for explicit user-declared models, and sparse `modelPreferences` keyed by model
name for semantic knobs and optional `profile` overrides). Provider catalogs in
`<dataDir>/provider-models/<instanceId>.json` are the single source of truth for
catalog-backed model availability, ordering, and objective capabilities; catalog
refreshes never write back to `config.json`. Extension packages live in a single
unified `<dataDir>/extensions/` tree.

Writers merge their owned section into the latest locked document and preserve
unknown sections (`providers` is mutated through targeted RPCs rather than
full-document replacement). Internal keyring accounts use
`provider::{instanceId}::{slot}` (with `::shard::N` sharding for large values)
and cross-process locking on `credentials.update`. Secrets must not enter
snapshots, broadcasts, logs, or domain-error parameters.

`packages/i18n` owns canonical host translations, while provider display names,
form labels, and descriptions live in each provider extension's `locales/` and
are localized by the Daemon for the requesting client locale. CLI YAML is
generated at build time into an ignored target directory; do not create a
second hand-maintained locale tree. Model-visible prompts and tool output are
not localized.

## Change Rules

1. Put new behavior in its named domain package, not in an app or an unrelated
   convenience barrel.
2. Keep model-visible semantics in `agent-core`; changing substantial prompt
   or tool behavior requires the eval process in `AGENTS.md`.
3. Share cross-platform behavior through TypeScript domain services and typed
   daemon RPC. Keep only genuinely platform-specific behavior in adapters.
4. Preserve existing configuration, session store, credential, RPC, and HTTP
   formats unless a change explicitly targets them.
5. Add focused contract tests for the owning domain and client adapter. Run
   boundary checks, relevant builds/tests, and `cargo test -p spirit` when the
   CLI contract changes.
