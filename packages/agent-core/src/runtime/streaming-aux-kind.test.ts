import assert from "node:assert/strict";
import { test } from "vitest";

import { currentAuxKind, type StreamingRuntime } from "./streaming.js";

function createRuntimeStub(
  overrides: Partial<StreamingRuntime<unknown, unknown, unknown>> = {},
): StreamingRuntime<unknown, unknown, unknown> {
  return {
    pendingHistoryCompaction: undefined,
    pendingStreamingRound: {},
    pendingToolAgentRound: undefined,
    pendingBackgroundToolExecution: undefined,
    pendingAssistantTextStore: "",
    thinkingTextStore: "",
    compactionTextStore: "",
    pendingBackgroundToolStatusStore: undefined,
    toolPreviewSeenInStreamRoundStore: false,
    providerBuiltinToolTerminalSeenInStreamRoundStore: false,
    awaitingPostBuiltInToolStreamDeltaStore: false,
    ...overrides,
  } as StreamingRuntime<unknown, unknown, unknown>;
}

test("currentAuxKind suppresses thinking aux during pre-tool body streaming", () => {
  const runtime = createRuntimeStub({
    pendingAssistantTextStore: "OK, let me search for it.",
    thinkingTextStore: "",
  });

  assert.equal(currentAuxKind(runtime), undefined);
});

test("currentAuxKind surfaces thinking aux after terminal provider built-in tool with pre-tool body", () => {
  assert.equal(
    currentAuxKind(
      createRuntimeStub({
        pendingAssistantTextStore: "OK, let me search for it.",
        thinkingTextStore: "",
        providerBuiltinToolTerminalSeenInStreamRoundStore: true,
      }),
    ),
    "thinking",
  );
  assert.equal(
    currentAuxKind(
      createRuntimeStub({
        pendingAssistantTextStore: "Prefix text.",
        thinkingTextStore: "",
        awaitingPostBuiltInToolStreamDeltaStore: true,
      }),
    ),
    "thinking",
  );
});
