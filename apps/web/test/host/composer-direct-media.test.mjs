import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveComposerDirectMediaTool } from "../../../../packages/sessions/dist/lib/composer-direct-media.js";

const openAiProviderId = "openai";
const exampleProviderId = "example";

const chatRef = { providerId: openAiProviderId, name: "gpt-4o-mini" };
const dualMediaRef = { providerId: exampleProviderId, name: "dual-media" };

const chatModel = {
  name: "gpt-4o-mini",
  apiBase: "https://api.openai.com/v1",
  capabilities: ["languageModel"],
};

const dualMediaModel = {
  name: "dual-media",
  apiBase: "https://example.invalid/v1",
  capabilities: ["imageGeneration", "videoGeneration"],
};

test("resolveComposerDirectMediaTool returns null when slot matches but capability missing", () => {
  assert.equal(
    resolveComposerDirectMediaTool(chatRef, {
      models: [chatModel],
      imageGenerationModel: chatRef,
      videoGenerationModel: chatRef,
    }),
    null,
  );
});

test("resolveComposerDirectMediaTool routes image-only active model without slot match", () => {
  assert.equal(
    resolveComposerDirectMediaTool(
      { providerId: openAiProviderId, name: "openai/gpt-image-2" },
      {
        models: [
          {
            name: "openai/gpt-image-2",
            capabilities: ["imageGeneration"],
          },
        ],
        imageGenerationModel: { providerId: openAiProviderId, name: "openai/gpt-image-1" },
      },
    ),
    "generate_image",
  );
});

test("resolveComposerDirectMediaTool prefers video when same model fills both slots", () => {
  assert.equal(
    resolveComposerDirectMediaTool(dualMediaRef, {
      models: [dualMediaModel],
      imageGenerationModel: dualMediaRef,
      videoGenerationModel: dualMediaRef,
    }),
    "generate_video",
  );
});
