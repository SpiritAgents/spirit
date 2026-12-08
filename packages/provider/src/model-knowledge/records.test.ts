import assert from "node:assert/strict";
import { test } from "vitest";

import { MODEL_KNOWLEDGE_SOURCES } from "./records.js";

test("declare payloads only use config declaration keys", () => {
  const allowedKeys = new Set([
    "applyPatch",
    "supportedReasoningEfforts",
    "reasoningEffort",
    "effortSemantics",
    "supportedEfforts",
    "defaultEffort",
    "thinkingCapabilities",
    "supportedReasoningModes",
    "supportsThinkingType",
    "supportsThinkingSwitch",
    "thinkingSwitch",
    "serviceTiers",
  ]);
  for (const entry of MODEL_KNOWLEDGE_SOURCES) {
    for (const key of Object.keys(entry.defaults?.declare ?? {})) {
      assert.ok(allowedKeys.has(key), `${entry.source} defaults: unexpected key ${key}`);
    }
    for (const record of entry.records) {
      for (const key of Object.keys(record.declare)) {
        assert.ok(allowedKeys.has(key), `${entry.source} ${record.match}: unexpected key ${key}`);
      }
    }
  }
});
