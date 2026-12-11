# @spiritagent/agent-core

TypeScript core runtime for [Spirit](https://github.com/SpiritAgents/spirit) — the **single source of agent semantics** in the project. Desktop, CLI, and ACP hosts consume this package; they supply platform-specific execution and UI.

This is an internal capability library, not a public SDK. If a public SDK ever ships, it will be a separate facade package that depends on this one.

## What it provides

- **Turn machine** — streaming assistant output, tool rounds, compaction, and context usage tracking.
- **Agent / Plan / Ask / Debug modes** — full tool access, planning-only workflows, read-only Q&A with edit tools stripped at the contract layer, or structured debugging with log-point hypotheses.
- **Subagents** — `subagent` delegates focused work to child runs with their own tool surface.
- **Provider transport bridge** — adapts neutral `@spiritagent/provider` chat capabilities into the turn machine without vendor SDKs or provider-identity branching, enforced structurally by `scripts/check-no-vendor-runtime.mjs`.
- **Host tool contracts** — built-in tools defined once (name, description, JSON Schema); hosts implement execution for workspace files, shell, web, delegation, planning, multimodal output, Dreams memory, and LSP diagnostics.
- **System context** — rules, skills, MCP client/status store, and mode prompts assembled for the model without duplicating tool lists in system text.

## Host configuration sources

`McpService` accepts `McpServiceOptions.configSource`. The host supplies synchronous configuration reads for immediate status-store priming and a user-scope cache key. Without a source, the SDK service has no file-backed MCP servers; it does not discover a home directory or read configuration files. Hosts in this repository use `createHostMcpService` from `@spiritagent/mcp`. MCP parsing, merging, protocol handling, and runtime semantics remain in Agent Core.

## Offline smoke checks

Smoke runners live under `src/smoke/` and compile separately via `tsconfig.smoke.json` into `out/` so they are never emitted into `dist/`:

- `pnpm --filter @spiritagent/agent-core run smoke:runtime` — offline provider-transport and runtime parity smoke checks.
- `pnpm --filter @spiritagent/agent-core run smoke:host-config` — offline MCP missing-env and stdio cwd smoke checks.
- `pnpm --filter @spiritagent/agent-core run smoke:offline` — runs both offline suites above.

## Requirements

- Node.js 26.13.0

## Related packages

- [`@spiritagent/provider`](../provider) — neutral provider contracts and model profiles.
- [`@spiritagent/mcp`](../mcp) — file-backed MCP configuration and workspace service registries.
- [`@spiritagent/tools`](../tools) — built-in Host tool execution and output archives.
- [`@spiritagent/config`](../config) — configuration, credentials, and transport resolution.
- [`@spiritagent/acp-server`](https://www.npmjs.com/package/@spiritagent/acp-server) — ACP server adapter for editor integration.

## License

MIT — see [LICENSE](LICENSE) and the [Spirit repository](https://github.com/SpiritAgents/spirit).
