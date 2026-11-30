import { product } from "@spiritagent/product";
import assert from "node:assert/strict";
import { test } from "vitest";

import { DesktopAssistantMessageStateMachine } from "../../../../packages/sessions/dist/host/assistant-message-state.js";
import { DesktopMessageTimeline } from "../../../../packages/sessions/dist/host/message-timeline.js";
import { DesktopRuntimeEventOrchestrator } from "../../../../packages/sessions/dist/host/runtime-event-orchestrator.js";
import { createPersistedSessionState } from "../../../../packages/sessions/dist/host/session-persistence.js";
import {
  executeDirectMediaTurn,
  isSessionBundleBusy,
  startComposerDirectMediaTurn,
  shouldUseComposerDirectMediaTurn,
} from "../../../../packages/sessions/dist/host/direct-media-turn.js";

const openAiProviderId = "openai";

const imageRef = { providerId: openAiProviderId, name: "dall-e-3" };

const imageModel = {
  name: "dall-e-3",
  capabilities: ["imageGeneration"],
};

const config = {
  providers: [
    {
      id: openAiProviderId,
      apiBase: "https://api.openai.com/v1",
      models: [imageModel],
    },
  ],
  activeModel: imageRef,
  imageGenerationModel: imageRef,
};

test("shouldUseComposerDirectMediaTurn returns null when attachments are present", () => {
  assert.equal(shouldUseComposerDirectMediaTurn(config, imageRef, 1), null);
});

test("shouldUseComposerDirectMediaTurn accepts only image references for Muse Image editing", () => {
  const metaRef = { providerId: "meta", name: "muse-image-1.0" };
  const metaConfig = {
    providers: [
      {
        id: "meta",
        apiBase: "https://api.meta.ai/v1",
        imageApi: "meta-images",
        models: [{ name: metaRef.name, capabilities: ["imageGeneration"] }],
      },
    ],
    activeModel: metaRef,
    imageGenerationModel: metaRef,
  };
  const images = [{ kind: "image", path: "/tmp/reference.png", attachedAtUnixMs: 1 }];
  assert.equal(shouldUseComposerDirectMediaTurn(metaConfig, metaRef, images), "generate_image");
  assert.equal(
    shouldUseComposerDirectMediaTurn(metaConfig, metaRef, [
      ...images,
      { kind: "document", path: "/tmp/reference.pdf", attachedAtUnixMs: 1 },
    ]),
    null,
  );
  assert.equal(
    shouldUseComposerDirectMediaTurn(
      metaConfig,
      metaRef,
      Array.from({ length: 11 }, (_, index) => ({
        kind: "image",
        path: `/tmp/reference-${index}.png`,
        attachedAtUnixMs: 1,
      })),
    ),
    null,
  );
});

function createDirectMediaHarness(harnessConfig = config) {
  let messages = [];
  let nextMessageId = 1;
  let nextTimelineMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextTimelineMessageId++,
    reserveMessageId: (messageId) => {
      if (messageId >= nextTimelineMessageId) {
        nextTimelineMessageId = messageId + 1;
      }
    },
  });
  const assistantMessages = new DesktopAssistantMessageStateMachine({
    messages: () => messages,
    setMessages: (nextMessages) => {
      messages = nextMessages;
    },
    allocateMessageId: () => nextMessageId++,
    isRuntimeBusy: () => false,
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
    messages: () => messages,
    allocateMessageId: () => nextMessageId++,
    assistantMessages,
    messageTimeline: () => timeline,
    takeNextAssistantSegmentKind: () => "initial",
    conversationSnapshotView: {
      snapshotFromMessages: () => ({ messages: [] }),
    },
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    refreshArchiveFromRuntime: () => {},
    dispatchExtensionEvent: () => {},
  });

  const runtimeHistory = [];
  const imageRequests = [];
  const bundle = {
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
    },
    runtimeTransport: {
      async generateImage(_config, request, saveGenerated) {
        imageRequests.push(request);
        await saveGenerated({
          data: new Uint8Array([1, 2, 3]),
          mediaType: "image/png",
          prompt: request.prompt,
          model: "dall-e-3",
        });
        return {
          content: [
            { type: "text", text: "[generated image]" },
            { type: "image", path: "generated/direct-test.png" },
          ],
          summaryText: [
            "[generated image]",
            `image_ref: ${product.urlProtocol}://generated/image/direct-test.png`,
          ].join("\n"),
        };
      },
    },
  };

  timeline.beginUserTurn("draw a square poster", { messageId: 1 });
  bundle.messages = timeline.toMessages();

  const ctx = {
    requireConfig: () => harnessConfig,
    resolveApiKeyForConfigModel: async () => "test-key",
    ensureToolExecutor: async () => ({
      async saveGeneratedImage(request) {
        return {
          path: "generated/direct-test.png",
          mimeType: request.mediaType,
          markdownRef: `${product.urlProtocol}://generated/image/direct-test.png`,
        };
      },
    }),
    orchestrationFor: () => ({
      runtimeEvents: orchestrator,
      assistantMessages,
    }),
    recordRewindCheckpoint: async () => {},
    persistSessionBundle: async () => {},
    flushDeferredRuntimeRefreshIfIdle: async () => {},
    refreshTodoSnapshotForBundle: async () => {},
    rebuildMessageTimelineFromMessages: () => {},
    requestLiveSnapshotEmit: () => {},
    notifySessionListUpdated: () => {},
  };

  return { bundle, ctx, messages: () => messages, imageRequests };
}

