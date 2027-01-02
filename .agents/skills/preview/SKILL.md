---
name: preview
description: Build the full Spirit workspace and run Desktop from local dist files for a lightweight end-user preview. Use when the user wants Desktop without the dev stack, asks to start or restart a dist preview, or requests changes during an active preview.
---

# Preview

Keep this workflow active in the current conversation until the user stops the preview or switches modes. Start on invocation. If the request includes edits, finish and verify them first. Repeat the cycle once after each subsequent change request and on explicit restarts. Skip read-only turns.

## macOS

Run these commands from the current worktree root.

1. Run `pnpm run preview:desktop` (or `pnpm run preview:desktop --daily` when the user asks to run a linked worktree against daily data). It builds the full workspace before replacing this worktree's preview, opens the dist app without activating it and waits for bootstrap. If the build fails, leave the previous preview running.
   - If the result has a `message` that the restart is scheduled, you are running inside this preview. Stop the background tasks you started, then end your turn. The preview restarts once every thread is idle, and a message in this thread tells you to continue. Do not poll, stop or restart it yourself.
2. Report the returned window name and readiness. Keep the preview running and the user's foreground free. Never activate the window for verification.
3. Use `pnpm run preview:desktop:status` to check it and `pnpm run preview:desktop:stop` when asked to stop it. Leave other worktrees, untracked app instances and shared daemons alone.

Use the main Git worktree's signed development bundle to keep the macOS Keychain identity stable. The launcher checks the bundle and Electron version before stopping anything. It copies this checkout's dist files to a snapshot and loads the app from there, so building never disturbs a running preview. Never rebuild an existing shared bundle or substitute a checkout-local executable.

If the bundle is missing, prepare it once in the main worktree using its `apps/desktop/scripts/gen-brand-assets.mjs` and `apps/desktop/scripts/ensure-dev-electron-bundle.mjs`, then retry. Report a version mismatch and keep the existing preview running. If macOS asks for Keychain permission, let the user respond and check status again. Never dismiss the prompt or change credential access.

The launcher distinguishes checkouts by real Git paths, regardless of the branch name.

- The primary checkout (Local) opens Spirit with the daily Electron profile, sessions, provider settings and shared daemon. Changes here affect the user's real data. A running daily app can hold the same single-instance lock. Do not terminate an unrelated process to take it over.
- Linked worktrees default to a labeled window, isolated storage and a private daemon. The first launch snapshots compatible model catalogs and provider settings. Inherited ChatGPT logins use a short-lived development helper from the primary checkout. Keep that checkout's helper and built dependencies available. Report helper failures without signing out or resetting the daily login.
- Passing `--daily` (`pnpm run preview:desktop --daily`) in a linked worktree keeps the labeled window while using the daily Electron profile, sessions, provider settings and shared daemon, with the same real-data and single-instance-lock caveats as the primary checkout. `preview:desktop:status` and `preview:desktop:stop` detect the active mode automatically.

Use trusted code only. Both modes can refresh configured model catalogs and renew OAuth credentials. Respect the user's network restrictions.

## Other platforms

Build with `pnpm run build` before replacing a running preview. Launch the local Electron executable with `apps/desktop/dist-electron/electron/main.js` and an empty `VITE_DEV_SERVER_URL` to load `apps/web/dist/index.html`. Skip watchers, Vite and packaging. Verify the renderer and backend version before claiming changes took effect. Worktree isolation and background launch are currently macOS-only.
