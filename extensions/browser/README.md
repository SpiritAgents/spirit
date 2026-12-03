# Browser

Embedded Desktop browser extension for Spirit.

## Features

- Workspace browser tab with address bar (full URLs, bare hostnames, and localhost port shorthand), Back/Forward/Reload controls, and per-tab persistent session storage.
- New Tab local web service discovery across macOS, Linux, and Windows with live HTML `<title>` probing.
- Cross-origin and `target="_blank"` navigation handoff into new browser tabs, plus `http://*` / `https://*` link handling.
- Visual element click and marquee drag picker that attaches cropped PNG screenshots and HTML snippets directly to the Composer.
- Embedded resizable DevTools panel toggled with `F12`.
- Browser Use: a `browser` MCP server (`tools.browser.*` in Code Mode) that lets the agent list, open, focus, and close tabs; navigate; read pages as accessibility snapshots with element refs, text search, screenshots, and JavaScript evaluation; click, type, fill forms, select, check, scroll, drag, and answer dialogs; upload or drop local files and list downloads; and read console messages and network requests. Each tab is approved once per session with "Allow Spirit to use {origin}?" (`spirit/access`), and tabs keep working in the background.
