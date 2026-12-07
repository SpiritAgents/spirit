import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "vitest";

import { closeSharedDesktopServerClient } from "../../../../packages/sessions/dist/host/remote-runtime.js";
import { configureServerConnector } from "../../../../packages/sessions/dist/host/server-connector.js";
import { DesktopMessageTimeline } from "../../../../packages/sessions/dist/host/message-timeline.js";
import { DesktopRuntimeEventOrchestrator } from "../../../../packages/sessions/dist/host/runtime-event-orchestrator.js";
import { createPersistedSessionState } from "../../../../packages/sessions/dist/host/session-persistence.js";
import {
  executeDirectMediaTurn,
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
    resolveApiKeyForConfigModel: async () => "test-key",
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

test("executeDirectMediaTurn routes generate_image through Daemon provider.media.generateImage RPC", async () => {
  const harness = createDirectMediaHarness();

  await executeDirectMediaTurn(harness.ctx, {
    bundle: harness.bundle,
    toolName: "generate_image",
    prompt: "draw a square poster",
    userMessageId: 1,
    referenceImagePaths: ["/tmp/reference.png"],
    imageOptions: {
      count: 2,
      outputFormat: "png",
    },
  });

  const rpcCall = daemonCalls.find((call) => call.method === "provider.media.generateImage");
  assert.ok(rpcCall);
  assert.equal(rpcCall.params.instanceId, fixtureProviderId);
  assert.equal(rpcCall.params.model, imageRef.name);
  assert.equal(rpcCall.params.prompt, "draw a square poster");
  assert.equal(rpcCall.params.count, 2);
  assert.equal(rpcCall.params.outputFormat, "png");
  assert.deepEqual(rpcCall.params.referenceImages, [{ id: "/tmp/reference.png" }]);

  const toolMessage = harness
    .messages()
    .find((message) => message.tool?.toolName === "generate_image");
  assert.ok(toolMessage);
  assert.equal(toolMessage.tool.phase, "succeeded");
  assert.deepEqual(toolMessage.tool.imagePaths, ["generated/direct-test.png"]);
  assert.equal(harness.bundle.archiveHistory.length, 3);
  assert.equal(harness.bundle.runtime.history().length, 3);
  assert.equal(harness.bundle.runtime.history()[1].role, "assistant");
  assert.equal(harness.bundle.runtime.history()[1].toolCalls?.[0]?.name, "generate_image");
});

test("executeDirectMediaTurn routes generate_video through Daemon provider.media.generateVideo RPC", async () => {
  const videoConfig = { ...config, activeModel: videoRef };
  const harness = createDirectMediaHarness(videoConfig);

  await executeDirectMediaTurn(harness.ctx, {
    bundle: harness.bundle,
    toolName: "generate_video",
    prompt: "render a spinning cube",
    userMessageId: 1,
  });

  const rpcCall = daemonCalls.find((call) => call.method === "provider.media.generateVideo");
  assert.ok(rpcCall);
  assert.equal(rpcCall.params.instanceId, fixtureProviderId);
  assert.equal(rpcCall.params.model, videoRef.name);
  assert.equal(rpcCall.params.prompt, "render a spinning cube");

  const toolMessage = harness
    .messages()
    .find((message) => message.tool?.toolName === "generate_video");
  assert.ok(toolMessage);
  assert.equal(toolMessage.tool.phase, "succeeded");
  assert.deepEqual(toolMessage.tool.videoPaths, ["generated/direct-test.mp4"]);
});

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
