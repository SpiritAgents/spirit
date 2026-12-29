import { describe, expect, it } from "vitest";
import { runCacheEval, type CacheEvalTarget } from "./cache.js";

type Request = Parameters<CacheEvalTarget["chat"]["streamTurn"]>[0];

describe("cache eval", () => {
  it("replays a fixed prefix, forks through Composer and reports only usage and comparisons", async () => {
    const requests: Request[] = [];
    const run = runCacheEval(
      {
        providerDisplayName: "Fixture",
        knobs: { effort: "high" },
        chat: {
          async *streamTurn(request) {
            requests.push(request);
            const text =
              request.purpose === "agent"
                ? "private-fixture-answer"
                : '{"suggestion":"private-fixture-answer"}';
            yield {
              type: "finish",
              result: {
                assistant: { role: "assistant", content: [{ type: "text", text }] },
                finishReason: "stop",
                usage: {
                  inputTokens: 100,
                  outputTokens: 3,
                  ...(requests.length > 1 ? { cacheReadTokens: 80, cacheWriteTokens: 0 } : {}),
                },
              },
            };
          },
        },
      },
      "fixture",
    );
    const rows = [];
    for await (const row of run) rows.push(row);
    expect(rows.map((row) => row.step)).toEqual(["first", "repeat", "append", "prediction"]);
    expect(rows[0]).toMatchObject({ cacheWriteTokens: null, hitRate: null });
    expect(rows[3]).toMatchObject({ cacheWriteTokens: 0, hitRate: 0.8 });
    expect(JSON.stringify(rows)).not.toContain("private-fixture-answer");
    expect(new Set(requests.map((request) => request.promptCacheKey)).size).toBe(1);
    expect(requests[0]?.promptCacheKey).toBeTruthy();
    expect(requests[0]?.messages).toEqual(requests[1]?.messages);
    expect(requests[2]?.messages.slice(0, 1)).toEqual(requests[0]?.messages);
    expect(requests[3]?.messages.slice(0, 3)).toEqual(requests[2]?.messages);
    expect(requests[3]?.purpose).toBe("composer-prediction");
    expect(requests[3]?.tools).toEqual(requests[0]?.tools);
    expect(JSON.stringify(requests)).not.toContain("private-fixture-answer");
  });

  it.each([
    { hasCacheReadTokens: false, hasReasoningTokens: true },
    { hasCacheReadTokens: true, hasReasoningTokens: false },
  ])("distinguishes reported zeros from SDK defaults for %o", async (presence) => {
    const run = runCacheEval(
      {
        providerDisplayName: "Fixture",
        knobs: {},
        chat: {
          async *streamTurn() {
            yield {
              type: "finish",
              result: {
                assistant: { role: "assistant", content: [{ type: "text", text: "OK" }] },
                finishReason: "stop",
                usage: {
                  inputTokens: 100,
                  outputTokens: 3,
                  cacheReadTokens: 0,
                  reasoningTokens: 0,
                },
              },
            };
          },
        },
        observations: async () => ({
          sameTools: true,
          selectionDisabled: false,
          responseKeyMatches: null,
          ...presence,
        }),
      },
      "fixture",
    );
    expect((await run.next()).value).toMatchObject({
      cacheReadTokens: presence.hasCacheReadTokens ? 0 : null,
      hitRate: presence.hasCacheReadTokens ? 0 : null,
      reasoningTokens: presence.hasReasoningTokens ? 0 : null,
    });
  });

  it("stops at tool attempts before another request can start", async () => {
    let calls = 0;
    const run = runCacheEval(
      {
        providerDisplayName: "Fixture",
        knobs: {},
        chat: {
          async *streamTurn() {
            calls++;
            yield {
              type: "tool-call-preview",
              toolCallId: "x",
              toolName: "execute",
              argumentsJson: "{}",
              done: true,
            };
          },
        },
      },
      "fixture",
    );
    await expect(run.next()).rejects.toThrow("non-text agent sample");
    expect(calls).toBe(1);
  });
});
