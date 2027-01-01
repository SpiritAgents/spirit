import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

import type { ProviderListInstancesResponse } from "@spiritagent/api/types";
import { createConfigStore } from "@spiritagent/config";
import {
  ChatSessionSchemaError,
  hydrateTimelineSnapshotFromPersistence,
  messageTimelineFromHydratedSnapshot,
} from "@spiritagent/sessions/host/chat-schema";
import { closeSharedDesktopServerClient } from "@spiritagent/sessions/host/remote-runtime";
import {
  createEmptySessionBundle,
  type SessionBundle,
} from "@spiritagent/sessions/host/session-bundle";
import { markTimelinesPersisted } from "@spiritagent/sessions/host/session-persistence";
import { loadConfig, spiritDataDir } from "@spiritagent/sessions/host/storage";

import { DesktopHostService } from "../src/host/service.js";

const daemon = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; params: any }>,
  disconnects: new Set<() => void>(),
  listeners: new Set<(...args: unknown[]) => void>(),
  failure: undefined as Error | undefined,
  archive: undefined as any,
  session: undefined as any,
  configLocked: false,
}));

function idleSnapshot() {
  return {
    pendingImagePaths: [],
    pendingMcpResources: [],
    hasPendingApproval: false,
    hasPendingManualApproval: false,
    hasPendingQuestions: false,
    childSessions: [],
    isBusy: false,
    approvalLevel: "default",
  };
}

vi.mock("@spiritagent/server/client", () => ({
  connectOrSpawnServer: async () => ({
    client: {
      async call(method: string, params: any) {
        daemon.calls.push({ method, params });
        switch (method) {
          case "server.initialize":
            return { ok: true };
          case "session.attach":
            return { session: daemon.session, snapshot: idleSnapshot() };
          case "session.setApprovalLevel":
          case "session.setComposerPredictionInterest":
          case "session.setWebToolExposure":
          case "session.pushDesktopTimeline":
          case "session.submitUserTurn":
          case "session.detach":
          case "session.replaceConfig":
          case "session.replaceFromArchive":
          case "session.discardDraft":
          case "session.updateStored":
          case "session.runSessionEnd":
          case "session.runSessionStart":
            return { ok: true };
          case "session.create":
            if (daemon.failure) throw daemon.failure;
            daemon.session = {
              sessionId: params.sessionId,
              workspaceRoot: params.workspaceRoot,
              model: "test-model",
              ...(daemon.configLocked ? { configLocked: true } : {}),
            };
            return daemon.session;
          case "session.poll":
            return { snapshot: idleSnapshot() };
          case "session.readPresentation":
            return structuredClone(daemon.archive);
          case "provider.listInstances":
            return {
              instances: [
                {
                  id: "test-provider",
                  extensionId: "built-in/custom",
                  provider: "custom",
                  enabled: true,
                  status: "ready",
                  credentialsConfigured: true,
                  configErrors: [],
                  contribution: {
                    extensionId: "built-in/custom",
                    providerId: "custom",
                    displayName: "Custom",
                    defaultDisplayName: "Custom",
                    iconMonochrome: false,
                    featured: false,
                    capabilities: ["chat"],
                    models: { catalog: false, manual: true },
                    credentialSlots: [],
                    connectForm: { fields: [] },
                    catalogTtlMs: 60_000,
                  },
                  models: [
                    {
                      name: "test-model",
                      inCatalog: false,
                      isManual: true,
                      profile: undefined,
                      profileSource: "unknown",
                    },
                  ],
                },
              ],
            } satisfies ProviderListInstancesResponse;
          default:
            throw new Error(`Unexpected RPC: ${method}`);
        }
      },
      onNotification(listener: (...args: unknown[]) => void) {
        daemon.listeners.add(listener);
        return () => daemon.listeners.delete(listener);
      },
      onDisconnect(listener: () => void) {
        daemon.disconnects.add(listener);
        return () => daemon.disconnects.delete(listener);
      },
      close() {},
    },
  }),
}));

