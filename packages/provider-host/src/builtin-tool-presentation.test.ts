import type { ProviderBuiltinToolDeclaration, ProviderStreamEvent } from "@spiritagent/provider";
import { describe, expect, it } from "vitest";

import { decorateProviderBuiltinToolStream } from "./builtin-tool-presentation.js";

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
});
