import { describe, it, expect } from "vitest";
import { parseComposerPrediction, sampleComposerPrediction } from "./composer-predictions.js";

describe("composer predictions", () => {
  it("accepts exactly one plain Unicode line or an explicit abstention", () => {
    const encode = (suggestion: unknown) => JSON.stringify({ suggestion });
    expect(parseComposerPrediction(encode(null))).toBeNull();
    expect(parseComposerPrediction(encode("🌱".repeat(240)))).toBe("🌱".repeat(240));
    expect(parseComposerPrediction(encode(" /explain "))).toBe("/explain");
    for (const text of [
      "{}",
      "null",
      encode(""),
      encode(3),
      encode("a\nb"),
      encode("a\u001bb"),
      encode("x".repeat(241)),
      JSON.stringify({ suggestion: "go", reason: "why" }),
    ]) {
      expect(parseComposerPrediction(text)).toBeUndefined();
    }
  });
  it("discards tentative text when a later tool preview appears and closes the stream", async () => {
    let closed = false;
    const result = await sampleComposerPrediction(
      {
        async *streamTurn() {
          try {
            yield { type: "text-delta", delta: '{"suggestion":"go"}' };
            yield {
              type: "tool-call-preview",
              toolCallId: "a",
              toolName: "execute",
              argumentsJson: "{}",
              done: true,
            };
            throw new Error("should not continue");
          } finally {
            closed = true;
          }
        },
      },
      {
        model: { name: "fixture", profile: undefined },
        system: [],
        messages: [],
        tools: [],
        knobs: {},
      },
      new AbortController().signal,
    );
    expect(closed).toBe(true);
    expect(result).toEqual({ suggestion: null, outcome: "tool" });
  });
});