afterEach(async () => {
  await closeSharedDesktopServerClient();
  vi.restoreAllMocks();
  daemon.calls = [];
  daemon.listeners.clear();
  daemon.disconnects.clear();
  daemon.failure = undefined;
  daemon.configLocked = false;
});

async function withHostService(
  run: (ctx: {
    service: DesktopHostService;
    bundle: ReturnType<typeof createEmptySessionBundle>;
    config: Awaited<ReturnType<typeof loadConfig>>;
  }) => Promise<void>,
) {
  const config = await loadConfig();
  config.providers = [
    {
      id: "test-provider",
      extensionId: "built-in/custom",
      provider: "custom",
      config: { protocol: "chat-completions", baseUrl: "https://models.example.invalid/v1" },
      credentials: { apiKey: { value: "test-only-key" } },
      manualModels: [
        {
          name: "test-model",
          profile: {
            effort: { values: ["low", "high"] },
          },
        },
      ],
      modelPreferences: {
        "test-model": { effort: "high" },
      },
    },
  ];
  config.activeModel = { providerId: "test-provider", name: "test-model" };
  await createConfigStore({ dataDir: spiritDataDir() }).write({ ...config });
  const service = new DesktopHostService();
  const bundle = createEmptySessionBundle(spiritDataDir());
  (service as any).state = {
    workspaceRoot: bundle.workspaceRoot,
    workspaceBinding: "project",
    config,
  };
  vi.spyOn((service as any).sessionRegistry, "activeSessionId").mockReturnValue(bundle.id);
  vi.spyOn((service as any).sessionRegistry, "getActive").mockReturnValue(bundle);
  (service as any).controllers.runtime.refreshHostMetadata = async () => {};
  (service as any).controllers.runtime.refreshTodoSnapshotForBundle = async () => {};
  daemon.archive = {
    messages: [],
    assistantAux: [],
    llmHistory: [],
    desktopMessageTimeline: [],
    presentation: { sequence: 0, entries: [] },
  };
  try {
    await run({ service, bundle, config });
  } finally {
    await bundle.runtime?.close();
    await service.shutdown();
    (service as any).controllers.extensionsMcp.extensionStateStore.dispose();
  }
}

test("remote control snapshots refresh the shared config before publishing", async () => {
  await withHostService(async ({ service, config }) => {
    config.webHost.hasCompletedPairing = true;
    await createConfigStore({ dataDir: spiritDataDir() }).updateSection(
      "webHost",
      (value) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {}),
      (current) => ({ ...current, hasCompletedPairing: true }),
    );
    const emit = vi.fn();
    (service as any).controllers.runtime.emitLiveSnapshotUpdate = emit;

    await service.refreshRemoteControlConfig();

    assert.equal((service as any).state.config.webHost.hasCompletedPairing, true);
    assert.equal(emit.mock.calls.length, 1);
  });
});

test("runtime refresh failures log the original error and context while preserving the UI error", async () => {
  await withHostService(async ({ service, bundle }) => {
    const error = new Error("Runtime initialization failed.");
    daemon.failure = error;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await (service as any).controllers.runtime.refreshRuntimeForBundle(bundle);

    assert.equal(log.mock.calls.length, 1);
    const [label, details] = log.mock.calls[0] as [string, any];
    assert.equal(label, "[desktop-host] runtime refresh failed");
    assert.equal(details.bundleId, bundle.id);
    assert.equal(details.workspaceRoot, bundle.workspaceRoot);
    assert.equal(details.inferencePreferenceOnly, false);
    assert.equal(details.error, error);
    assert.ok(details.error.stack.includes(error.message));
    assert.equal(JSON.stringify(details).includes("test-only-key"), false);
    assert.equal((service as any).lastRuntimeError, error.message);
    assert.equal((service as any).activeApiKeyConfigured, false);
    assert.equal(bundle.runtime, undefined);
  });
});

