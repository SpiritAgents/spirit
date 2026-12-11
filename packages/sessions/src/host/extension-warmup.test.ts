import assert from "node:assert/strict";
import { test } from "vitest";

import { ExtensionWarmupCoordinator, type ExtensionWarmupCallbacks } from "./extension-warmup.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function createCallbacks(
  overrides: Partial<ExtensionWarmupCallbacks> & { collectDelayMs?: number } = {},
) {
  const calls = {
    collect: 0,
    refreshList: 0,
    dispatch: 0,
    apply: 0,
    emit: 0,
  };
  const callbacks: ExtensionWarmupCallbacks = {
    async collectSystemPrompts() {
      calls.collect += 1;
      await delay(overrides.collectDelayMs ?? 0);
      return [{ extensionId: "ext-1", extensionName: "Test", content: "prompt" }];
    },
    async refreshExtensionsListFull() {
      calls.refreshList += 1;
    },
    async dispatchEvent() {
      calls.dispatch += 1;
    },
    async applyWarmupToRuntime() {
      calls.apply += 1;
    },
    emitSnapshotUpdate() {
      calls.emit += 1;
    },
    ...overrides,
  };
  return { callbacks, calls };
}

test("ExtensionWarmupCoordinator skips stale warmup after invalidate", async () => {
  const coordinator = new ExtensionWarmupCoordinator();
  let resolveCollect: (() => void) | undefined;
  const collectGate = new Promise<void>((resolve) => {
    resolveCollect = resolve;
  });
  const { callbacks, calls } = createCallbacks({
    async collectSystemPrompts() {
      calls.collect += 1;
      await collectGate;
      return [{ extensionId: "ext-1", extensionName: "Test", content: "prompt" }];
    },
  });

  coordinator.schedule({ type: "startup", workspaceRoot: "/tmp/ws" }, callbacks);
  coordinator.invalidate();
  resolveCollect!();
  await delay(20);

  assert.equal(calls.refreshList, 0);
  assert.equal(calls.dispatch, 0);
  assert.equal(calls.apply, 0);
  assert.equal(coordinator.warmupReady, false);
  assert.equal(coordinator.systemPromptsCache.length, 0);
});
