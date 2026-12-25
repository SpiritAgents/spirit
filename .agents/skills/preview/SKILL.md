---
name: preview
description: Build the full Spirit workspace and run Desktop from local dist files for a lightweight end-user preview. Use when the user wants Desktop without the dev stack, asks to start or restart a dist preview, or requests changes during an active preview.
---

# Preview

Keep this workflow active in the current conversation until the user stops the preview or switches modes. Start on invocation. If the request includes edits, finish and verify them first. Repeat the cycle once after each subsequent change request and on explicit restarts. Skip read-only turns.

## macOS

Run these commands from the current worktree root.

1. Run `pnpm run preview:desktop`. It builds the full workspace before replacing this worktree's preview, starts the dist app in the background and waits for the renderer and private daemon. If the build fails, leave the previous preview running.
2. Report the returned window name and readiness. Keep the preview running and the user's foreground free. Never activate the window for verification.
3. Use `pnpm run preview:desktop:status` to check it and `pnpm run preview:desktop:stop` when asked to stop it. Leave other worktrees, the normal app and shared daemons alone.

Use the main Git worktree's signed development bundle to keep the macOS Keychain identity stable. The launcher checks the bundle and Electron version before stopping anything. It loads this checkout's absolute entry point and dist files. Never rebuild an existing shared bundle or substitute a checkout-local executable.

If the bundle is missing, prepare it once in the main worktree using its `apps/desktop/scripts/gen-brand-assets.mjs` and `apps/desktop/scripts/ensure-dev-electron-bundle.mjs`, then retry. Report a version mismatch and keep the existing preview running. If macOS asks for Keychain permission, let the user respond and check status again. Never dismiss the prompt or change credential access.

The first launch imports provider and model settings from the configured Spirit data directory. Preview is intended for trusted local changes and can use real credentials and refresh configured model catalogs. Respect the user's network restrictions.

## Other platforms

Build with `pnpm run build` before replacing a running preview. Launch the local Electron executable with `apps/desktop/dist-electron/electron/main.js` and an empty `VITE_DEV_SERVER_URL` to load `apps/web/dist/index.html`. Skip watchers, Vite and packaging. Verify the renderer and backend version before claiming changes took effect. Worktree isolation and background launch are currently macOS-only.
