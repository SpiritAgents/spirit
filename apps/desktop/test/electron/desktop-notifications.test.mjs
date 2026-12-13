import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";

const notificationState = vi.hoisted(() => ({
  supported: true,
  permissionResult: "granted",
  requestPermissionCalls: 0,
  instances: [],
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeNotification extends EventEmitter {
    static isSupported() {
      return notificationState.supported;
    }

    static async requestPermission() {
      notificationState.requestPermissionCalls += 1;
      return notificationState.permissionResult;
    }

    constructor(options) {
      super();
      this.options = options;
      this.shown = false;
      this.closed = false;
      notificationState.instances.push(this);
    }

    show() {
      this.shown = true;
    }

    close() {
      this.closed = true;
      this.emit("close");
    }
  }

  return {
    app: { setAppUserModelId: vi.fn() },
    BrowserWindow: {},
    Notification: FakeNotification,
  };
});

import {
  setApprovalNotificationHandler,
  showDesktopNotification,
} from "../../electron/desktop-notifications.ts";

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(value) {
  Object.defineProperty(process, "platform", { value, configurable: true });
}

beforeEach(() => {
  notificationState.supported = true;
  notificationState.permissionResult = "granted";
  notificationState.requestPermissionCalls = 0;
  notificationState.instances.length = 0;
  setApprovalNotificationHandler(undefined);
});

afterEach(() => {
  if (originalPlatformDescriptor) {
    Object.defineProperty(process, "platform", originalPlatformDescriptor);
  }
});

test("returns false and skips showing notification on macOS when permission is denied", async () => {
  setPlatform("darwin");
  notificationState.permissionResult = "denied";

  const denied = await showDesktopNotification({ title: "Blocked" });
  assert.equal(denied, false);
  assert.equal(notificationState.instances.length, 0);

  // Subsequent call re-checks permission and succeeds once user enables notifications.
  notificationState.permissionResult = "granted";
  const allowed = await showDesktopNotification({ title: "Allowed" });
  assert.equal(allowed, true);
  assert.equal(notificationState.instances.length, 1);
  assert.equal(notificationState.instances[0].shown, true);
});

test("tracks approval actions in flight per requestId instead of dropping concurrent approvals", async () => {
  setPlatform("darwin");
  notificationState.permissionResult = "granted";

  const handled = [];
  const resolvers = new Map();
  setApprovalNotificationHandler(
    (decision, context) =>
      new Promise((resolve) => {
        handled.push({ decision, requestId: context.requestId });
        resolvers.set(context.requestId, resolve);
      }),
  );

  await showDesktopNotification({
    title: "Approval 1",
    kind: "approval",
    context: { requestId: "req-1", sessionId: "s-1" },
    actions: [
      { type: "button", text: "Allow" },
      { type: "button", text: "Deny" },
    ],
  });
  await showDesktopNotification({
    title: "Approval 2",
    kind: "approval",
    context: { requestId: "req-2", sessionId: "s-2" },
    actions: [
      { type: "button", text: "Allow" },
      { type: "button", text: "Deny" },
    ],
  });

  const [first, second] = notificationState.instances;
  // Click Allow on req-1 twice (duplicate must be dropped), and Deny on req-2 concurrently (must NOT be dropped).
  first.emit("action", { actionIndex: 0 });
  first.emit("action", { actionIndex: 0 });
  second.emit("action", { actionIndex: 1 });
  await Promise.resolve();

  assert.deepEqual(handled, [
    { decision: "allow", requestId: "req-1" },
    { decision: "deny", requestId: "req-2" },
  ]);

  resolvers.get("req-1")?.();
  resolvers.get("req-2")?.();
  await Promise.resolve();
});

test("passes silent flag into Windows toastXml for action-button notifications", async () => {
  setPlatform("win32");

  const shown = await showDesktopNotification({
    title: "Silent approval",
    silent: true,
    kind: "approval",
    context: { requestId: "req-win" },
    actions: [{ type: "button", text: "Allow" }],
  });
  assert.equal(shown, true);
  assert.equal(notificationState.instances.length, 1);
  assert.match(notificationState.instances[0].options.toastXml, /<audio silent="true" \/>/);
});
