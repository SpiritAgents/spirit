import assert from "node:assert/strict";
import { test } from "vitest";

import { describeModelFromKnowledge } from "./profile-from-knowledge.js";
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
