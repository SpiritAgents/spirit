# Spirit

Built-in extension that exposes Spirit app control tools to the agent across Desktop, Web, CLI, and ACP.

## Features

- `spirit` MCP server (`tools.spirit.*` in Code Mode) hosted in-process by the Daemon.
- `move_workspace`: move the current session to any known existing workspace or to `"none"` (No Workspace), with its allowed target `enum` kept live via MCP `notifications/tools/list_changed` and per-call localized `spirit/access` approval (automatically skipped when the session is already in the target workspace).
