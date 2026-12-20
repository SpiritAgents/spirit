import assert from "node:assert/strict";
import { test } from "vitest";

import { describeModelFromKnowledge } from "./profile-from-knowledge.js";
import { getModelKnowledgeSources, lookupModelKnowledge } from "./records.js";
import {
  loadModelKnowledgeRecords,
  loadModelKnowledgeSource,
  lookupModelKnowledgeRecord,
  lookupModelKnowledgeSource,
  ModelKnowledgeLoadError,
  stripModelIdAggregatorPrefix,
} from "./loader.js";

test("stripModelIdAggregatorPrefix strips single-token route prefixes only", () => {
  assert.equal(stripModelIdAggregatorPrefix("openai/gpt-5.5"), "gpt-5.5");
  assert.equal(stripModelIdAggregatorPrefix("anthropic/claude-opus-5.5"), "claude-opus-5.5");
  assert.equal(stripModelIdAggregatorPrefix("gpt-5.5"), "gpt-5.5");
  assert.equal(
    stripModelIdAggregatorPrefix("anthropic.claude-opus-5-5-v1"),
    "anthropic.claude-opus-5-5-v1",
  );
  assert.equal(
    stripModelIdAggregatorPrefix("publishers/google/models/gemini-3.5-flash"),
    "publishers/google/models/gemini-3.5-flash",
  );
  assert.equal(stripModelIdAggregatorPrefix("/leading"), "/leading");
  assert.equal(stripModelIdAggregatorPrefix("  openai/gpt-5.5  "), "gpt-5.5");
});

test("family defaults cover unmatched members and merge before specific records", () => {
  const source = loadModelKnowledgeSource({
    match: "(?:gpt-|o)",
    defaults: { applyPatch: true },
    models: [{ match: "gpt-5.4", declare: { serviceTiers: ["default"] } }],
  });

  assert.deepEqual(lookupModelKnowledgeSource(source, "openai/gpt-5.4"), {
    applyPatch: true,
    serviceTiers: ["default"],
  });
  assert.deepEqual(lookupModelKnowledgeSource(source, "openai/o4-mini"), { applyPatch: true });
  assert.equal(lookupModelKnowledgeSource(source, "anthropic/claude-sonnet-4.5"), undefined);
});

test("family match and defaults must be declared together", () => {
  assert.throws(
    () => loadModelKnowledgeSource({ match: "gpt-", models: [] }, "kb.json"),
    /kb\.json.*must be paired/,
  );
  assert.throws(
    () => loadModelKnowledgeSource({ defaults: { applyPatch: true }, models: [] }, "kb.json"),
    /kb\.json.*must be paired/,
  );
});

test("loadModelKnowledgeRecords fails fast on malformed data, invalid regexes, and schema violations", () => {
  assert.throws(() => loadModelKnowledgeRecords(null), ModelKnowledgeLoadError);
  assert.throws(() => loadModelKnowledgeRecords({}), /"models" array/);
  assert.throws(() => loadModelKnowledgeRecords({ models: [[]] }), /must be an object/);
  assert.throws(
    () => loadModelKnowledgeRecords({ models: [{ declare: {} }] }),
    /models\[0\].*"match"/,
  );
  assert.throws(
    () => loadModelKnowledgeRecords({ models: [{ match: "x" }] }),
    /models\[0\].*"declare"/,
  );
  assert.throws(
    () => loadModelKnowledgeRecords({ models: [{ match: "([", declare: {} }] }, "kb.json"),
    /kb\.json models\[0\].*invalid "match" regex/,
  );
  assert.throws(
    () => loadModelKnowledgeRecords({ models: [{ match: "x", declare: { unknownKey: true } }] }),
    /unknown key "unknownKey"/,
  );
  assert.throws(
    () =>
      loadModelKnowledgeRecords({
        models: [{ match: "x", declare: { supportedEfforts: ["bogus"] } }],
      }),
    /valid effort token/,
  );
  assert.throws(
    () =>
      loadModelKnowledgeRecords({
        models: [{ match: "x", declare: { thinkingCapabilities: { supported: "yes" } } }],
      }),
    /supported must be a boolean/,
  );
  assert.throws(
    () =>
      loadModelKnowledgeRecords({
        models: [
          {
            match: "x",
            declare: {
              thinkingSwitch: {
                on: {
                  body: {
                    thinking: { type: "enabled", budgetTokens: 1000, budget_tokens: 2000 },
                  },
                },
              },
            },
          },
        ],
      }),
    /conflicting "budgetTokens" and "budget_tokens"/,
  );
});