test("executeDirectMediaTurn forwards Muse options and reference images through generate_image", async () => {
  const metaRef = { providerId: "meta", name: "muse-image-1.0" };
  const metaConfig = {
    providers: [
      {
        id: "meta",
        apiBase: "https://api.meta.ai/v1",
        imageApi: "meta-images",
        models: [{ name: metaRef.name, capabilities: ["imageGeneration"] }],
      },
    ],
    activeModel: metaRef,
    imageGenerationModel: metaRef,
  };
  const harness = createDirectMediaHarness(metaConfig);
  await executeDirectMediaTurn(harness.ctx, {
    bundle: harness.bundle,
    toolName: "generate_image",
    prompt: "edit the reference",
    userMessageId: 1,
    beforeUserCheckpoint: undefined,
    referenceImagePaths: ["/tmp/reference.png"],
    imageOptions: {
      count: 2,
      outputFormat: "png",
      reasoningStrength: "high",
      responseFormat: "b64_json",
    },
  });
  assert.deepEqual(harness.imageRequests, [
    {
      prompt: "edit the reference",
      size: "1024x1024",
      count: 2,
      outputFormat: "png",
      reasoningStrength: "high",
      responseFormat: "b64_json",
      referenceImages: [{ path: "/tmp/reference.png" }],
    },
  ]);
});

test("executeDirectMediaTurn emits succeeded generate_image tool card and archive rows", async () => {
  const harness = createDirectMediaHarness();

  await executeDirectMediaTurn(harness.ctx, {
    bundle: harness.bundle,
    toolName: "generate_image",
    prompt: "draw a square poster",
    userMessageId: 1,
    beforeUserCheckpoint: undefined,
  });

  const toolMessage = harness
    .messages()
    .find((message) => message.tool?.toolName === "generate_image");
  assert.ok(toolMessage);
  assert.equal(toolMessage.tool.phase, "succeeded");
  assert.deepEqual(toolMessage.tool.imagePaths, ["generated/direct-test.png"]);
  assert.equal(harness.bundle.archiveHistory.length, 3);
  assert.ok(
    harness.bundle.archiveHistory[2].content[0].text.includes(
      `${product.urlProtocol}://generated/image/`,
    ),
  );
  assert.equal(harness.bundle.runtime.history().length, 3);
  assert.equal(harness.bundle.runtime.history()[1].role, "assistant");
  assert.equal(harness.bundle.runtime.history()[1].toolCalls?.[0]?.name, "generate_image");
});

test("executeDirectMediaTurn passes the provider entry's declared imageApi into the generation sub-config", async () => {
  const harness = createDirectMediaHarness();
  const gatewayConfig = {
    providers: [
      {
        id: "vercel-ai-gateway",
        apiBase: "https://ai-gateway.vercel.sh/v1",
        imageApi: "vercel-gateway-images",
        videoApi: "vercel-gateway-videos",
        models: [
          {
            name: "openai/gpt-image-2.5-flare",
            capabilities: ["imageGeneration", "videoGeneration"],
          },
        ],
      },
    ],
    activeModel: { providerId: "vercel-ai-gateway", name: "openai/gpt-image-2.5-flare" },
    imageGenerationModel: { providerId: "vercel-ai-gateway", name: "openai/gpt-image-2.5-flare" },
  };
  harness.ctx.requireConfig = () => gatewayConfig;

  let seenConfig;
  harness.bundle.runtimeTransport.generateImage = async (mediaConfig, request, saveGenerated) => {
    seenConfig = mediaConfig;
    await saveGenerated({
      data: new Uint8Array([1, 2, 3]),
      mediaType: "image/png",
      prompt: request.prompt,
      model: "openai/gpt-image-2.5-flare",
    });
    return {
      content: [
        { type: "text", text: "[generated image]" },
        { type: "image", path: "generated/direct-test.png" },
      ],
      summaryText: "[generated image]",
    };
  };

  await executeDirectMediaTurn(harness.ctx, {
    bundle: harness.bundle,
    toolName: "generate_image",
    prompt: "draw a square poster",
    userMessageId: 1,
    beforeUserCheckpoint: undefined,
  });

  assert.equal(seenConfig?.imageGeneration?.imageApi, "vercel-gateway-images");
  assert.equal(seenConfig?.imageGeneration?.model, "openai/gpt-image-2.5-flare");
  assert.equal(seenConfig?.imageGeneration?.baseUrl, "https://ai-gateway.vercel.sh/v1");
});

