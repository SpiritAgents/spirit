import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveComposerDirectMediaTool } from "./composer-direct-media.js";

const demoProviderId = "demo-provider";
const exampleProviderId = "example";

const chatRef = { providerId: demoProviderId, name: "demo-chat-model" };
const dualMediaRef = { providerId: exampleProviderId, name: "dual-media" };

const chatModel = {
  name: "demo-chat-model",
  apiBase: "https://models.example.invalid/v1",
  capabilities: ["languageModel"] as const,
};

const dualMediaModel = {
  name: "dual-media",
  apiBase: "https://example.invalid/v1",
  capabilities: ["imageGeneration", "videoGeneration"] as const,
};

test("resolveComposerDirectMediaTool returns null when slot matches but capability missing", () => {
  assert.equal(
    resolveComposerDirectMediaTool(chatRef, {
      models: [chatModel] as any,
      imageGenerationModel: chatRef,
      videoGenerationModel: chatRef,
    }),
    null,
  );
});

test("resolveComposerDirectMediaTool routes image-only active model without slot match", () => {
  assert.equal(
    resolveComposerDirectMediaTool(
      { providerId: demoProviderId, name: "demo/image-model-2" },
      {
        models: [
          {
            name: "demo/image-model-2",
            capabilities: ["imageGeneration"],
          },
        ] as any,
        imageGenerationModel: { providerId: demoProviderId, name: "demo/image-model-1" },
      },
    ),
    "generate_image",
  );
});

test("resolveComposerDirectMediaTool prefers video when same model fills both slots", () => {
  assert.equal(
    resolveComposerDirectMediaTool(dualMediaRef, {
      models: [dualMediaModel] as any,
      imageGenerationModel: dualMediaRef,
      videoGenerationModel: dualMediaRef,
    }),
    "generate_video",
  );
});
