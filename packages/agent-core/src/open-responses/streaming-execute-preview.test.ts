import assert from "node:assert/strict";
import { test } from "vitest";

import type { LlmStreamEvent, ToolAgentRoundCompletion } from "../ports.js";
import type { ToolAgentState } from "../tool-agent.js";
import type { OpenResponsesTransportConfig } from "./responses-compat.js";
import { createDeferred, responsesEventStreamToRuntimeEvents } from "./streaming.js";

/**
 * Regression pin for the execute streaming preview ladder. Two stream shapes are covered:
 * non-gateway Open Responses vendors deliver raw SSE chunks only, so the raw path owns
 * accumulation; Vercel AI Gateway interleaves raw chunks with parsed SDK tool-input parts, where
 * the SDK path owns deltas (dual-append regression, 2026-10-06).
 */
const CODE_DELTAS = [
  '{"code":"const files = await tools.glob',
  '({ pattern: \\"src/**/*.ts\\" });\\nfor (const file of files.matches) {\\n',
  "  await tools.read_file({ path: file });\\n}\\n",
  'return files.count;"}',
];
const FULL_ARGUMENTS = CODE_DELTAS.join("");

async function collectExecutePreviews(
  config: OpenResponsesTransportConfig,
  parts: unknown[],
): Promise<Extract<LlmStreamEvent, { kind: "streaming-tool-preview" }>[]> {
  async function* partStream() {
    for (const part of parts) {
      yield part as never;
    }
  }
  const completion = createDeferred<ToolAgentRoundCompletion<ToolAgentState>>();
  const state = { messages: [] } as unknown as ToolAgentState;
  const events: LlmStreamEvent[] = [];
  for await (const event of responsesEventStreamToRuntimeEvents(
    config,
    partStream(),
    { usage: undefined, totalUsage: undefined },
    state,
    [],
    completion,
  )) {
    events.push(event);
  }
  return events.filter(
    (event): event is Extract<LlmStreamEvent, { kind: "streaming-tool-preview" }> =>
      event.kind === "streaming-tool-preview" && event.toolName === "execute",
  );
}

function functionCallItem(id: string, callId: string, argumentsJson: string) {
  return { type: "function_call", id, call_id: callId, name: "execute", arguments: argumentsJson };
}

test("execute streaming previews ladder as raw argument deltas arrive", async () => {
  const config = {
    transportKind: "open-responses",
    apiKey: "test-key",
    model: "openai/gpt-6.1-sol",
  } as OpenResponsesTransportConfig;

  const previews = await collectExecutePreviews(config, [
    {
      type: "raw",
      rawValue: {
        type: "response.output_item.added",
        item: functionCallItem("fc_1", "call_1", ""),
      },
    },
    ...CODE_DELTAS.map((delta) => ({
      type: "raw",
      rawValue: { type: "response.function_call_arguments.delta", item_id: "fc_1", delta },
    })),
    {
      type: "raw",
      rawValue: {
        type: "response.output_item.done",
        item: functionCallItem("fc_1", "call_1", FULL_ARGUMENTS),
      },
    },
  ]);

  assert.ok(previews.length >= 3, `expected a preview ladder, got ${previews.length}`);
  assert.equal(previews[0]?.argumentsJson, "");
  assert.ok(previews.some((event) => event.argumentsJson.includes("tools.glob")));
  assert.ok(previews.at(-1)?.argumentsJson.includes("tools.read_file"));
});

test("execute previews stay clean when the gateway stream emits both raw and SDK parts", async () => {
  const config = {
    transportKind: "open-responses",
    apiKey: "test-key",
    model: "openai/gpt-6.1-sol",
    sdk: "@ai-sdk/gateway" as const,
  } as OpenResponsesTransportConfig;

  // 2026-10-06 incident pin: the Vercel AI Gateway fullStream carries every wire event twice — a
  // raw Open Responses SSE chunk followed by a parsed SDK tool-input part. Both paths appended to
  // the same accumulator, so the incremental arguments doubled and the readiness signature never
  // matched until output_item.done replaced the arguments wholesale.
  const previews = await collectExecutePreviews(config, [
    {
      type: "raw",
      rawValue: {
        type: "response.output_item.added",
        item: functionCallItem("fc_2", "call_2", ""),
      },
    },
    { type: "tool-input-start", id: "call_2", toolName: "execute" },
    ...CODE_DELTAS.flatMap((delta) => [
      {
        type: "raw",
        rawValue: { type: "response.function_call_arguments.delta", item_id: "fc_2", delta },
      },
      { type: "tool-input-delta", id: "call_2", delta },
    ]),
    {
      type: "raw",
      rawValue: {
        type: "response.output_item.done",
        item: functionCallItem("fc_2", "call_2", FULL_ARGUMENTS),
      },
    },
  ]);

  assert.ok(previews.length >= 2, `expected a preview ladder, got ${previews.length}`);
  // Every incremental payload must be an exact prefix of the true arguments; a delta that landed
  // twice breaks this immediately.
  for (const preview of previews) {
    assert.ok(
      FULL_ARGUMENTS.startsWith(preview.argumentsJson),
      `preview payload is not a clean prefix of the arguments: ${preview.argumentsJson.slice(0, 80)}`,
    );
  }
  const midStream = previews.find(
    (event) =>
      event.argumentsJson.includes("tools.glob") &&
      event.argumentsJson.length < FULL_ARGUMENTS.length,
  );
  assert.ok(midStream, "expected a code-bearing preview before output_item.done");
});
