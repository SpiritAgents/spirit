import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  WINDOW_SCOPED_DESKTOP_COMMANDS,
  buildRemoteControlParams,
  createDesktopInvokeDispatcher,
  isAllowedDesktopInvokeCommand,
  isWindowScopedDesktopCommand,
} from "../../electron/desktop-ipc-dispatch.ts";

describe("desktop IPC command dispatch", () => {
  test("allowlist accepts known HostCommandName values and rejects unknown or prototype keys", () => {
    assert.equal(isAllowedDesktopInvokeCommand("bootstrap"), true);
    assert.equal(isAllowedDesktopInvokeCommand("getWorkspaceToolTabs"), true);
    assert.equal(isAllowedDesktopInvokeCommand("syncLocale"), true);

    assert.equal(isAllowedDesktopInvokeCommand("notARealCommand"), false);
    assert.equal(isAllowedDesktopInvokeCommand("__proto__"), false);
    assert.equal(isAllowedDesktopInvokeCommand("constructor"), false);
    assert.equal(isAllowedDesktopInvokeCommand("toString"), false);
    assert.equal(isAllowedDesktopInvokeCommand(null), false);
    assert.equal(isAllowedDesktopInvokeCommand(42), false);
  });

  test("window-scoped classification matches the window-scoped commands only", () => {
    const expectedWindowScoped = [
      "getWorkspaceToolTabs",
      "syncWorkspaceToolTabs",
      "invokeExtensionPageRequest",
      "openExtensionLink",
      "queryExtensionSearch",
      "runExtensionSearchItem",
      "setExtensionTabChrome",
    ];
    assert.deepEqual([...WINDOW_SCOPED_DESKTOP_COMMANDS].sort(), [...expectedWindowScoped].sort());
    for (const command of expectedWindowScoped) {
      assert.equal(isWindowScopedDesktopCommand(command), true);
    }
    assert.equal(isWindowScopedDesktopCommand("bootstrap"), false);
    assert.equal(isWindowScopedDesktopCommand("listSessions"), false);
  });

  test("forwards standard commands with untouched payload without resolving windowId", async () => {
    const calls = [];
    let resolvedWindow = false;
    const dispatch = createDesktopInvokeDispatcher({
      invokeHostCommand: async (command, payload) => {
        calls.push({ command, payload });
        return { ok: true };
      },
    });

    const result = await dispatch("openSession", { sessionId: "s-1" }, () => {
      resolvedWindow = true;
      return "main";
    });

    assert.deepEqual(result, { ok: true });
    assert.equal(resolvedWindow, false);
    assert.deepEqual(calls, [{ command: "openSession", payload: { sessionId: "s-1" } }]);
  });

  test("rejects disallowed commands without invoking the host service", async () => {
    let called = false;
    const dispatch = createDesktopInvokeDispatcher({
      invokeHostCommand: async () => {
        called = true;
        return null;
      },
    });

    await assert.rejects(
      () => dispatch("evalArbitrary", { code: "1+1" }, () => "main"),
      /Unsupported desktop host command: evalArbitrary/,
    );
    assert.equal(called, false);
  });

  test("omits only the requested deletion snapshot and propagates host failures", async () => {
    const snapshot = { conversation: { messages: [] } };
    const busy = new Error("Busy session");
    const dispatch = createDesktopInvokeDispatcher({
      async invokeHostCommand(command, { sessionId }) {
        assert.equal(command, "deleteSession");
        if (sessionId === "busy") throw busy;
        assert.equal(sessionId, "ready");
        return snapshot;
      },
    });
    const remove = (payload) => dispatch("deleteSession", payload, () => "main");

    assert.equal(await remove({ sessionId: "ready" }), snapshot);
    assert.equal(await remove({ sessionId: "ready", omitSnapshot: "true" }), snapshot);
    assert.equal(await remove({ sessionId: "ready", omitSnapshot: true }), undefined);
    await assert.rejects(remove({ sessionId: "busy", omitSnapshot: true }), busy);
  });

  test("injects authoritative windowId on window-scoped commands and overrides spoofed values", async () => {
    const calls = [];
    const dispatch = createDesktopInvokeDispatcher({
      invokeHostCommand: async (command, payload) => {
        calls.push({ command, payload });
        return "ok";
      },
    });

    await dispatch(
      "syncWorkspaceToolTabs",
      { expectedRevision: 3, activeTabId: "t1", windowId: "spoofed-window" },
      () => "window-42",
    );
    await dispatch("getWorkspaceToolTabs", undefined, () => "main");
    await dispatch("openExtensionLink", ["not-a-record"], () => "window-7");
    await dispatch(
      "invokeExtensionPageRequest",
      { kind: "page", windowId: "spoofed-window" },
      () => "main",
    );

    assert.deepEqual(calls, [
      {
        command: "syncWorkspaceToolTabs",
        payload: { expectedRevision: 3, activeTabId: "t1", windowId: "window-42" },
      },
      {
        command: "getWorkspaceToolTabs",
        payload: { windowId: "main" },
      },
      {
        command: "openExtensionLink",
        payload: { windowId: "window-7" },
      },
      {
        command: "invokeExtensionPageRequest",
        payload: { kind: "page", windowId: "main" },
      },
    ]);
  });

  test("buildRemoteControlParams normalizes non-objects and enforces ownerClientId", () => {
    assert.deepEqual(buildRemoteControlParams({ pairingId: "p-1" }, "desktop-100"), {
      pairingId: "p-1",
      ownerClientId: "desktop-100",
    });
    assert.deepEqual(
      buildRemoteControlParams({ ownerClientId: "evil", pairingId: "p-2" }, "desktop-100"),
      {
        pairingId: "p-2",
        ownerClientId: "desktop-100",
      },
    );
    assert.deepEqual(buildRemoteControlParams(null, "desktop-100"), {
      ownerClientId: "desktop-100",
    });
    assert.deepEqual(buildRemoteControlParams(["bad"], "desktop-100"), {
      ownerClientId: "desktop-100",
    });
  });
});
