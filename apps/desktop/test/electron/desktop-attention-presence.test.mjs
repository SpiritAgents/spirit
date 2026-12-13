import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "vitest";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const attentionJsUrl = pathToFileURL(
  path.join(desktopRoot, "dist-electron/electron/desktop-attention.js"),
).href;
const presenceJsUrl = pathToFileURL(
  path.join(desktopRoot, "dist-electron/electron/window-presence.js"),
).href;

function runAttentionAndPresenceProbe() {
  const script = `
    import { EventEmitter } from "node:events";
    import { registerHooks } from "node:module";

    const dockEvents = [];
    const flashEvents = [];
    const windows = [];
    let nextBounceId = 1;
    const powerMonitorEmitter = new EventEmitter();

    globalThis.__probe = {
      dockEvents,
      flashEvents,
      windows,
      powerMonitorEmitter,
      nextBounceId: () => nextBounceId++,
    };

    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "electron") {
          return { url: "probe-mock:electron", shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === "probe-mock:electron") {
          return {
            format: "module",
            shortCircuit: true,
            source: \`
              const { dockEvents, windows, powerMonitorEmitter, nextBounceId } = globalThis.__probe;
              export const app = {
                dock: {
                  bounce(type) {
                    const id = nextBounceId();
                    dockEvents.push({ action: "bounce", type, id });
                    return id;
                  },
                  cancelBounce(id) {
                    dockEvents.push({ action: "cancel", id });
                  },
                },
              };
              export class BrowserWindow {
                static getAllWindows() { return windows; }
              }
              export const powerMonitor = {
                on(event, handler) { powerMonitorEmitter.on(event, handler); },
              };
              export default { app, BrowserWindow, powerMonitor };
            \`,
          };
        }
        return nextLoad(url, context);
      },
    });

    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });

    const attention = await import(${JSON.stringify(attentionJsUrl)});
    const presence = await import(${JSON.stringify(presenceJsUrl)});

    const makeWin = ({ focused = false, visible = true, minimized = false, devToolsFocused = false } = {}) => {
      const win = new EventEmitter();
      const wc = new EventEmitter();
      win._destroyed = false;
      win._focused = focused;
      win._visible = visible;
      win._minimized = minimized;
      wc._destroyed = false;
      wc._devToolsFocused = devToolsFocused;
      wc.isDestroyed = () => wc._destroyed;
      wc.isDevToolsFocused = () => wc._devToolsFocused;
      win.webContents = wc;
      win.isDestroyed = () => win._destroyed;
      win.isFocused = () => win._focused;
      win.isVisible = () => win._visible;
      win.isMinimized = () => win._minimized;
      win.flashFrame = (flag) => flashEvents.push(flag);
      return win;
    };

    const mainWin = makeWin({ focused: true });
    windows.push(mainWin);
    attention.registerDesktopAttention(mainWin);
    presence.registerWindowPresence(mainWin);
    presence.registerScreenLockPresence();

    // Presence checks:
    const focusedAway = presence.isAppAwayFromUser();

    // Main blurs, undocked DevTools is focused -> NOT away.
    mainWin._focused = false;
    mainWin.webContents._devToolsFocused = true;
    const devToolsFocusedAway = presence.isAppAwayFromUser();

    // DevTools blurs, secondary Spirit window is focused -> NOT away.
    mainWin.webContents._devToolsFocused = false;
    const secondaryWin = makeWin({ focused: true });
    windows.push(secondaryWin);
    const secondaryFocusedAway = presence.isAppAwayFromUser();

    // Screen locks even while secondary window is focused -> away.
    powerMonitorEmitter.emit("lock-screen");
    const lockedAway = presence.isAppAwayFromUser();
    powerMonitorEmitter.emit("unlock-screen");

    // Both windows blur -> away.
    secondaryWin._focused = false;
    const allBlurredAway = presence.isAppAwayFromUser();

    // Attention escalation checks while away:
    dockEvents.length = 0;
    // 1. Task complete -> informational bounce.
    attention.setDesktopAttentionPending({ needsTaskComplete: true });
    attention.refreshDesktopAttention(true);

    // 2. Blocking approval #1 arrives while STILL away -> escalates to critical bounce.
    attention.setDesktopAttentionPending({ needsApproval: true, attentionBlockKey: "approval-1" });
    attention.refreshDesktopAttention(true);

    // 3. Re-sync same approval #1 -> no duplicate bounce.
    attention.refreshDesktopAttention(true);

    // 4. New blocking approval #2 arrives while STILL away -> re-bounces critical!
    attention.setDesktopAttentionPending({ needsApproval: true, attentionBlockKey: "approval-2" });
    attention.refreshDesktopAttention(true);

    // 5. User focuses undocked DevTools -> presence clears away and cancels bounce.
    mainWin.webContents._devToolsFocused = true;
    mainWin.webContents.emit("devtools-focused");

    // 6. User leaves again with same approval-2 still pending -> stays suppressed.
    mainWin.webContents._devToolsFocused = false;
    attention.refreshDesktopAttention(true);

    Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });

    process.stdout.write(JSON.stringify({
      focusedAway,
      devToolsFocusedAway,
      secondaryFocusedAway,
      lockedAway,
      allBlurredAway,
      dockEvents,
    }));
    process.exit(0);
  `;

  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: desktopRoot,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `Attention/presence probe failed (status=${result.status}):\nstderr=${result.stderr}\nstdout=${result.stdout}`,
  );
  return JSON.parse(result.stdout);
}

describe("desktop attention escalation and DevTools/multi-window presence", () => {
  test("escalates Dock attention on blocking approvals, re-bounces on new block keys, and treats DevTools/secondary windows as present", () => {
    const result = runAttentionAndPresenceProbe();

    assert.equal(result.focusedAway, false);
    assert.equal(result.devToolsFocusedAway, false);
    assert.equal(result.secondaryFocusedAway, false);
    assert.equal(result.lockedAway, true);
    assert.equal(result.allBlurredAway, true);

    assert.deepEqual(result.dockEvents, [
      { action: "bounce", type: "informational", id: 1 },
      { action: "cancel", id: 1 },
      { action: "bounce", type: "critical", id: 2 },
      { action: "cancel", id: 2 },
      { action: "bounce", type: "critical", id: 3 },
      { action: "cancel", id: 3 },
    ]);
  });
});