test("executeDirectMediaTurn passes the provider entry's declared videoApi into the generation sub-config", async () => {
  const harness = createDirectMediaHarness();
  const gatewayConfig = {
    providers: [
      {
        id: "vercel-ai-gateway",
        apiBase: "https://ai-gateway.vercel.sh/v1",
        imageApi: "vercel-gateway-images",
        videoApi: "vercel-gateway-videos",
        models: [
          {
            name: "alibaba/wan-v2.5-t2v-preview",
            capabilities: ["videoGeneration"],
          },
        ],
      },
    ],
    activeModel: { providerId: "vercel-ai-gateway", name: "alibaba/wan-v2.5-t2v-preview" },
    videoGenerationModel: { providerId: "vercel-ai-gateway", name: "alibaba/wan-v2.5-t2v-preview" },
  };
  harness.ctx.requireConfig = () => gatewayConfig;

  let seenConfig;
  harness.bundle.runtimeTransport.generateVideo = async (mediaConfig, request, saveGenerated) => {
    seenConfig = mediaConfig;
    await saveGenerated({
      data: new Uint8Array([1, 2, 3]),
      mediaType: "video/mp4",
      prompt: request.prompt,
      model: "alibaba/wan-v2.5-t2v-preview",
    });
    return {
      content: [
        { type: "text", text: "[generated video]" },
        { type: "video", path: "generated/direct-test.mp4" },
      ],
      summaryText: "[generated video]",
    };
  };
  harness.ctx.ensureToolExecutor = async () => ({
    async saveGeneratedVideo(request) {
      return {
        path: "generated/direct-test.mp4",
        mimeType: request.mediaType,
        markdownRef: `${product.urlProtocol}://generated/video/direct-test.mp4`,
      };
    },
  });

  await executeDirectMediaTurn(harness.ctx, {
    bundle: harness.bundle,
    toolName: "generate_video",
    prompt: "animate the poster",
    userMessageId: 1,
    beforeUserCheckpoint: undefined,
  });

  assert.equal(seenConfig?.videoGeneration?.videoApi, "vercel-gateway-videos");
  assert.equal(seenConfig?.videoGeneration?.model, "alibaba/wan-v2.5-t2v-preview");
});

test("isSessionBundleBusy includes direct media in-flight flag", () => {
  assert.equal(isSessionBundleBusy(undefined), false);
  assert.equal(isSessionBundleBusy({ runtime: { isBusy: () => false } }), false);
  assert.equal(
    isSessionBundleBusy({ directMediaTurnInFlight: true, runtime: { isBusy: () => false } }),
    true,
  );
});

test("startComposerDirectMediaTurn shows tool card before generation completes", async () => {
  const harness = createDirectMediaHarness();
  let releaseGenerate;
  const generateGate = new Promise((resolve) => {
    releaseGenerate = resolve;
  });
  harness.bundle.runtimeTransport.generateImage = async (_config, request, saveGenerated) => {
    await generateGate;
    await saveGenerated({
      data: new Uint8Array([1, 2, 3]),
      mediaType: "image/png",
      prompt: request.prompt,
      model: "dall-e-3",
    });
    return {
      content: [
        { type: "text", text: "[generated image]" },
        { type: "image", path: "generated/direct-test.png" },
      ],
      summaryText: [
        "[generated image]",
        `image_ref: ${product.urlProtocol}://generated/image/direct-test.png`,
      ].join("\n"),
    };
  };

  await startComposerDirectMediaTurn(harness.ctx, {
    bundle: harness.bundle,
    toolName: "generate_image",
    prompt: "draw a square poster",
    userMessageId: 1,
    beforeUserCheckpoint: undefined,
  });

  assert.equal(harness.bundle.directMediaTurnInFlight, true);
  const runningTool = harness
    .messages()
    .find((message) => message.tool?.toolName === "generate_image");
  assert.ok(runningTool);
  assert.equal(runningTool.tool.phase, "running");

  releaseGenerate();
  await new Promise((resolve) => {
    const wait = () => {
      if (harness.bundle.directMediaTurnInFlight !== true) {
        resolve(undefined);
        return;
      }
      setTimeout(wait, 0);
    };
    wait();
  });

  assert.equal(harness.bundle.directMediaTurnInFlight, false);
  const finishedTool = harness
    .messages()
    .find((message) => message.tool?.toolName === "generate_image");
  assert.equal(finishedTool?.tool?.phase, "succeeded");
});
