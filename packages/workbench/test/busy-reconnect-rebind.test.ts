import assert from "node:assert/strict";
import { afterEach, test } from "vitest";

import { deferRuntimeRefreshWhileBusy } from "@spiritagent/sessions/host/session-bundle";

import { startDaemonHost, type DaemonHostHarness } from "./daemon-host-harness.js";

let host: DaemonHostHarness | undefined;
afterEach(async () => {
  await host?.close();
  host = undefined;
});

function deferredPromise<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("reconnecting a provider endpoint while busy leaves the active turn intact and rebinds the next turn", async () => {
  const turn1Entered = deferredPromise<void>();
  const releaseTurn1 = deferredPromise<void>();

  host = await startDaemonHost({
    model: async (_request, index) => {
      if (index === 0) {
        turn1Entered.resolve();
        await releaseTurn1.promise;
        return { text: "reply-from-endpoint-1" };
      }
      return { text: "reply-from-endpoint-2" };
    },
  });

  const sessionId = host.snapshot.activeSession!.sessionId;
  const submitPromise = host.service.submitUserTurn({ text: "Turn 1 on endpoint 1" });
  await turn1Entered.promise;

  // Confirm turn 1 hit endpoint-1 and is still in flight.
  assert.equal(host.modelRequestUrls.length, 1);
  assert.match(host.modelRequestUrls[0]!, /^https:\/\/fixture\.invalid\/v1\//);
  assert.equal(host.bundle(sessionId).runtime?.isBusy(), true);

  const rpcBeforeReconnect = host.rpcCalls.length;
  await host.service.providerConnect({
    extensionId: "built-in/custom",
    providerId: "custom",
    instanceId: "fixture",
    config: { protocol: "chat-completions", baseUrl: "https://endpoint-2.invalid/v1" },
    manualModels: [{ name: "fixture-model" }],
    skipTestConnection: true,
    primeCatalog: false,
  });

  // While busy, daemon must NOT receive session.replaceConfig (which would abort turn 1).
  assert.deepEqual(host.rpc("session.replaceConfig", rpcBeforeReconnect), []);
  assert.deepEqual(host.bundle(sessionId).deferredRuntimeRefreshWhileBusy, {
    kind: "full",
    refreshDaemonConfig: true,
  });

  // Release turn 1 and let the session settle to idle.
  releaseTurn1.resolve();
  await submitPromise;
  await host.settle(sessionId);

  // Active turn 1 must have completed cleanly with its endpoint-1 response.
  assert.deepEqual(
    host.bundle(sessionId).messages.map((message: any) => [message.role, message.content]),
    [
      ["user", "Turn 1 on endpoint 1"],
      ["assistant", "reply-from-endpoint-1"],
    ],
  );

  // Settling should have flushed the deferred rebind once for this session.
  const replaceCalls = host.rpc("session.replaceConfig", rpcBeforeReconnect);
  assert.equal(replaceCalls.length, 1);
  assert.equal(replaceCalls[0]?.params.sessionId, sessionId);
  assert.equal(host.bundle(sessionId).deferredRuntimeRefreshWhileBusy, undefined);

  // Turn 2 must use the rebound endpoint-2.
  await host.turn("Turn 2 on endpoint 2");
  assert.equal(host.modelRequestUrls.length, 2);
  assert.match(host.modelRequestUrls[1]!, /^https:\/\/endpoint-2\.invalid\/v1\//);
  assert.deepEqual(
    host.bundle(sessionId).messages.map((message: any) => [message.role, message.content]),
    [
      ["user", "Turn 1 on endpoint 1"],
      ["assistant", "reply-from-endpoint-1"],
      ["user", "Turn 2 on endpoint 2"],
      ["assistant", "reply-from-endpoint-2"],
    ],
  );
});

test("consecutive deferred edits while busy preserve rebind intent while ordinary refreshes skip replaceConfig", async () => {
  const turn1Entered = deferredPromise<void>();
  const releaseTurn1 = deferredPromise<void>();

  host = await startDaemonHost({
    model: async (_request, index) => {
      if (index === 0) {
        turn1Entered.resolve();
        await releaseTurn1.promise;
        return { text: "turn-1-ok" };
      }
      return { text: "turn-2-ok" };
    },
  });

  const sessionId = host.snapshot.activeSession!.sessionId;

  // 1) Ordinary deferred refresh without provider rebind must NOT call session.replaceConfig.
  const rpcBeforeOrdinary = host.rpcCalls.length;
  deferRuntimeRefreshWhileBusy(host.bundle(sessionId));
  await (host.service as any).controllers.runtime.flushDeferredRuntimeRefreshIfIdle(
    host.bundle(sessionId),
  );
  assert.deepEqual(host.rpc("session.replaceConfig", rpcBeforeOrdinary), []);
  assert.equal(host.bundle(sessionId).deferredRuntimeRefreshWhileBusy, undefined);

  // 2) Busy turn + consecutive reconnect -> ordinary deferred refresh -> model knob update -> reconnect.
  const submitPromise = host.service.submitUserTurn({ text: "Busy turn" });
  await turn1Entered.promise;

  const rpcBeforeEdits = host.rpcCalls.length;
  await host.service.providerConnect({
    extensionId: "built-in/custom",
    providerId: "custom",
    instanceId: "fixture",
    config: { protocol: "chat-completions", baseUrl: "https://endpoint-mid.invalid/v1" },
    manualModels: [{ name: "fixture-model" }],
    skipTestConnection: true,
    primeCatalog: false,
  });
  // Simulate an unrelated ordinary deferred refresh (e.g. extension warmup / dream finish).
  deferRuntimeRefreshWhileBusy(host.bundle(sessionId));
  // Simulate a subsequent inference-preference edit while still busy.
  await host.service.providerModelsUpdatePreferences({
    instanceId: "fixture",
    modelName: "fixture-model",
    patch: { effort: "high" },
  });
  // Final endpoint update while still busy.
  await host.service.providerConnect({
    extensionId: "built-in/custom",
    providerId: "custom",
    instanceId: "fixture",
    config: { protocol: "chat-completions", baseUrl: "https://endpoint-final.invalid/v1" },
    manualModels: [{ name: "fixture-model" }],
    skipTestConnection: true,
    primeCatalog: false,
  });

  assert.deepEqual(host.rpc("session.replaceConfig", rpcBeforeEdits), []);
  assert.deepEqual(host.bundle(sessionId).deferredRuntimeRefreshWhileBusy, {
    kind: "full",
    refreshDaemonConfig: true,
  });

  releaseTurn1.resolve();
  await submitPromise;
  await host.settle(sessionId);

  assert.deepEqual(
    host.bundle(sessionId).messages.map((message: any) => [message.role, message.content]),
    [
      ["user", "Busy turn"],
      ["assistant", "turn-1-ok"],
    ],
  );

  const replaceCalls = host.rpc("session.replaceConfig", rpcBeforeEdits);
  assert.equal(replaceCalls.length, 1);
  assert.equal(replaceCalls[0]?.params.sessionId, sessionId);

  await host.turn("After consecutive edits");
  assert.equal(host.modelRequestUrls.length, 2);
  assert.match(host.modelRequestUrls[1]!, /^https:\/\/endpoint-final\.invalid\/v1\//);
});

test("switching sessions before busy recovery does not refresh the other session and still rebinds the original", async () => {
  const turn1Entered = deferredPromise<void>();
  const releaseTurn1 = deferredPromise<void>();

  host = await startDaemonHost({
    model: async (_request, index) => {
      if (index === 0) {
        turn1Entered.resolve();
        await releaseTurn1.promise;
        return { text: "session-a-turn-1" };
      }
      return { text: "session-a-turn-2" };
    },
  });

  const sessionA = host.snapshot.activeSession!.sessionId;
  const { sessionId: sessionB } = await host.service.beginSplitPaneSession({ paneId: "pane-b" });
  // Ensure sessionB is initialized once and idle, then return focus to sessionA.
  await host.service.focusPaneSession({ sessionId: sessionB });
  await host.service.focusPaneSession({ sessionId: sessionA });

  const submitPromise = host.service.submitUserTurn({ text: "Session A busy turn" });
  await turn1Entered.promise;

  const rpcBeforeReconnect = host.rpcCalls.length;
  await host.service.providerConnect({
    extensionId: "built-in/custom",
    providerId: "custom",
    instanceId: "fixture",
    config: { protocol: "chat-completions", baseUrl: "https://endpoint-rebound.invalid/v1" },
    manualModels: [{ name: "fixture-model" }],
    skipTestConnection: true,
    primeCatalog: false,
  });

  // Only sessionA should hold the deferred rebind intent.
  assert.deepEqual(host.bundle(sessionA).deferredRuntimeRefreshWhileBusy, {
    kind: "full",
    refreshDaemonConfig: true,
  });
  assert.equal(host.bundle(sessionB).deferredRuntimeRefreshWhileBusy, undefined);

  // Switch active focus to idle sessionB before sessionA recovers.
  const rpcBeforeSwitchToB = host.rpcCalls.length;
  await host.service.focusPaneSession({ sessionId: sessionB });
  await (host.service as any).controllers.runtime.flushDeferredRuntimeRefreshIfIdle(
    host.bundle(sessionB),
  );

  // Switching to sessionB must NOT trigger replaceConfig on sessionB or consume sessionA's intent.
  assert.deepEqual(
    host
      .rpc("session.replaceConfig", rpcBeforeSwitchToB)
      .filter((call) => call.params.sessionId === sessionB),
    [],
  );
  assert.deepEqual(host.bundle(sessionA).deferredRuntimeRefreshWhileBusy, {
    kind: "full",
    refreshDaemonConfig: true,
  });

  // Complete sessionA's turn in the background while sessionB is still focused.
  releaseTurn1.resolve();
  await submitPromise;
  await host.settle(sessionA);

  assert.deepEqual(
    host.bundle(sessionA).messages.map((message: any) => [message.role, message.content]),
    [
      ["user", "Session A busy turn"],
      ["assistant", "session-a-turn-1"],
    ],
  );

  // Only sessionA should have called session.replaceConfig; sessionB was never erroneously refreshed.
  const replaceCalls = host.rpc("session.replaceConfig", rpcBeforeReconnect);
  assert.deepEqual(
    replaceCalls.map((call) => call.params.sessionId),
    [sessionA],
  );
  assert.equal(host.bundle(sessionA).deferredRuntimeRefreshWhileBusy, undefined);

  // Focus back to sessionA and verify turn 2 uses the new endpoint.
  await host.service.focusPaneSession({ sessionId: sessionA });
  await host.turn("Session A turn 2", sessionA);
  assert.equal(host.modelRequestUrls.length, 2);
  assert.match(host.modelRequestUrls[1]!, /^https:\/\/endpoint-rebound\.invalid\/v1\//);
});

test("reconnecting while a background session is busy marks that session for deferred rebind without aborting it", async () => {
  const turn1Entered = deferredPromise<void>();
  const releaseTurn1 = deferredPromise<void>();

  host = await startDaemonHost({
    model: async (_request, index) => {
      if (index === 0) {
        turn1Entered.resolve();
        await releaseTurn1.promise;
        return { text: "bg-turn-1" };
      }
      return { text: "bg-turn-2" };
    },
  });

  const sessionA = host.snapshot.activeSession!.sessionId;
  const { sessionId: sessionB } = await host.service.beginSplitPaneSession({ paneId: "pane-bg" });

  // Start a busy turn on sessionA, then switch focus to idle sessionB BEFORE reconnecting.
  const submitPromise = host.service.submitUserTurn({ text: "Background busy turn" });
  await turn1Entered.promise;
  await host.service.focusPaneSession({ sessionId: sessionB });

  const rpcBeforeReconnect = host.rpcCalls.length;
  await host.service.providerConnect({
    extensionId: "built-in/custom",
    providerId: "custom",
    instanceId: "fixture",
    config: { protocol: "chat-completions", baseUrl: "https://endpoint-bg.invalid/v1" },
    manualModels: [{ name: "fixture-model" }],
    skipTestConnection: true,
    primeCatalog: false,
  });

  // Busy background sessionA MUST be marked for deferred rebind and NOT aborted.
  assert.deepEqual(host.bundle(sessionA).deferredRuntimeRefreshWhileBusy, {
    kind: "full",
    refreshDaemonConfig: true,
  });
  assert.deepEqual(
    host
      .rpc("session.replaceConfig", rpcBeforeReconnect)
      .filter((call) => call.params.sessionId === sessionA),
    [],
  );

  // Release sessionA's turn and settle it in the background.
  releaseTurn1.resolve();
  await submitPromise;
  await host.settle(sessionA);

  assert.deepEqual(
    host.bundle(sessionA).messages.map((message: any) => [message.role, message.content]),
    [
      ["user", "Background busy turn"],
      ["assistant", "bg-turn-1"],
    ],
  );
  assert.equal(host.bundle(sessionA).deferredRuntimeRefreshWhileBusy, undefined);

  // Focus back to sessionA and verify its next turn uses the rebound endpoint.
  await host.service.focusPaneSession({ sessionId: sessionA });
  await host.turn("After background reconnect", sessionA);
  assert.equal(host.modelRequestUrls.length, 2);
  assert.match(host.modelRequestUrls[1]!, /^https:\/\/endpoint-bg\.invalid\/v1\//);
});

test("non-transport refreshRuntime while busy after reconnect defers instead of aborting the active turn", async () => {
  const turn1Entered = deferredPromise<void>();
  const releaseTurn1 = deferredPromise<void>();

  host = await startDaemonHost({
    model: async (_request, index) => {
      if (index === 0) {
        turn1Entered.resolve();
        await releaseTurn1.promise;
        return { text: "unaborted-turn-1" };
      }
      return { text: "rebound-turn-2" };
    },
  });

  const sessionId = host.snapshot.activeSession!.sessionId;
  const submitPromise = host.service.submitUserTurn({ text: "Turn 1" });
  await turn1Entered.promise;

  const rpcBeforeReconnect = host.rpcCalls.length;
  await host.service.providerConnect({
    extensionId: "built-in/custom",
    providerId: "custom",
    instanceId: "fixture",
    config: { protocol: "chat-completions", baseUrl: "https://endpoint-safe.invalid/v1" },
    manualModels: [{ name: "fixture-model" }],
    skipTestConnection: true,
    primeCatalog: false,
  });

  // Trigger a plain refreshRuntime() (e.g. non-transport setting toggle) while still busy.
  await (host.service as any).controllers.runtime.refreshRuntime();
  assert.deepEqual(host.rpc("session.replaceConfig", rpcBeforeReconnect), []);
  assert.deepEqual(host.bundle(sessionId).deferredRuntimeRefreshWhileBusy, {
    kind: "full",
    refreshDaemonConfig: true,
  });

  releaseTurn1.resolve();
  await submitPromise;
  await host.settle(sessionId);

  assert.deepEqual(
    host.bundle(sessionId).messages.map((message: any) => [message.role, message.content]),
    [
      ["user", "Turn 1"],
      ["assistant", "unaborted-turn-1"],
    ],
  );
  await host.turn("Turn 2");
  assert.equal(host.modelRequestUrls.length, 2);
  assert.match(host.modelRequestUrls[1]!, /^https:\/\/endpoint-safe\.invalid\/v1\//);
});
