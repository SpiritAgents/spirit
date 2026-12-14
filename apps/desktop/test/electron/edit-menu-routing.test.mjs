import assert from "node:assert/strict";
import { test } from "vitest";

import { DISABLED_EDIT_COMMAND_STATE } from "@spiritagent/api/desktop-bridge";
import {
  NATIVE_EDIT_COMMAND_STATE,
  dispatchEditMenuCommand,
  resolveEditMenuRoutingTarget,
  resolveEffectiveEditCommandState,
} from "../../electron/edit-menu-routing.ts";

function createFakeWebContents(id, options = {}) {
  const calls = [];
  return {
    calls,
    contents: {
      id,
      isDestroyed: () => Boolean(options.destroyed),
      focusedFrame: options.focusedFrame ?? null,
      undo: () => calls.push(["undo"]),
      redo: () => calls.push(["redo"]),
      cut: () => calls.push(["cut"]),
      copy: () => calls.push(["copy"]),
      paste: () => calls.push(["paste"]),
      selectAll: () => calls.push(["selectAll"]),
      send: (channel, ...args) => calls.push(["send", channel, ...args]),
    },
  };
}

test("routes embedded webview guests natively and keeps all edit commands enabled", () => {
  const host = createFakeWebContents(1);
  const guest = createFakeWebContents(2);

  const target = resolveEditMenuRoutingTarget({
    focusedContents: guest.contents,
    ownerWindowWebContentsId: host.contents.id,
    fallbackHostContents: host.contents,
  });

  assert.equal(target.kind, "native");
  assert.equal(target.contents, guest.contents);
  assert.deepEqual(
    resolveEffectiveEditCommandState(target.kind, DISABLED_EDIT_COMMAND_STATE),
    NATIVE_EDIT_COMMAND_STATE,
  );

  for (const command of ["undo", "redo", "cut", "copy", "paste", "selectAll"]) {
    assert.equal(dispatchEditMenuCommand(target, command), true);
  }
  assert.deepEqual(guest.calls, [["undo"], ["redo"], ["cut"], ["copy"], ["paste"], ["selectAll"]]);
  assert.deepEqual(host.calls, []);
});

test("routes docked and detached DevTools natively without touching the host renderer", () => {
  const host = createFakeWebContents(1);
  const dockedDevTools = createFakeWebContents(10);
  const detachedDevTools = createFakeWebContents(11);

  const dockedTarget = resolveEditMenuRoutingTarget({
    focusedContents: dockedDevTools.contents,
    ownerWindowWebContentsId: host.contents.id,
    fallbackHostContents: host.contents,
  });
  assert.equal(dockedTarget.kind, "native");
  assert.equal(dispatchEditMenuCommand(dockedTarget, "paste"), true);
  assert.deepEqual(dockedDevTools.calls, [["paste"]]);
  assert.deepEqual(host.calls, []);

  const detachedTarget = resolveEditMenuRoutingTarget({
    focusedContents: detachedDevTools.contents,
    ownerWindowWebContentsId: null,
    fallbackHostContents: null,
  });
  assert.equal(detachedTarget.kind, "native");
  assert.equal(
    resolveEffectiveEditCommandState(detachedTarget.kind, DISABLED_EDIT_COMMAND_STATE).canCopy,
    true,
  );
  assert.equal(dispatchEditMenuCommand(detachedTarget, "copy"), true);
  assert.deepEqual(detachedDevTools.calls, [["copy"]]);
});

test("routes focused iframes inside the host window natively through WebContents", () => {
  const hostWithIframe = createFakeWebContents(1, {
    focusedFrame: { parent: { id: "main-frame" } },
  });

  const target = resolveEditMenuRoutingTarget({
    focusedContents: hostWithIframe.contents,
    ownerWindowWebContentsId: hostWithIframe.contents.id,
    fallbackHostContents: hostWithIframe.contents,
  });

  assert.equal(target.kind, "native");
  assert.equal(target.contents, hostWithIframe.contents);
  assert.deepEqual(
    resolveEffectiveEditCommandState(target.kind, DISABLED_EDIT_COMMAND_STATE),
    NATIVE_EDIT_COMMAND_STATE,
  );
  assert.equal(dispatchEditMenuCommand(target, "selectAll"), true);
  assert.deepEqual(hostWithIframe.calls, [["selectAll"]]);
});

test("routes host main-frame focus via IPC and respects host edit command state", () => {
  const host = createFakeWebContents(1, { focusedFrame: { parent: null } });
  const hostState = {
    ...DISABLED_EDIT_COMMAND_STATE,
    canCopy: true,
    canSelectAll: true,
  };

  const target = resolveEditMenuRoutingTarget({
    focusedContents: host.contents,
    ownerWindowWebContentsId: host.contents.id,
    fallbackHostContents: host.contents,
  });

  assert.equal(target.kind, "host");
  assert.deepEqual(resolveEffectiveEditCommandState(target.kind, hostState), hostState);
  assert.equal(dispatchEditMenuCommand(target, "copy"), true);
  assert.deepEqual(host.calls, [["send", "desktop:edit-command", "copy"]]);
});

test("falls back safely when focused WebContents is null or destroyed", () => {
  const destroyed = createFakeWebContents(2, { destroyed: true });
  const fallback = createFakeWebContents(1, { focusedFrame: { parent: null } });

  const hostTarget = resolveEditMenuRoutingTarget({
    focusedContents: destroyed.contents,
    ownerWindowWebContentsId: null,
    fallbackHostContents: fallback.contents,
  });
  assert.equal(hostTarget.kind, "host");

  const noneTarget = resolveEditMenuRoutingTarget({
    focusedContents: null,
    ownerWindowWebContentsId: null,
    fallbackHostContents: null,
  });
  assert.equal(noneTarget.kind, "none");
  assert.equal(dispatchEditMenuCommand(noneTarget, "copy"), false);
});
