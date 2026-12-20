# Spirit

Built-in extension that exposes Spirit app control tools to the agent across Desktop, Web, CLI, and ACP.

## Features

- `spirit` MCP server (`tools.spirit.*` in Code Mode) hosted in-process by the Daemon.
- `move_workspace`: move the current session to any known existing workspace or to `"none"` (No Workspace), with its allowed target `enum` kept live via MCP `notifications/tools/list_changed` and per-call localized `spirit/access` approval (automatically skipped when the session is already in the target workspace).
- `create_thread({ kind, message, title?, model?, worktree? })` starts a visible `user` thread or an inline `subagent` thread. The receipt includes `thread_id` and any worktree location. Both kinds can create more threads.
- `send_message({ thread_id, message })` accepts a message for delivery after the current model output and its tool results. The recipient can reply to `dispatched_from_thread_id`. Final answers stay local. Cross-tree calls use per-call approval under the current approval policy.

The `sessions` capability exposes `createThread`, `messageTarget` and `sendMessage` on the host. The daemon supplies a stable caller identity through `spirit/session` and a single-use token through `spirit/sessionCall`. The token binds the operation to its original arguments and approval decision. The extension resolves access and advertises both tools eagerly via `spirit/codeMode`.
