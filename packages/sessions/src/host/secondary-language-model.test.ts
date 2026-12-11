import assert from "node:assert/strict";
import { test } from "vitest";

import {
  resolveSecondaryLanguageModelName,
  SECONDARY_LANGUAGE_MODEL_FALLBACK_PATTERNS,
} from "./secondary-language-model.js";

const primaryProviderId = "primary";
const exampleProviderId = "example";
const fallbackPatternModelName = `example/${SECONDARY_LANGUAGE_MODEL_FALLBACK_PATTERNS[0]}`;

const chatModel = {
  name: "model-standard",
  profile: { capabilities: ["languageModel"] as const },
};

const flashModel = {
  name: fallbackPatternModelName,
  profile: { capabilities: ["languageModel"] as const },
};

const imageOnlyModel = {
  name: "model-image-v1",
  profile: { capabilities: ["imageGeneration"] as const },
};

const config = {
  providers: [
    {
      id: primaryProviderId,
      extensionId: "built-in/custom",
      provider: "custom",
      config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
      models: [chatModel, imageOnlyModel],
    },
    {
      id: exampleProviderId,
      extensionId: "built-in/custom",
      provider: "custom",
      config: { protocol: "chat-completions", baseUrl: "https://example.invalid/v1" },
      models: [flashModel],
    },
  ],
  activeModel: { providerId: primaryProviderId, name: "model-standard" },
} as any;

test("resolveSecondaryLanguageModelName prefers explicit secondaryLanguageModel", () => {
  const name = resolveSecondaryLanguageModelName({
    ...config,
    secondaryLanguageModel: { providerId: exampleProviderId, name: fallbackPatternModelName },
  });

  assert.deepEqual(name, { providerId: exampleProviderId, name: fallbackPatternModelName });
});

test("resolveSecondaryLanguageModelName ignores non-language-model explicit config", () => {
  const name = resolveSecondaryLanguageModelName({
    providers: [
      {
        id: primaryProviderId,
        apiBase: "https://fixture.invalid/v1",
        models: [chatModel, imageOnlyModel],
      },
    ],
    activeModel: { providerId: primaryProviderId, name: "model-standard" },
    secondaryLanguageModel: { providerId: primaryProviderId, name: "model-image-v1" },
  } as any);

  assert.deepEqual(name, { providerId: primaryProviderId, name: "model-standard" });
});

test("resolveSecondaryLanguageModelName falls back to pattern match before activeModel", () => {
  const name = resolveSecondaryLanguageModelName(config);

  assert.deepEqual(name, { providerId: exampleProviderId, name: fallbackPatternModelName });
});