function timelineWithUser(text: string) {
  return [
    {
      turnId: 1,
      createdOrder: 0,
      userRow: {
        rowId: "user-1",
        messageId: 1,
        turnId: 1,
        kind: "user" as const,
        createdOrder: 0,
        content: text,
        pending: false,
      },
      segments: [],
    },
  ];
}

function setLocalTimeline(bundle: SessionBundle, text: string) {
  bundle.messageTimeline = messageTimelineFromHydratedSnapshot(
    hydrateTimelineSnapshotFromPersistence(timelineWithUser(text)),
  );
  bundle.messages = bundle.messageTimeline.toDetachedMessages();
  bundle.messageIdCounter = 2;
}

test("rewind isolates editable messages and reserves their IDs for subsequent turns", async () => {
  await withHostService(async ({ service, bundle }) => {
    const { runtime } = service["controllers"];
    await runtime.refreshRuntimeForBundle(bundle);
    assert.ok(bundle.runtime);
    const turns = timelineWithUser("Keep");
    turns[0]!.userRow.messageId = 37;
    runtime.applyRewindResult(bundle, {
      desktopMessageTimeline: turns,
      desktopMessageTimelineRevision: 3,
      presentationSequence: 4,
      rewindableMessageIds: [37],
      todos: [],
      restored: 0,
      skipped: 0,
      warnings: [],
    });
    assert.equal(bundle.runtime.appliedRewindRevision, 3);
    assert.equal(bundle.runtime.presentationSequence(), 4);
    assert.equal(bundle.persisted.presentationSequence, 4);
    bundle.messages[0]!.content = "Edited";
    assert.equal(bundle.messageTimeline.toMessages()[0]?.content, "Keep");
    assert.equal(turns[0]?.userRow.content, "Keep");
    assert.equal(bundle.messageIdCounter, 38);
    assert.equal(bundle.messageTimeline.beginUserTurn("Next").id, 38);
    assert.deepEqual([...bundle.rewindableMessageIds], [37]);
  });
});

test("a fresh empty daemon timeline initializes the runtime and permits the first user turn", async () => {
  await withHostService(async ({ service, bundle, config }) => {
    await (service as any).controllers.runtime.refreshRuntimeForBundle(bundle);

    assert.equal((service as any).lastRuntimeError, "");
    assert.ok(bundle.runtime);
    assert.equal((service as any).requireRuntime(), bundle.runtime);
    assert.equal((service as any).activeApiKeyConfigured, true);
    assert.equal(config.providers[0]?.modelPreferences?.["test-model"]?.effort, "high");
    assert.deepEqual(bundle.messageTimeline.toMessages(), []);
    await bundle.runtime.startUserTurnStreaming("First request.");
    const submitted = daemon.calls.find((call) => call.method === "session.submitUserTurn");
    assert.equal(submitted?.params.text, "First request.");
    assert.equal(submitted?.params.sessionId, bundle.id);
    const created = daemon.calls.find((call) => call.method === "session.create");
    assert.equal(created?.params.sessionId, bundle.id);
    assert.equal(bundle.storedInDaemon, true);
  });
});

test("runtime replacement restores prediction interest until the last composer closes", async () => {
  await withHostService(async ({ service, bundle }) => {
    vi.spyOn((service as any).sessionRegistry, "get").mockReturnValue(bundle);
    const refresh = () => (service as any).controllers.runtime.refreshRuntimeForBundle(bundle);
    const subscribe = (consumerId: string, active: boolean) =>
      service.setComposerPredictionInterest({ sessionId: bundle.id, consumerId, active });
    const interests = () =>
      daemon.calls
        .filter((call) => call.method === "session.setComposerPredictionInterest")
        .map((call) => call.params.active);

    await subscribe("pane", true);
    await refresh();
    assert.deepEqual(interests(), [true]);
    await subscribe("window", true);
    const previous = bundle.runtime;
    daemon.calls = [];
    await refresh();
    assert.ok(bundle.runtime && bundle.runtime !== previous);
    assert.deepEqual(interests(), [true]);
    await subscribe("window", false);
    assert.equal(interests().at(-1), true);
    await subscribe("pane", false);
    assert.equal(interests().at(-1), false);
  });
});

