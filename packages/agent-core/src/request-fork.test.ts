import type { ProviderChatCapability, ProviderTurnResult } from "@spiritagent/provider";
import { expect, test } from "vitest";
import { sampleSessionTitle, type ForkRequestContext } from "./request-fork.js";

const context: ForkRequestContext = {
  model: { name: "primary", profile: undefined },
  knobs: {},
  messages: [{ role: "user", content: [{ type: "text", text: "Review the draft" }] }],
  system: [],
  tools: [],
};

function reply(text: string, overrides: Partial<ProviderTurnResult> = {}): ProviderChatCapability {
  return {
    async *streamTurn() {
      yield {
        type: "finish",
        result: {
          assistant: { role: "assistant", content: [{ type: "text", text }] },
          finishReason: "stop",
          usage: { inputTokens: 8, outputTokens: 3 },
          ...overrides,
        },
      };
    },
  };
}

test("a valid-looking fork reply cannot override truncation or a hidden tool call", async () => {
  const title = '{"title":"Review draft"}';
  const sample = (overrides: Partial<ProviderTurnResult>) =>
    sampleSessionTitle(reply(title, overrides), context, new AbortController().signal);
  await expect(sample({ finishReason: "length" })).rejects.toThrow(/invalid/);
  await expect(
    sample({
      assistant: {
        role: "assistant",
        content: [{ type: "text", text: title }],
        toolCalls: [{ name: "execute", id: "attempt", arguments: {} }],
      },
    }),
  ).rejects.toThrow(/tool/);
});

test("malformed model output stays out of diagnostics", async () => {
  const output = 'A private draft, followed by {"title":"Review"}';
  await expect(
    sampleSessionTitle(reply(output), context, new AbortController().signal),
  ).rejects.toThrow(expect.not.stringContaining("private draft"));
});
