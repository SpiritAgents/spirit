import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveSecondaryLanguageModelName } from "../../../../packages/sessions/dist/host/secondary-language-model.js";

const openAiProviderId = "openai";
const exampleProviderId = "example";

const chatModel = {
  name: "gpt-4o-mini",
  profile: { capabilities: ["languageModel"] },
};

const flashModel = {
  name: "deepseek/deepseek-v4-flash",
  profile: { capabilities: ["languageModel"] },
};

const imageOnlyModel = {
  name: "dall-e-3",
  profile: { capabilities: ["imageGeneration"] },
};

const config = {
  providers: [
    {
      id: openAiProviderId,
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
  activeModel: { providerId: openAiProviderId, name: "gpt-4o-mini" },
};

test("resolveSecondaryLanguageModelName prefers explicit secondaryLanguageModel", () => {
  const name = resolveSecondaryLanguageModelName({
    ...config,
    secondaryLanguageModel: { providerId: exampleProviderId, name: "deepseek/deepseek-v4-flash" },
  });

  assert.deepEqual(name, { providerId: exampleProviderId, name: "deepseek/deepseek-v4-flash" });
});

test("resolveSecondaryLanguageModelName ignores non-language-model explicit config", () => {
  const name = resolveSecondaryLanguageModelName({
    providers: [
      {
        id: openAiProviderId,
        apiBase: "https://api.openai.com/v1",
        models: [chatModel, imageOnlyModel],
      },
    ],
    activeModel: { providerId: openAiProviderId, name: "gpt-4o-mini" },
    secondaryLanguageModel: { providerId: openAiProviderId, name: "dall-e-3" },
  });

  assert.deepEqual(name, { providerId: openAiProviderId, name: "gpt-4o-mini" });
});

test("resolveSecondaryLanguageModelName falls back to pattern match before activeModel", () => {
  const name = resolveSecondaryLanguageModelName(config);

  assert.deepEqual(name, { providerId: exampleProviderId, name: "deepseek/deepseek-v4-flash" });
});
