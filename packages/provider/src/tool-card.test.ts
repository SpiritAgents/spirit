import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  extractToolCardDetailFromArguments,
  normalizeLocalizedToolCardHeadlines,
  resolveLocalizedToolCardHeadline,
  resolveProviderBuiltinToolDeclaration,
} from "./tool-card.js";

describe("tool-card presentation helpers", () => {
  it("resolves phase-aware localized headlines with locale fallback and failed -> default", () => {
    const headlines = normalizeLocalizedToolCardHeadlines({
      "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
      "zh-Hans-CN": { default: "搜索", running: "搜索", succeeded: "搜索" },
    });
    assert.deepEqual(headlines, {
      "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
      "zh-Hans-CN": { default: "搜索" },
    });

    assert.equal(resolveLocalizedToolCardHeadline(headlines, "en-US", "running"), "Searching");
    assert.equal(resolveLocalizedToolCardHeadline(headlines, "en-US", "succeeded"), "Searched");
    assert.equal(resolveLocalizedToolCardHeadline(headlines, "en-US", "failed"), "Search");
    assert.equal(resolveLocalizedToolCardHeadline(headlines, "zh-Hans-CN", "running"), "搜索");
    assert.equal(resolveLocalizedToolCardHeadline(headlines, "zh-Hans-CN", "succeeded"), "搜索");
    assert.equal(resolveLocalizedToolCardHeadline(headlines, "fr-FR", "running"), "Searching");
  });

  it("extracts details from complete objects and streaming partial JSON arguments", () => {
    const paths = ["query", "queries.0", "action.query"];

    assert.equal(
      extractToolCardDetailFromArguments(paths, { query: "weather today" }),
      "weather today",
    );
    assert.equal(
      extractToolCardDetailFromArguments(paths, { queries: ["first query", "second"] }),
      "first query",
    );
    assert.equal(
      extractToolCardDetailFromArguments(paths, { action: { query: "nested search" } }),
      "nested search",
    );

    // Streaming partial JSON strings (before closing quote / brace)
    assert.equal(
      extractToolCardDetailFromArguments(paths, undefined, '{"query":"partial sea'),
      "partial sea",
    );
    assert.equal(
      extractToolCardDetailFromArguments(paths, undefined, '{"queries": ["hello \\"world'),
      'hello "world',
    );
    assert.equal(
      extractToolCardDetailFromArguments(paths, undefined, '{"action":{"query":"deep str'),
      "deep str",
    );
  });

  it("matches exact and opt-in prefix provider builtin tool declarations", () => {
    const builtinTools = {
      web_search: {
        headlines: { "en-US": { default: "Search", running: "Searching", succeeded: "Searched" } },
        detailArguments: ["query"],
        matchPrefix: true,
      },
      x_search: {
        headlines: { "en-US": { default: "Search", running: "Searching", succeeded: "Searched" } },
        detailArguments: ["query"],
      },
    };

    assert.equal(
      resolveProviderBuiltinToolDeclaration(builtinTools, "web_search")?.detailArguments?.[0],
      "query",
    );
    assert.equal(
      resolveProviderBuiltinToolDeclaration(builtinTools, "web_search_20250305")
        ?.detailArguments?.[0],
      "query",
    );
    assert.equal(resolveProviderBuiltinToolDeclaration(builtinTools, "x_search_v2"), undefined);
  });
});
