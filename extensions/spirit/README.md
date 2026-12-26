# Spirit

Built-in extension that exposes Spirit app control tools to the agent across Desktop, Web, CLI, and ACP.

## Features

- `spirit` MCP server (`tools.spirit.*` in Code Mode) hosted in-process by the Daemon.
- `set_thread_title({ title })` renames the calling thread.
- `move_workspace`: move the current session to any known existing workspace or to `"none"` (No Workspace), with its allowed target `enum` kept live via MCP `notifications/tools/list_changed` and per-call localized `spirit/access` approval (automatically skipped when the session is already in the target workspace).
- `models({ query?, capability?, limit?, offset? })` lets the agent discover model IDs, effective capabilities, operations, options, context limits, and pricing on demand. Filter by a capability such as `languageModel`, `image`, `video`, `imageGeneration`, or `videoGeneration`. Use `next_offset` for another page.
- `create_thread({ kind, message, title?, model?, worktree? })` starts a visible `user` thread or an inline `subagent` thread. The receipt includes `thread_id` and any worktree location. Both kinds can create more threads.
- `send_message({ thread_id, message, model? })` accepts a message for delivery after the current model output and its tool results. The recipient can reply to `dispatched_from_thread_id`. Final answers stay local. Cross-tree calls use per-call approval under the current approval policy.

Both thread tools accept the exact `model` ID from `tools.spirit.models` and the supported `effort`, `thinking`, `mode`, and `service_tier` values. On media-only models use `generation_options` according to `operations[].optionsSchema`. Outputs stay in the receiving thread. New threads inherit the caller’s model and options. An explicit selection in `send_message` changes the recipient’s defaults at a fresh turn boundary. Switching providers requires confirmation before sharing history, even within the same tree or in bypass mode.

Use `host.models.list()` with the `models` capability to read the local catalog. With `sessions`, pass the caller’s ID to `host.models.list(sessionId)` to resolve the current Code Mode paths. A tool path is available only when the active MCP server belongs to the extension that declared the operation.

The `sessions` capability exposes `setThreadTitle`, `createThread`, `messageTarget` and `sendMessage` on the host. The daemon supplies a stable caller identity through `spirit/session` and a single-use token through `spirit/sessionCall`. The token binds the operation to its original arguments and approval decision. The extension resolves access and advertises discovery and thread tools eagerly via `spirit/codeMode`.
