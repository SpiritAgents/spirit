import { describe, expect, it } from "vitest";

import { parseSessionTurnFinishedNotification } from "./remote-runtime.js";

describe("parseSessionTurnFinishedNotification", () => {
  it("parses valid completed, failed, and cancelled notifications", () => {
    const completed = parseSessionTurnFinishedNotification({
      sessionId: "sess-1",
      stopReason: "completed",
      result: {
        kind: "completed",
        assistantText: "All set.",
        toolExecutions: [
          {
            toolCallId: "tc-1",
            toolName: "read_file",
            request: { name: "read_file", path: "README.md" },
            output: "ok",
            failed: false,
          },
          {
            toolCallId: "tc-2",
            toolName: "fetch_mcp_resource",
            request: { kind: "fetchMcpResource", server: "docs", uri: "file:///README.md" },
            output: "resource body",
            failed: false,
          },
          // Malformed entry is filtered out instead of crashing or leaking invalid shape
          { toolCallId: 123, request: null },
        ],
      },
    });
    expect(completed).toBeDefined();
    expect(completed?.result?.kind).toBe("completed");
    if (completed?.result?.kind === "completed") {
      expect(completed.result.assistantText).toBe("All set.");
      expect(completed.result.toolExecutions).toHaveLength(2);
      expect(completed.result.toolExecutions[0]?.toolCallId).toBe("tc-1");
      expect(completed.result.toolExecutions[1]?.toolCallId).toBe("tc-2");
    }

    const failed = parseSessionTurnFinishedNotification({
      sessionId: "sess-2",
      stopReason: "failed",
      result: {
        kind: "failed",
        error: "rate limited",
        providerError: {
          code: "rate_limit",
          status: 429,
          requestId: "req-1",
          providerId: "demo",
        },
        toolExecutions: [],
      },
    });
    expect(failed?.result?.kind).toBe("failed");
    if (failed?.result?.kind === "failed") {
      expect(failed.result.providerError).toEqual({
        code: "rate_limit",
        status: 429,
        requestId: "req-1",
        providerId: "demo",
      });
    }

    const failedMalformedDetail = parseSessionTurnFinishedNotification({
      sessionId: "sess-2b",
      stopReason: "failed",
      result: {
        kind: "failed",
        error: "upstream error",
        providerError: { status: "not-a-number" },
        toolExecutions: [],
      },
    });
    expect(failedMalformedDetail?.result?.kind).toBe("failed");
    if (failedMalformedDetail?.result?.kind === "failed") {
      expect(failedMalformedDetail.result.providerError).toBeUndefined();
    }

    const cancelled = parseSessionTurnFinishedNotification({
      sessionId: "sess-3",
      stopReason: "cancelled",
      clientTurnId: "turn-queued-1",
      queued: true,
    });
    expect(cancelled).toEqual({
      sessionId: "sess-3",
      stopReason: "cancelled",
      clientTurnId: "turn-queued-1",
      queued: true,
    });
  });

  it("rejects malformed stopReason or missing sessionId", () => {
    expect(parseSessionTurnFinishedNotification({ stopReason: "completed" })).toBeUndefined();
    expect(
      parseSessionTurnFinishedNotification({ sessionId: "sess-1", stopReason: "bogus" }),
    ).toBeUndefined();
  });
});
