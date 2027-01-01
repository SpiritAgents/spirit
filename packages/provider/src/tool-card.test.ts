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

  it("keeps a long detail exact when whitespace collapses before or after the clip boundary", () => {
    const spaces = "\u2003\t".repeat(1000);
    const exact = "🚀".repeat(160);
    const detail = (query: string) => extractToolCardDetailFromArguments(["query"], { query });

    assert.equal(detail(`${spaces}${exact}${spaces}`), exact);
    assert.equal(detail(`${exact}${spaces}x`), `${exact}…`);
    assert.equal(detail(`${"🚀".repeat(159)}${spaces}x`), `${"🚀".repeat(159)} …`);
    assert.equal(detail(`${exact}\n${"x ".repeat(1000)}`), `${exact}…`);
    const beforeGap = "a".repeat(158);
    assert.equal(detail(`${beforeGap}${" ".repeat(481)}🚀x`), `${beforeGap} 🚀…`);
  });

  it("clips long ASCII, Unicode surrogate pairs, whitespace, and partial strings at 160 code points", () => {
    const paths = ["query"];

    const exact160Ascii = "a".repeat(160);
    assert.equal(
      extractToolCardDetailFromArguments(paths, { query: exact160Ascii }),
      exact160Ascii,
    );
    assert.equal(
      extractToolCardDetailFromArguments(paths, { query: `${exact160Ascii}   ` }),
      exact160Ascii,
    );
    assert.equal(
      extractToolCardDetailFromArguments(paths, { query: `${exact160Ascii}b` }),
      `${exact160Ascii}…`,
    );
    assert.equal(
      extractToolCardDetailFromArguments(paths, { query: `${"a".repeat(159)}   b` }),
      `${"a".repeat(159)} …`,
    );

    // 160 astral emoji code points = 320 UTF-16 code units; must not clip.
    const exact160Emoji = "🚀".repeat(160);
    assert.equal(
      extractToolCardDetailFromArguments(paths, { query: exact160Emoji }),
      exact160Emoji,
    );
    assert.equal(
      extractToolCardDetailFromArguments(paths, { query: `${exact160Emoji}🚀` }),
      `${exact160Emoji}…`,
    );

    // Long partial JSON string stops scanning early and matches full JSON clipping exactly.
    const longText = `${"hello world ".repeat(40)}tail`;
    const fromComplete = extractToolCardDetailFromArguments(
      paths,
      undefined,
      JSON.stringify({ query: longText }),
    );
    const fromPartial = extractToolCardDetailFromArguments(
      paths,
      undefined,
      `{"query":"${longText}`,
    );
    assert.equal(fromPartial, fromComplete);
    assert.equal(Array.from(fromPartial!).length, 161);

    // Complete JSON with nested path shadowing resolves the exact nested path via JSON.parse.
    assert.equal(
      extractToolCardDetailFromArguments(
        ["action.query"],
        undefined,
        '{"other":{"query":"wrong"},"action":{"query":"right"}}',
      ),
      "right",
    );

    // Leading/inline form-feed and vertical-tab escapes collapse as whitespace without tripping early stop.
    assert.equal(
      extractToolCardDetailFromArguments(
        paths,
        undefined,
        `{"query":"${"\\u000c".repeat(165)}hello\\u000bworld`,
      ),
      "hello world",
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