test("loadModelKnowledgeRecords normalizes body budget_tokens into canonical camelCase thinking at load time", () => {
  const records = loadModelKnowledgeRecords({
    models: [
      {
        match: "demo-budget",
        declare: {
          supportsThinkingSwitch: true,
          thinkingSwitch: {
            defaultState: "off",
            on: {
              body: { thinking: { type: "enabled", budget_tokens: 8192 } },
            },
            off: "omit",
          },
        },
      },
    ],
  });

  const resolved = lookupModelKnowledgeRecord(records, "demo-budget-v1");
  assert.deepEqual(resolved?.thinkingSwitch?.on?.thinking, {
    type: "enabled",
    budgetTokens: 8192,
  });
});

test("lookupModelKnowledgeRecord matches anchored at the start of the normalized id", () => {
  const records = loadModelKnowledgeRecords({
    models: [{ match: "alpha-pro", declare: { displayName: "Alpha Pro" } }],
  });
  assert.deepEqual(lookupModelKnowledgeRecord(records, "route/alpha-pro-5.5"), {
    displayName: "Alpha Pro",
  });
  assert.deepEqual(lookupModelKnowledgeRecord(records, "Alpha-Pro-5.5"), {
    displayName: "Alpha Pro",
  });
  assert.equal(lookupModelKnowledgeRecord(records, "route/alpha-mini"), undefined);

  const suffixPattern = loadModelKnowledgeRecords({
    models: [{ match: "pro", declare: { displayName: "Suffix" } }],
  });
  assert.equal(lookupModelKnowledgeRecord(suffixPattern, "route/alpha-pro-5.5"), undefined);
});

test("lookupModelKnowledgeRecord applies record order priority, first match wins", () => {
  const records = loadModelKnowledgeRecords({
    models: [
      { match: "alpha-pro-5-5", declare: { displayName: "Specific" } },
      { match: "alpha-pro", declare: { displayName: "Broad" } },
    ],
  });
  assert.deepEqual(lookupModelKnowledgeRecord(records, "alpha-pro-5-5-v1"), {
    displayName: "Specific",
  });
  assert.deepEqual(lookupModelKnowledgeRecord(records, "alpha-pro-4-8"), {
    displayName: "Broad",
  });
  assert.equal(lookupModelKnowledgeRecord(records, "beta-1"), undefined);
});

test("loadModelKnowledgeRecords rejects unknown keys inside thinking config objects", () => {
  assert.throws(
    () =>
      loadModelKnowledgeRecords({
        models: [
          {
            match: "demo-typo",
            declare: {
              thinkingSwitch: {
                defaultState: "off",
                on: {
                  body: {
                    thinking: { type: "enabled", budgetToken: 4096 },
                  },
                },
                off: "omit",
              },
            },
          },
        ],
      }),
    ModelKnowledgeLoadError,
  );
});

test("bundled Gemini knowledge matches gemini-helium with minimal..xhigh efforts and avoids broad matches", () => {
  for (const id of ["gemini-helium", "google/gemini-helium-preview", "gemini-helium_001"]) {
    const profile = describeModelFromKnowledge(id);
    assert.deepEqual(profile?.effort?.values, ["minimal", "low", "medium", "high", "xhigh"]);
    assert.deepEqual(
      profile?.serviceTiers?.map((tier) => tier.id),
      ["default", "flex", "priority"],
    );
  }

  const nonMatching = describeModelFromKnowledge("gemini-helium2");
  assert.deepEqual(nonMatching?.effort?.values, ["none", "low", "medium", "high"]);
});