test("a refresh refused by the daemon is applied when the background run is released", async () => {
  await withHostService(async ({ service, bundle }) => {
    const { runtime } = (service as any).controllers;
    daemon.configLocked = true;
    await runtime.refreshRuntimeForBundle(bundle, { refreshDaemonConfig: true });
    assert.deepEqual(bundle.deferredRuntimeRefreshWhileBusy, {
      kind: "full",
      refreshDaemonConfig: true,
      refusedByDaemon: true,
    });

    daemon.configLocked = false;
    vi.spyOn((service as any).sessionRegistry, "all").mockReturnValue([bundle]);
    (service as any).initialized = true;
    (service as any).controllers.gitWorkspace.handleBackgroundSessionChange({
      sessionId: bundle.id,
      running: false,
    });
    await vi.waitFor(() => assert.equal(bundle.deferredRuntimeRefreshWhileBusy, undefined));
    assert.ok(daemon.calls.some((call) => call.method === "session.replaceConfig"));
  });
});

test("an inactive pane refreshes its cached conversation when a prediction arrives or clears", async () => {
  await withHostService(async ({ service, bundle }) => {
    const { runtime, sessions } = (service as any).controllers;
    await runtime.refreshRuntimeForBundle(bundle);
    assert.ok(bundle.runtime);
    const active = createEmptySessionBundle(bundle.workspaceRoot);
    vi.spyOn((service as any).sessionRegistry, "get").mockReturnValue(bundle);
    const pane = () => sessions.buildPaneSessionsSnapshot(active, [bundle.id])[bundle.id];
    const initial = pane();
    assert.equal(pane(), initial);
    const prediction = { sourceTurnId: "turn", suggestion: "Continue" };
    bundle.runtime.composerPrediction = prediction;
    assert.deepEqual(pane().conversation.composerPrediction, prediction);
    bundle.runtime.composerPrediction = undefined;
    assert.equal(pane().conversation.composerPrediction, undefined);
  });
});

test("disconnect reattaches a busy pane, restores the authoritative view and accepts another turn", async () => {
  await withHostService(async ({ service, bundle }) => {
    const host = service as any;
    vi.spyOn(host.sessionRegistry, "get").mockReturnValue(bundle);
    host.controllers.runtime.emitLiveSnapshotUpdate = () => {};
    await host.controllers.runtime.refreshRuntimeForBundle(bundle);
    const previous = bundle.runtime!;
    await previous.startUserTurnStreaming("First");
    daemon.archive.desktopMessageTimeline = timelineWithUser("Offline question");
    for (const disconnect of daemon.disconnects) disconnect();
    await vi.waitFor(() => {
      assert.ok(bundle.runtime && bundle.runtime !== previous);
      assert.equal(bundle.messageTimeline.toMessages()[0]?.content, "Offline question");
    });
    await bundle.runtime!.startUserTurnStreaming("Second");
    assert.deepEqual(
      daemon.calls.filter((c) => c.method === "session.submitUserTurn").map((c) => c.params.text),
      ["First", "Second"],
    );
  });
});

test("disconnect during abort still reattaches the session after the mutation fails", async () => {
  await withHostService(async ({ service, bundle }) => {
    const host = service as any;
    vi.spyOn(host.sessionRegistry, "get").mockReturnValue(bundle);
    host.controllers.runtime.emitLiveSnapshotUpdate = () => {};
    await host.controllers.runtime.refreshRuntimeForBundle(bundle);
    const previous = bundle.runtime!;
    await previous.startUserTurnStreaming("First");
    const error = new Error("Disconnected during abort");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(previous, "clientCall").mockRejectedValueOnce(error);

    previous.abort();
    for (const disconnect of daemon.disconnects) disconnect();

    await vi.waitFor(() => assert.ok(bundle.runtime && bundle.runtime !== previous));
    assert.ok(warn.mock.calls.some((args) => args.includes(error)));
    await bundle.runtime!.startUserTurnStreaming("After reconnect");
    assert.equal(daemon.calls.at(-1)?.params.text, "After reconnect");
  });
});

