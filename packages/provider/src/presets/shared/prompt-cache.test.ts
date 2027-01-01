import { expect, it } from "vitest";

import {
  applyAnthropicPromptCacheMarkers,
  findRecentCacheableTurnTailIndices,
} from "./prompt-cache.js";

it("selects non-empty tails of merged turns in chronological order, skipping empty turns", () => {
  const assistant = { role: "assistant", content: "reply" };
  const emptyUser = { role: "user", content: [{ type: "text", text: "  " }] };
  const messages = [
    { role: "user", content: "earlier" },
    assistant,
    { role: "user", content: "request" },
    { role: "tool", content: [{ type: "tool-result" }] },
    emptyUser,
    assistant,
    emptyUser,
    { role: "tool", content: [] },
    assistant,
    { role: "user", content: [{ type: "image" }] },
    emptyUser,
  ];

  expect([...findRecentCacheableTurnTailIndices(messages)]).toEqual([3, 9]);
  expect([...findRecentCacheableTurnTailIndices(messages, 1)]).toEqual([9]);
  expect([...findRecentCacheableTurnTailIndices(messages, 0)]).toEqual([]);
  expect([...findRecentCacheableTurnTailIndices(messages, 4)]).toEqual([0, 3, 9]);
});

it("keeps the leading system breakpoint and existing options when history markers are disabled", () => {
  const providerOptions = { anthropic: { existing: true }, other: { keep: true } };
  const system = { role: "system", content: "instructions", providerOptions };
  const user = { role: "user", content: "question" };
  const marked = applyAnthropicPromptCacheMarkers([system, user], 0);

  expect(marked[0]).toEqual({
    ...system,
    providerOptions: {
      anthropic: { existing: true, cacheControl: { type: "ephemeral" } },
      other: { keep: true },
    },
  });
  expect(providerOptions.anthropic).toEqual({ existing: true });
  expect(marked[1]).toBe(user);
});