test("lookupModelKnowledge matches linear scan across all 11 bundled sources with 100% parity and freezes cached payloads", () => {
  const sources = getModelKnowledgeSources();
  assert.equal(sources.length, 11);

  const linearLookup = (modelId: string) => {
    for (const source of sources) {
      const match = lookupModelKnowledgeSource(source, modelId);
      if (match !== undefined) {
        return match;
      }
    }
    return undefined;
  };

  const testIds = [
    // amazon-nova.json
    "amazon.nova-pro-v1:0",
    "us.amazon.nova-lite-v1:0",
    "eu.amazon.nova_micro",
    "amazon/amazon.nova-premier",
    "amazon.novax",
    // anthropic-claude.json
    "claude-opus-4-6",
    "claude-sonnet-4-5-20250929",
    "anthropic/claude-haiku-4.5",
    "anthropic.claude-opus-4-6-v1",
    "us.anthropic.claude-sonnet-4-6-v1:0",
    "claude-fable-5-2",
    "claude-mythos-preview",
    "claude-opus-5.5 (fast)",
    "claude-opus-4.8 (batch)",
    "CLAUDE-SONNET-4-6",
    // Adversarial priority check: starts with 'o' AND has Bedrock anthropic/amazon/deepseek prefix
    "o1.anthropic.claude-opus-4-6",
    "o1.anthropic.claude-unknown-999",
    "o1.amazon.nova-pro-v1:0",
    "o1.deepseek.r1-v1:0",
    // deepseek.json
    "deepseek-v4-chat",
    "deepseek-r1",
    "deepseek/deepseek-r1-0528",
    "deepseek.r1-v1:0",
    "us.deepseek.r1-v1:0",
    "deepseek-reasoner",
    "deepseek-chat",
    // google-gemini.json
    "gemini-helium",
    "gemini-4-neon",
    "gemini-4-hydrogen",
    "gemini-3.7-flash",
    "gemini-3.5-flash",
    "gemini-3.0-pro",
    "gemini-2.5-pro",
    "gemini-2.5-flash-pro",
    "gemini-2.0-flash",
    "gemini-omni",
    "gemini-decision",
    // meta-muse.json
    "muse-spark-2-contributor",
    "muse-spark-1.2",
    "muse-spark-1.5",
    "muse-wonder-1",
    "muse-ember-2",
    // minimax.json
    "minimax-m2.5",
    "minimax-m2.7-highspeed",
    "minimax-m3.1-flash",
    "minimax-m3-pro",
    // moonshot-kimi.json
    "kimi-k3.1-pro",
    "kimi-k3",
    "kimi-k2.7-code",
    "kimi-k2.5",
    "kimi-k2.9-preview",
    // openai-gpt.json
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6-cyber",
    "gpt-5.5-pro",
    "gpt-5.4-2026-01-15",
    "gpt-5.4-mini",
    "gpt-5-nano",
    "gpt-4.1-mini",
    "gpt-4o-2024-11-20",
    "gpt-4o-mini",
    "o3",
    "o3-pro",
    "o4-mini",
    "openai/o1-preview",
    "openai.gpt-6.1-sol",
    "openai.gpt-5.7",
    "chat-latest",
    "openai/chat-latest",
    "chat-latest-extra",
    "open-weights-model",
    // xai-grok.json
    "grok-4",
    "x-ai/grok-3-mini",
    // xiaomi.json
    "mimo-v2-pro",
    "mimo-v2-flash",
    "mimo-v2-flash-preview",
    // zai-glm.json
    "glm-4.5",
    "glm-5",
    "glm-4.4",
    // Non-matches & edge inputs
    "",
    "   ",
    "unknown-model-1",
    "route/unknown-model-2",
    "publishers/google/models/gemini-2.5-pro",
    "a_b.amazon.nova-pro",
    "a_b.anthropic.claude-opus-4-6",
  ];

  for (const id of testIds) {
    const expected = linearLookup(id);
    const actualCold = lookupModelKnowledge(id);
    const actualWarm = lookupModelKnowledge(id);
    assert.deepEqual(actualCold, expected, `Cold parity mismatch for ${JSON.stringify(id)}`);
    assert.equal(actualWarm, actualCold, `Warm cache identity mismatch for ${JSON.stringify(id)}`);
    if (actualCold !== undefined) {
      assert.equal(Object.isFrozen(actualCold), true);
    }
  }
});
