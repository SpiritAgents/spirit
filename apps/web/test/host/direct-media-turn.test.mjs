import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "vitest";

import { closeSharedDesktopServerClient } from "../../../../packages/sessions/dist/host/remote-runtime.js";
import { configureServerConnector } from "../../../../packages/sessions/dist/host/server-connector.js";
import { DesktopMessageTimeline } from "../../../../packages/sessions/dist/host/message-timeline.js";
import { DesktopRuntimeEventOrchestrator } from "../../../../packages/sessions/dist/host/runtime-event-orchestrator.js";
import { createPersistedSessionState } from "../../../../packages/sessions/dist/host/session-persistence.js";
import {
  isSessionBundleBusy,
  startComposerDirectMediaTurn,
  shouldUseComposerDirectMediaTurn,
} from "../../../../packages/sessions/dist/host/direct-media-turn.js";

const daemonCalls = [];
let pendingImageGate;

beforeEach(() => {
  daemonCalls.length = 0;
  pendingImageGate = undefined;
  configureServerConnector(async () => ({
    client: {
      async call(method, params) {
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
    },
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
      models: [
        { name: imageRef.name, profile: { capabilities: ["imageGeneration"] } },
        { name: videoRef.name, profile: { capabilities: ["videoGeneration"] } },
      ],
    },
  ],
  activeModel: imageRef,
  imageGenerationModel: imageRef,
  videoGenerationModel: videoRef,
};

test("shouldUseComposerDirectMediaTurn routes image/video models and rejects attachments", () => {
  assert.equal(shouldUseComposerDirectMediaTurn(config, imageRef, 0), "generate_image");
  assert.equal(shouldUseComposerDirectMediaTurn(config, videoRef, 0), "generate_video");
  assert.equal(shouldUseComposerDirectMediaTurn(config, imageRef, 1), null);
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
    runtime: () => ({
      takeCompletedTurnResult: () => undefined,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
      pendingAssistantText: () => "",
      history: () => [],
      isBusy: () => false,
    }),
    messageTimeline: () => timeline,
    takeNextAssistantSegmentKind: () => "initial",
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    refreshArchiveFromRuntime: () => {},
    dispatchExtensionEvent: () => {},
  });

  const runtimeHistory = [];
  const bundle = {
    id: "11111111-1111-4111-8111-111111111111",
    archiveHistory: [],
    messages: [],
    messageTimeline: timeline,
    loopEnabled: false,
    archiveSubagentSessions: [],
    persisted: createPersistedSessionState(),
    runtime: {
      history() {
        return runtimeHistory;
      },
      replaceFromArchive(archive) {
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

  const ctx = {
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

  let releaseImage;
  pendingImageGate = new Promise((resolve) => {
    releaseImage = resolve;
  });
  let markDone;
  const done = new Promise((resolve) => {
    markDone = resolve;
  });
  harness.ctx.notifySessionListUpdated = () => {
    queueMicrotask(() => markDone());
  };

  await startComposerDirectMediaTurn(harness.ctx, {
    bundle: harness.bundle,
    toolName: "generate_image",
    prompt: "draw a square poster",
    userMessageId: 1,
  });
  assert.equal(isSessionBundleBusy(harness.bundle), true);
  releaseImage();
  await done;
  assert.equal(isSessionBundleBusy(harness.bundle), false);
});
