# @spiritagent/acp-server

ACP ([Agent Client Protocol](https://agentclientprotocol.com)) server adapter for [Spirit](https://github.com/SpiritAgents/spirit). Exposes the same agent runtime as Desktop and CLI over **stdio / ndJSON**, so ACP-compatible editors (for example **Zed** or **JetBrains Junie**) can use Spirit without bespoke integration.

## What it provides

- **Terminal Auth** — `initialize` advertises a `type: "terminal"` auth method; clients run `--setup` for interactive provider configuration, then call `authenticate` before `session/new`.
- **Protocol surface** — `initialize`, `authenticate`, `logout`, `session/new`, `session/load`, `session/set_config_option`, `session/prompt`, `session/cancel`, `session/close`, `session/delete`.
- **Thread settings** — New and loaded sessions expose `configOptions` for connected models and their supported effort levels and modes. Select a provider-qualified model while the thread is idle. The daemon preserves thread history and leaves the default model for other threads unchanged.
- **Streaming** — real-time `agent_message_chunk` and `agent_thought_chunk` for model output and reasoning.
- **Permission bridge** — tool approval via ACP `request_permission`.
- **Editor MCP servers** — `session/new` and `session/load` accept stdio and streamable HTTP servers. Spirit asks before the first prompt can launch commands or connect to endpoints. Permission applies to this editor session and workspace. The daemon exposes approved servers under `acp_<name>` only during this editor's turns and closes them on completion, cancellation, or disconnect. Reloading the thread replaces the list and requires fresh permission. Supply literal environment and header values.
- **Slash commands** — workspace and user Skills advertised as `available_commands_update`.
- **Shared Spirit Server daemon** — connects to (or spawns) `@spiritagent/server` over loopback WebSocket JSON-RPC, so ACP sessions share the exact same runtime, tools, hooks, LSP, MCP servers, extensions, and provider host as Desktop and CLI (stdio stays reserved for ACP ndJSON).
- **Background work** — Shell and Subagent tasks outlive a prompt response and stream updates with stable task IDs. `delay` waits and `stop_task` stops owned work; full output remains in the session's task files.
- **Session lifetimes** — cancel stops the foreground turn, not detached tasks. Close and stdio disconnect detach from the daemon and stop owned tasks once no other client remains attached; close preserves history, while delete removes idle sessions. Load replays history and task status without requesting a model response; work interrupted by a previous daemon is recorded, never restarted.

## Quick start

```bash
npx @spiritagent/acp-server --setup
```

Setup writes to the shared Spirit data directory (`config.json` + OS keyring — same store as Desktop/CLI). When a provider manages its own sign-in, Spirit can reuse it without saving credentials. After setup, your ACP client calls `authenticate`, then `session/new`.

| Environment variable   | Required | Description                                                                 |
| ---------------------- | -------- | --------------------------------------------------------------------------- |
| `SPIRIT_ACP_WORKSPACE` | No       | Workspace root (default: client `cwd`)                                      |
| `SPIRIT_ACP_DATA_DIR`  | No       | Spirit data directory (default: Stable: `~/.spirit` · Dev: `~/.spirit-dev`) |

## Requirements

- Node.js 26.13.0

## Related packages

- [`@spiritagent/server`](../server) — shared Spirit Server daemon hosting sessions, tools, hooks, LSP, MCP, and providers.
- [`@spiritagent/agent-core`](https://www.npmjs.com/package/@spiritagent/agent-core) — agent runtime and tool contracts.

## License

MIT — see the [Spirit repository](https://github.com/SpiritAgents/spirit).
