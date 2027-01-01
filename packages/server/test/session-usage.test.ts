import { expect, test } from "vitest";
import { readUsage } from "./daemon-data.js";
import { response } from "./model-responses.js";
import { executeResponse, scriptedRuntime } from "./runtime-fixture.js";
import { sessionFixture } from "./session-fixture.js";

test("records each tool round and the summary fork once despite repeated stream totals", async () => {
  const fixture = await sessionFixture();
  const { runtime, requests } = await scriptedRuntime(fixture, [
    executeResponse("calculate", "return 42"),
    response("Done", undefined, 128, { cached: 96, reasoning: 3 }),
    response(JSON.stringify({ summary: "Calculated." }), undefined, 160, {
      cached: 0,
      reasoning: 0,
    }),
  ]);
  expect((await runtime.submitUserTurn("Calculate")).kind).toBe("completed");
  await runtime.runForegroundCompaction();
  expect(requests).toHaveLength(3);
  expect(readUsage(fixture.dataDir)).toMatchObject([
    { harness: "spirit", purpose: "agent", input_tokens: 10, output_tokens: 5 },
    {
      instance_id: "fixture",
      model: "fixture-model",
      purpose: "agent",
      input_tokens: 128,
      output_tokens: 5,
      reasoning_tokens: 3,
      cache_read_tokens: 96,
      cache_write_tokens: null,
    },
    { purpose: "compaction-summary", input_tokens: 160, cache_read_tokens: 0, reasoning_tokens: 0 },
  ]);
});
