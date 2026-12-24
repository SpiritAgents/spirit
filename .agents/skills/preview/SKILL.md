---
name: preview
description: Build the full Spirit workspace and run Desktop from local dist files for a lightweight end-user preview. Use when the user wants Desktop without the dev stack, asks to start or restart a dist preview, or requests changes during an active preview.
---

# Preview

Keep this workflow active in the current conversation until the user stops the preview or switches modes. Start on invocation. If the request includes edits, finish and verify them first. Repeat the cycle once after each subsequent change request and on explicit restarts. Skip read-only turns.

1. Run `pnpm run build` from the repository root. Keep the current app running until the build succeeds. If the build remains blocked, report the failure and leave the existing instance alone.
2. On macOS, check the shared runtime below before quitting anything. Identify this checkout's Desktop main process by its executable and this checkout's absolute `main.js` argument. Other worktrees can use the same executable. If this checkout's instance is running, quit it gracefully and wait for exit so the single-instance lock is released. Leave unrelated apps and shared daemons alone.
3. Launch Electron with `apps/desktop/dist-electron/electron/main.js` and an empty or unset `VITE_DEV_SERVER_URL` so it loads `apps/web/dist/index.html`. Keep it running after the turn. Skip Vite, dev watchers and installer packaging.
4. Confirm the new main process and renderer stay up. If backend changes may be hidden by a reused daemon, check which version is serving the preview before claiming they took effect.

## macOS

Reuse the main Git worktree's signed development bundle to keep the Keychain identity stable. Build and load code from the current checkout. If its tray icons are missing, run `node apps/desktop/scripts/gen-brand-assets.mjs` here. From this checkout's root, check the main worktree's Electron version:

```zsh
IFS= read -r -d '' first < <(git worktree list --porcelain -z)
app="${first#worktree }/apps/desktop/.dev-electron/Spirit.app"
entry="$PWD/apps/desktop/dist-electron/electron/main.js"
expected="$(cd apps/desktop && node -p "require('electron/package.json').version")"
test -x "$app/Contents/MacOS/Electron" && test -f "$entry" &&
  test "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$expected"
```

If the bundle is missing, prepare it once in the main worktree using its `apps/desktop/scripts/gen-brand-assets.mjs` and `apps/desktop/scripts/ensure-dev-electron-bundle.mjs`, then recheck. If the check still fails, report the mismatch and leave the running instance alone. Never rebuild an existing shared bundle or silently switch to a worktree-local bundle for preview.

Launch in the same shell to avoid the watcher in Desktop's `start` command:

```sh
open -n "$app" \
  --env VITE_DEV_SERVER_URL= --env "PATH=$PATH" \
  --args "$entry"
```
