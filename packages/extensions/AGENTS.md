# Spirit Extensions Guidelines

`@spiritagent/extensions` owns extension installation in the single unified `<dataDir>/extensions/` tree, marketplaces, lifecycle, Daemon-hosted runtime integration, and contribution collection. Domain semantics stay with their owning packages, such as Rules, Skills, MCP, Hooks, Tasks, and `@spiritagent/provider-host`; this package connects extensions to those systems rather than reimplementing them. Reusable authoring and registry schema tooling belongs to `@spiritagent/extension-toolkit`.

Extensions are plug-and-play, independent, production-quality TypeScript projects. They should own their implementation, tests, README, `locales/`, assets, and other package-local concerns, and must not require extension-specific host branches to install or run. Built-in extensions (including `@spiritagent/github` and `extensions/providers/*`) carry no host privileges — they can be disabled, uninstalled, or replaced by third-party extensions.

## UI & Host Parity

- Extensions declare UI contributions under `contributes.ui` with capability `ui` (and optional `composer-attachments`).
- Both **Desktop** and **Web Host** are first-class extension UI clients: the Daemon dispatches host APIs (`ui.open`, `tabs.*`, `showMessageBox`, `openExternal`, `automationTriggers.*`) via capability-routed reverse RPC without branching on client kind.
- `webViews.*` is the sole physically Electron-only host API (browsers have no `<webview>` equivalent). Any new host API must ship with both Desktop and Web Host implementations or document an explicit physical constraint.
- `supportedHosts` describes which clients can render an extension's UI contributions, not an installation gate.

## Provider Extensions

- Provider extensions request the `provider` capability and declare `contributes.providers[]` (capabilities, `models.catalog` / `models.manual`, `credentialSlots`, static `configSchema`, cross-client `connectForm`, optional `authorization`, and optional `setupView` referencing `contributes.ui.views[]`).
- `activate()` returns `providers: { [providerId]: ProviderImplementation }` implementing the zero-dependency `@spiritagent/provider` runtime contract (with opt-in `@spiritagent/provider/presets/*` and `@spiritagent/provider/model-knowledge`).
- Interactive provider logins must declare `scope: "provider-instance"` on `contributes.authorizations[]`. These authorizations appear in the provider connect flow (not on the extension detail page) and yield headless `open-url` / `device-code` steps so Desktop, Web Host, Rust CLI, and ACP `--setup` all support them.
- Provider-hosted tools (such as host-executed web search) are declared as `transport: "extension"` MCP servers gated by `requiresProviderInstance: "<providerId>"`, so the host enables them dynamically when an instance has credentials configured without branching on extension identity. Built-in provider extensions isolate their search servers to their own provider using the `spirit/provider` MCP extension (`capabilities.experimental["spirit/provider"]` and tool `_meta["spirit/provider"]`), and read `_meta["spirit/provider"].instanceId` on `tools/call` to target the active instance.
- **Forbidden on provider extensions**:
  - **No `onStartup`**: provider extensions must not declare `onStartup` in `activationEvents` (enforced by build and install validation); they activate lazily on demand (request, catalog refresh, test connection, authorization, or gated MCP startup).
  - **No native `.node` addons**: Daemon's Node/V8 ABI depends on the launcher (Electron-as-Node vs standalone Node); native binaries are rejected by build checks.
- **Packaging**: each provider extension ships as a minified, self-contained ESM bundle externalizing only `node:*`. Do not rely on host-shared third-party packages (`ai`, `zod`, etc.).

The extension system is early and should evolve directly. Breaking changes to protocols, manifests, schemas, and persistence are welcome when they produce a cleaner design. Do not add compatibility layers or conservative workarounds merely to preserve older extension formats; migrate the tree and built-in extensions instead. Approach extension-system requests boldly and from first principles.
