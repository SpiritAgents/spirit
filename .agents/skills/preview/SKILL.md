---
name: preview
description: Build the full Spirit workspace and run Desktop from local dist files for a lightweight end-user preview. Use when the user wants Desktop without the dev stack, asks to start or restart a dist preview, or requests changes during an active preview.
---

# Preview

Keep this workflow active in the current conversation until the user stops the preview or switches modes. Start on invocation. If the request includes edits, finish and verify them first. Repeat the cycle once after each subsequent change request and on explicit restarts. Skip read-only turns.

1. Run `pnpm run build` from the repository root. Keep the current app running until the build succeeds. If the build remains blocked, report the failure and leave the existing instance alone.
2. Identify this checkout's Desktop main process by its executable and entry point. If running, quit it gracefully and wait for exit so the single-instance lock is released. Leave unrelated apps and shared daemons alone.
3. Launch Electron with `apps/desktop/dist-electron/electron/main.js` and an empty or unset `VITE_DEV_SERVER_URL` so it loads `apps/web/dist/index.html`. Keep it running after the turn. Skip Vite, dev watchers and installer packaging.
4. Confirm the new main process and renderer stay up. If backend changes may be hidden by a reused daemon, check which version is serving the preview before claiming they took effect.

On macOS, a direct launch from the repository root avoids the watcher in Desktop's `start` command.

```sh
open -n "$PWD/apps/desktop/.dev-electron/Spirit.app" \
  --env VITE_DEV_SERVER_URL= --env "PATH=$PATH" \
  --args "$PWD/apps/desktop/dist-electron/electron/main.js"
```

If the local app bundle is missing, follow the asset and bundle preparation steps in `apps/desktop/package.json` and `apps/desktop/scripts/ensure-dev-electron-bundle.mjs`.