test.each([
  { sequence: 4, entries: [], pushes: [] },
  {
    sequence: 5,
    entries: [{ sequence: 5, kind: "runtime", event: { kind: "remove-pending-assistant" } }],
    pushes: [5],
  },
])(
  "a matching timeline revision only acknowledges new journal entries at sequence $sequence",
  async ({ sequence, entries, pushes }) => {
    await withHostService(async ({ service, bundle }) => {
      setLocalTimeline(bundle, "Stored request.");
      bundle.initialTimelineRevision = 2;
      markTimelinesPersisted(bundle);
      daemon.archive = {
        desktopMessageTimelineRevision: 2,
        desktopPresentationSequence: 4,
        presentation: { sequence, entries },
      };

      await (service as any).controllers.runtime.refreshRuntimeForBundle(bundle);
      assert.ok(bundle.runtime);
      await bundle.runtime.timelinePushesSettled();

      assert.equal(
        daemon.calls.find((c) => c.method === "session.readPresentation")?.params.revision,
        2,
      );
      assert.equal(bundle.messages[0]?.content, "Stored request.");
      assert.deepEqual(
        daemon.calls
          .filter((c) => c.method === "session.pushDesktopTimeline")
          .map((c) => c.params.presentationSequence),
        pushes,
      );
    });
  },
);

test("an empty authoritative baseline clears stale local rows before replaying offline entries", async () => {
  await withHostService(async ({ service, bundle }) => {
    setLocalTimeline(bundle, "Stale local message.");
    daemon.archive.presentation = {
      sequence: 4,
      entries: [
        { sequence: 1, kind: "user", text: "Offline request." },
        { sequence: 2, kind: "runtime", event: { kind: "begin-assistant-response" } },
        {
          sequence: 3,
          kind: "runtime",
          event: { kind: "assistant-chunk", text: "Offline response." },
        },
        { sequence: 4, kind: "runtime", event: { kind: "assistant-response-completed" } },
      ],
    };

    await (service as any).controllers.runtime.refreshRuntimeForBundle(bundle);

    assert.equal((service as any).lastRuntimeError, "");
    assert.ok(bundle.runtime);
    assert.deepEqual(
      bundle.messageTimeline.toMessages().map((message) => message.content),
      ["Offline request.", "Offline response."],
    );
    assert.equal(
      [...daemon.calls].reverse().find((call) => call.method === "session.pushDesktopTimeline")
        ?.params.presentationSequence,
      4,
    );
  });
});

test("an empty reset baseline clears the prior conversation and resets message numbering", async () => {
  await withHostService(async ({ service, bundle }) => {
    setLocalTimeline(bundle, "Prior conversation.");

    await (service as any).controllers.runtime.refreshRuntimeForBundle(bundle);

    assert.equal((service as any).lastRuntimeError, "");
    assert.ok(bundle.runtime);
    assert.deepEqual(bundle.messages, []);
    assert.deepEqual(bundle.messageTimeline.snapshot(), []);
    assert.equal(bundle.messageIdCounter, 1);
  });
});

test("invalid non-empty daemon timelines remain errors and detach the failed runtime", async () => {
  await withHostService(async ({ service, bundle }) => {
    daemon.archive.desktopMessageTimeline = timelineWithUser("");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await (service as any).controllers.runtime.refreshRuntimeForBundle(bundle);

    assert.match((service as any).lastRuntimeError, /user rows require content/);
    assert.equal(log.mock.calls.length, 1);
    assert.ok((log.mock.calls[0]?.[1] as any)?.error instanceof ChatSessionSchemaError);
    assert.equal(bundle.runtime, undefined);
    // Only the host-level provider and workspace notification listeners remain attached until service shutdown.
    assert.equal(daemon.listeners.size, 2);
    assert.equal(daemon.calls.filter((call) => call.method === "session.detach").length, 1);
    await service.shutdown();
    assert.equal(daemon.listeners.size, 0);
  });
});
