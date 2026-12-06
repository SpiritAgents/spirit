import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildSessionTitlePrompt,
  deriveSessionTitleFallbackSeed,
  normalizeGeneratedSessionTitle,
  resolveSecondaryLanguageModelRef,
  resolveSessionTitleModelRef,
  SESSION_TITLE_FALLBACK_SEED,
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

test("buildSessionTitlePrompt includes user message and language rule", () => {
  const prompt = buildSessionTitlePrompt("Help me build a Desktop session title feature");
  assert.match(prompt, /same language as the user message/i);
  assert.match(prompt, /Help me build a Desktop session title feature/);
  assert.match(prompt, /"title"/);
});

test("buildSessionTitlePrompt describes attached media when the user text is empty", () => {
  const prompt = buildSessionTitlePrompt("", { hasMedia: true });
  assert.match(prompt, /media attachments/i);
  assert.match(prompt, /images or videos/i);
  assert.doesNotMatch(prompt, /\(empty\)/);
});

test("normalizeGeneratedSessionTitle trims, strips quotes, and caps length", () => {
  const fallback = "seed title";
  assert.equal(normalizeGeneratedSessionTitle("  hello world  ", fallback), "hello world");
  assert.equal(normalizeGeneratedSessionTitle('"quoted title"', fallback), "quoted title");
  assert.equal(normalizeGeneratedSessionTitle("", fallback), fallback);
  assert.equal(
    normalizeGeneratedSessionTitle("x".repeat(SESSION_TITLE_MAX_LENGTH + 10), fallback).length,
    SESSION_TITLE_MAX_LENGTH + 1,
  );
});

test("deriveSessionTitleFallbackSeed truncates empty and long text", () => {
  assert.equal(deriveSessionTitleFallbackSeed("  "), SESSION_TITLE_FALLBACK_SEED);
  assert.equal(deriveSessionTitleFallbackSeed("short"), "short");
  assert.equal(deriveSessionTitleFallbackSeed("x".repeat(40)).endsWith("…"), true);
});

test("deriveSessionTitleFallbackSeed preserves an emoji at the truncation boundary", () => {
  const title = `${"测".repeat(27)}😀`;
  assert.equal(deriveSessionTitleFallbackSeed(title), title);
  assert.equal(deriveSessionTitleFallbackSeed(`${title}x`), `${title}…`);
});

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
