import assert from "node:assert/strict";
import { test } from "vitest";

import {
  normalizeGeneratedSessionTitle,
  resolveSecondaryLanguageModelRef,
  resolveSessionTitleModelRef,
  SESSION_TITLE_MAX_LENGTH,
  type SessionTitleModelConfig,
} from "./session-title.js";

const mainProviderId = "main";
const helperProviderId = "helper";

const config: SessionTitleModelConfig = {
  providers: [
    {
      id: mainProviderId,
      extensionId: "built-in/demo-main",
      provider: "demo-main",
      config: {},
      models: [
        {
          name: "vision-model",
          profile: { capabilities: ["languageModel", "image"] },
        },
        {
          name: "image-gen-model",
          profile: { capabilities: ["imageGeneration"] },
        },
      ],
    },
    {
      id: helperProviderId,
      extensionId: "built-in/demo-helper",
      provider: "demo-helper",
      config: {},
      models: [
        {
          name: "fast-text-model",
          profile: { capabilities: ["languageModel"] },
        },
      ],
    },
  ],
  activeModel: { providerId: mainProviderId, name: "vision-model" },
  secondaryLanguageModel: { providerId: helperProviderId, name: "fast-text-model" },
};

test("normalizeGeneratedSessionTitle preserves an emoji at the truncation boundary", () => {
  const title = `${"x".repeat(SESSION_TITLE_MAX_LENGTH - 1)}😀`;
  assert.equal(normalizeGeneratedSessionTitle(title, "seed title"), title);
  assert.equal(normalizeGeneratedSessionTitle(`${title}x`, "seed title"), `${title}…`);
});

test("resolveSessionTitleModelRef prefers vision-capable active model when secondary lacks image", () => {
  const ref = resolveSessionTitleModelRef(config, { needsImage: true });
  assert.deepEqual(ref, { providerId: mainProviderId, name: "vision-model" });
});

test("resolveSessionTitleModelRef keeps secondary when no media is required", () => {
  const ref = resolveSecondaryLanguageModelRef(config);
  assert.deepEqual(ref, { providerId: helperProviderId, name: "fast-text-model" });
  assert.deepEqual(resolveSessionTitleModelRef(config), ref);
});
