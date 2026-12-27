import type { ProviderBuiltinToolDeclaration, ProviderStreamEvent } from "@spiritagent/provider";
import { describe, expect, it } from "vitest";

import {
  decorateProviderBuiltinToolStream,
  harnessToolPresentation,
} from "./builtin-tool-presentation.js";

async function* fromEvents(
  events: readonly ProviderStreamEvent[],
): AsyncIterable<ProviderStreamEvent> {
  for (const event of events) {
    yield event;
  }
}

describe("decorateProviderBuiltinToolStream", () => {
  const builtinTools: Record<string, ProviderBuiltinToolDeclaration> = {
    web_search: {
      headlines: {
        "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
        "zh-Hans-CN": { default: "搜索" },
      },
      detailArguments: ["query", "queries.0"],
      matchPrefix: true,
    },
  };

  it("uses explicit presentation keys only and bounds native tool details", () => {
    const tool = {
      id: "a",
      name: "web_search",
      operation: { kind: "external" as const, title: "web_search" },
      input: { query: "docs", prompt: "private" },
    };
    expect(harnessToolPresentation(tool, builtinTools)).toBeUndefined();
    expect(
      harnessToolPresentation(
        { ...tool, operation: { ...tool.operation, builtinTool: "web_search" } },
        builtinTools,
      ),
    ).toEqual({
      headlines: builtinTools.web_search!.headlines,
      detail: "docs",
    });
    const operation = { ...tool.operation, builtinTool: "web_search" };
    const detail = `query\n  ${"x".repeat(160)}`;
    expect(
      harnessToolPresentation({ ...tool, operation: { ...operation, detail } }, builtinTools)
        ?.detail,
    ).toBe(`query ${"x".repeat(154)}…`);
    expect(
      harnessToolPresentation({ ...tool, operation: { ...operation, detail: " " } }, builtinTools)
        ?.detail,
    ).toBe("docs");
  });

  it("attaches declared headlines and streams live detail from partial argumentsJson across phases", async () => {
    const input: ProviderStreamEvent[] = [
      { type: "provider-tool", id: "call-1", name: "web_search_20250305", phase: "start" },
      {
        type: "provider-tool",
        id: "call-1",
        name: "web_search_20250305",
        phase: "start",
        argumentsJson: '{"query":"spir',
      },
      {
        type: "provider-tool",
        id: "call-1",
        name: "web_search_20250305",
        phase: "start",
        argumentsJson: '{"query":"spirit docs"}',
      },
      {
        type: "provider-tool",
        id: "call-1",
        name: "web_search_20250305",
        phase: "done",
        output: { results: [] },
        expandable: true,
      },
    ];

    const out: ProviderStreamEvent[] = [];
    for await (const event of decorateProviderBuiltinToolStream(fromEvents(input), builtinTools)) {
      out.push(event);
    }

    expect(out).toEqual([
      {
        type: "provider-tool",
        id: "call-1",
        name: "web_search_20250305",
        phase: "start",
        headlines: builtinTools.web_search!.headlines,
      },
      {
        type: "provider-tool",
        id: "call-1",
        name: "web_search_20250305",
        phase: "start",
        argumentsJson: '{"query":"spir',
        headlines: builtinTools.web_search!.headlines,
        detail: "spir",
      },
      {
        type: "provider-tool",
        id: "call-1",
        name: "web_search_20250305",
        phase: "start",
        argumentsJson: '{"query":"spirit docs"}',
        headlines: builtinTools.web_search!.headlines,
        detail: "spirit docs",
      },
      {
        type: "provider-tool",
        id: "call-1",
        name: "web_search_20250305",
        phase: "done",
        output: { results: [] },
        expandable: true,
        headlines: builtinTools.web_search!.headlines,
        detail: "spirit docs",
      },
    ]);
  });

  it("leaves undeclared provider tools untouched", async () => {
    const input: ProviderStreamEvent[] = [
      { type: "provider-tool", id: "call-2", name: "custom_tool", phase: "done" },
    ];
    const out: ProviderStreamEvent[] = [];
    for await (const event of decorateProviderBuiltinToolStream(fromEvents(input), builtinTools)) {
      out.push(event);
    }
    expect(out).toEqual(input);
  });

  it("keeps live detail exact across stabilized prefixes, trailing ellipses, fallback paths, and clipped strings", async () => {
    const input: ProviderStreamEvent[] = [
      // Short partial ending with a literal Unicode ellipsis must keep updating.
      {
        type: "provider-tool",
        id: "call-ellipsis",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"wait…',
      },
      {
        type: "provider-tool",
        id: "call-ellipsis",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"wait… done"}',
      },
      // Closed primary key followed by large extra fields stabilizes and stays exact.
      {
        type: "provider-tool",
        id: "call-stable",
        name: "web_search_20250305",
        phase: "start",
        argumentsJson: '{"query":"spirit docs","filters":["a',
      },
      {
        type: "provider-tool",
        id: "call-stable",
        name: "web_search_20250305",
        phase: "start",
        argumentsJson: '{"query":"spirit docs","filters":["a","b","c"',
      },
      {
        type: "provider-tool",
        id: "call-stable",
        name: "web_search_20250305",
        phase: "done",
        output: { ok: true },
      },
      // Empty primary key falls back to secondary path without locking prematurely.
      {
        type: "provider-tool",
        id: "call-fallback",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"","queries":["first',
      },
      {
        type: "provider-tool",
        id: "call-fallback",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"","queries":["first query"]}',
      },
      // Empty primary key followed by nested duplicate key must not lock fallback queries.0.
      {
        type: "provider-tool",
        id: "call-nested-dup",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"","meta":{"query":"x"},"queries":["first',
      },
      {
        type: "provider-tool",
        id: "call-nested-dup",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"","meta":{"query":"x"},"queries":["first second',
      },
      // Form-feed whitespace primary key must not lock fallback queries.0.
      {
        type: "provider-tool",
        id: "call-ff",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"\\u000c","queries":["alpha',
      },
      {
        type: "provider-tool",
        id: "call-ff",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"\\u000c","queries":["alpha beta',
      },
      // Complete JSON with trailing NBSP must run full JSON.parse instead of hitting stablePrefix.
      {
        type: "provider-tool",
        id: "call-nbsp",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"first",',
      },
      {
        type: "provider-tool",
        id: "call-nbsp",
        name: "web_search",
        phase: "start",
        argumentsJson: '{"query":"first","query":"second"}\u00a0',
      },
    ];

    const out: ProviderStreamEvent[] = [];
    for await (const event of decorateProviderBuiltinToolStream(fromEvents(input), builtinTools)) {
      out.push(event);
    }

    const details = out.map((ev) => (ev.type === "provider-tool" ? ev.detail : undefined));
    expect(details).toEqual([
      "wait…",
      "wait… done",
      "spirit docs",
      "spirit docs",
      "spirit docs",
      "first",
      "first query",
      "first",
      "first second",
      "alpha",
      "alpha beta",
      "first",
      "second",
    ]);
  });
});
