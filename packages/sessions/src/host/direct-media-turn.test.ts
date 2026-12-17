import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "vitest";

import {
  isSessionBundleBusy,
  shouldUseComposerDirectMediaTurn,
  startComposerDirectMediaTurn,
} from "./direct-media-turn.js";
import { DesktopMessageTimeline } from "./message-timeline.js";
import { closeSharedDesktopServerClient } from "./remote-runtime.js";
import { DesktopRuntimeEventOrchestrator } from "./runtime-event-orchestrator.js";
import { configureServerConnector } from "./server-connector.js";
import { createPersistedSessionState } from "./session-persistence.js";

const daemonCalls: Array<{ method: string; params: unknown }> = [];
let pendingImageGate: Promise<void> | undefined;

beforeEach(() => {
  daemonCalls.length = 0;
  pendingImageGate = undefined;
  configureServerConnector(async () => ({
    client: {
      async call(method: string, params: unknown) {
        daemonCalls.push({ method, params });
        if (method === "provider.media.generateImage") {
          if (pendingImageGate) {
            await pendingImageGate;
          }
          return {
            images: [{ asset: { id: "generated/direct-test.png", mimeType: "image/png" } }],
          };
        }
        if (method === "provider.media.generateVideo") {
          return {
            videos: [{ asset: { id: "generated/direct-test.mp4", mimeType: "video/mp4" } }],
          };
        }
        return { ok: true };
      },
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      close() {},
    } as any,
  }));
});

afterEach(async () => {
  await closeSharedDesktopServerClient();
  daemonCalls.length = 0;
  pendingImageGate = undefined;
});

const fixtureProviderId = "fixture-media";
const imageRef = { providerId: fixtureProviderId, name: "fixture-image-1" };
const videoRef = { providerId: fixtureProviderId, name: "fixture-video-1" };

const config = {
  providers: [
    {
      id: fixtureProviderId,
      extensionId: "built-in/custom",
      provider: "custom",
      config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
    },
  ],
  activeModel: imageRef,
  imageGenerationModel: imageRef,
  videoGenerationModel: videoRef,
} as any;

test("direct media accepts assigned models and resolves unassigned ones through the catalog", () => {
  assert.equal(shouldUseComposerDirectMediaTurn(config, imageRef, 0), "generate_image");
  assert.equal(shouldUseComposerDirectMediaTurn(config, videoRef, 0), "generate_video");
  assert.equal(shouldUseComposerDirectMediaTurn(config, imageRef, 1), null);

  const unassigned = { providerId: fixtureProviderId, name: "catalog-image" };
  assert.equal(shouldUseComposerDirectMediaTurn(config, unassigned, 0), null);
  assert.equal(
    shouldUseComposerDirectMediaTurn(config, unassigned, 0, {
      resolveModelCapabilities: (ref) =>
        ref.name === unassigned.name ? ["imageGeneration"] : undefined,
    }),
    "generate_image",
  );
});

function createDirectMediaHarness(harnessConfig = config) {
  let nextTimelineMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextTimelineMessageId++,
    reserveMessageId: (messageId) => {
      if (messageId >= nextTimelineMessageId) {
        nextTimelineMessageId = messageId + 1;
      }
    },
  });
  const orchestrator = new DesktopRuntimeEventOrchestrator({
    runtime: () =>
      ({
        takeCompletedTurnResult: () => undefined,
        currentPendingApproval: () => undefined,
        currentPendingQuestions: () => undefined,
        pendingAssistantText: () => "",
        history: () => [],
        isBusy: () => false,
      }) as any,
    messageTimeline: () => timeline,
    takeNextAssistantSegmentKind: () => "initial",
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    refreshArchiveFromRuntime: () => {},
    dispatchExtensionEvent: () => {},
  });

  const runtimeHistory: unknown[] = [];
  const bundle: any = {
    id: "11111111-1111-4111-8111-111111111111",
    archiveHistory: [],
    messages: [],
    messageTimeline: timeline,
    archiveSubagentSessions: [],
    persisted: createPersistedSessionState(),
    runtime: {
      history() {
        return runtimeHistory;
      },
      replaceFromArchive(archive: { llmHistory: unknown[] }) {
        runtimeHistory.length = 0;
        runtimeHistory.push(...archive.llmHistory);
      },
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
      isBusy: () => false,
    },
  };

  timeline.beginUserTurn("draw a square poster", { messageId: 1 });
  bundle.messages = timeline.toMessages();

  const ctx: any = {
    requireConfig: () => harnessConfig,
    ensureToolExecutor: async () => ({}),
    orchestrationFor: () => ({
      runtimeEvents: orchestrator,
    }),
    recordRewindCheckpoint: async () => {},
    persistSessionBundle: async () => {},
    flushDeferredRuntimeRefreshIfIdle: async () => {},
    refreshTodoSnapshotForBundle: async () => {},
    rebuildMessageTimelineFromMessages: () => {},
    requestLiveSnapshotEmit: () => {},
    notifySessionListUpdated: () => {},
  };

  return { bundle, ctx, messages: () => timeline.toMessages() };
}

test("startComposerDirectMediaTurn marks bundle busy until completion", async () => {
  const harness = createDirectMediaHarness();
  assert.equal(isSessionBundleBusy(harness.bundle), false);

  let releaseImage: (() => void) | undefined;
  pendingImageGate = new Promise<void>((resolve) => {
    releaseImage = resolve;
  });
  let markDone: (() => void) | undefined;
  const done = new Promise<void>((resolve) => {
    markDone = resolve;
  });
  harness.ctx.notifySessionListUpdated = () => {
    queueMicrotask(() => markDone?.());
  };

  await startComposerDirectMediaTurn(harness.ctx, {
    bundle: harness.bundle,
    toolName: "generate_image",
    prompt: "draw a square poster",
    userMessageId: 1,
  });
  assert.equal(isSessionBundleBusy(harness.bundle), true);
  releaseImage!();
  await done;
  assert.equal(isSessionBundleBusy(harness.bundle), false);
});
