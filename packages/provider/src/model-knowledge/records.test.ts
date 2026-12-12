import assert from "node:assert/strict";
import { test } from "vitest";

import { lookupModelKnowledge, MODEL_KNOWLEDGE_SOURCES } from "./records.js";

test("GPT-6.3 Astra excludes Pro reasoning and Ultrafast without changing GPT-6.2 Astra", () => {
  for (const id of ["gpt-6.3-astra", "openai/gpt-6.3-astra", "gpt-6.3-astra-fast"]) {
    const record = lookupModelKnowledge(id);
    assert.ok(record, id);
    assert.deepEqual(record.supportedReasoningModes, ["standard"], id);
    assert.deepEqual(
      record.supportedReasoningEfforts,
      ["low", "medium", "high", "xhigh", "max"],
      id,
    );
    assert.deepEqual(record.serviceTiers, ["auto", "default", "fast"], id);
  }
  const previous = lookupModelKnowledge("gpt-6.2-astra");
  assert.deepEqual(previous?.supportedReasoningModes, ["standard", "pro"]);
  assert.deepEqual(previous?.serviceTiers, ["auto", "default", "fast", "ultrafast"]);
});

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
