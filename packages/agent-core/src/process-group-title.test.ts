import { expect, test } from "vitest";
import { sampleProcessGroupTitle } from "./process-group-title.js";
import type { ProviderTurnRequest } from "@spiritagent/provider";

test("title samples preserve the submitted prefix and accept only a short plain line or abstention", async () => {
  const context = {
    model: { name: "test", profile: undefined },
    knobs: {},
    system: ["system"],
    promptCacheKey: "group",
    tools: [{ name: "inspect", description: "Inspect", inputSchema: {} }],
    messages: [
      { role: "user" as const, content: [{ type: "text" as const, text: "Review changes" }] },
    ],
  };
  for (const [text, expected] of [
    ['{"title":"Inspect changes"}', "Inspect changes"],
    ['{"title":null}', null],
    ['{"title":"\\n"}', undefined],
    [JSON.stringify({ title: "x".repeat(81) }), undefined],
    ['{"title":"foo","extra":1}', undefined],
    ["invalid", undefined],
  ] as const) {
    const requests: ProviderTurnRequest[] = [];
    const result = await sampleProcessGroupTitle(
      {
        async *streamTurn(req) {
          requests.push(req);
          yield {
            type: "finish",
            result: {
              finishReason: "stop",
              assistant: { role: "assistant", content: [{ type: "text", text }] },
              usage: { inputTokens: 15, outputTokens: 2 },
            },
          };
        },
      },
      context,
      { actions: ["inspect"], final: true },
      new AbortController().signal,
    );
    expect(result.title).toBe(expected);
    expect(result.usage?.inputTokens).toBe(15);
    expect(requests[0]).toMatchObject({
      ...context,
      messages: [...context.messages, expect.objectContaining({ role: "user" })],
      purpose: "process-group-title",
    });
  }
});
