import assert from "node:assert/strict";
import { test } from "vitest";

import { AgentRuntime } from "../runtime.js";
import {
  createScriptedRuntimeOptions,
  createScriptedStream,
  finalResponse,
  streamFromEvents,
} from "../test-support/scripted-runtime-harness.js";
import { STREAM_STALL_TIMEOUT_MS } from "./constants.js";

test.each(["", "recovered"])(
  "an empty final response gets one retry (retry text: %j)",
  async (retryText) => {
    let attempts = 0;
    const runtime = new AgentRuntime(
      createScriptedRuntimeOptions({
        async startToolAgentRoundStreaming(_config, state) {
          attempts += 1;
          const text = attempts === 2 ? retryText : "";
          const response = finalResponse(state, text);
          response.result.requestTrace.push({ round: attempts });
          return {
            eventStream: streamFromEvents(
              text ? [{ kind: "assistant-chunk", text }, { kind: "done" }] : [{ kind: "done" }],
            ),
            completion: Promise.resolve(response),
          };
        },
      }),
    );
    await runtime.startUserTurnStreaming("hello");
    const result = await runtime.waitForCompletedTurnResult();

    assert.equal(attempts, 2);
    assert.equal(runtime.isBusy(), false);
    assert.equal(runtime.pendingUserTurn(), undefined);
    assert.deepEqual(result.requestTrace, [{ round: 1 }, { round: 2 }]);
    if (retryText) {
      assert.equal(result.kind, "completed");
      assert.equal(result.assistantText, retryText);
    } else {
      assert.equal(result.kind, "failed");
      assert.match(result.error, /no usable assistant text/u);
    }
    assert.ok(runtime.drainEvents().some((event) => event.kind === "assistant-response-completed"));
  },
);

test("a slow first response is allowed, but a mid-stream stall cancels the request and retains partial text", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start }),
  );
  await runtime.startUserTurnStreaming("stream and stall");
  await runtime.poll();
  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 60_000);
  assert.equal(runtime.isBusy(), true);
  assert.equal(stream.cancelled, false);

  await stream.send({ kind: "assistant-chunk", text: "partial answer" });
  await runtime.poll();
  runtime.handleStreamStallTimeout(Date.now() + 30_000);
  assert.equal(runtime.isBusy(), true);
  assert.equal(stream.cancelled, false);

  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 1_000);
  assert.equal(runtime.isBusy(), false);
  assert.equal(stream.cancelled, true);
  assert.equal(runtime.pendingUserTurn(), undefined);
  const events = runtime.drainEvents();
  assert.ok(
    events.some(
      (event) => event.kind === "assistant-chunk" && event.text.includes("[stream timeout]"),
    ),
  );
  assert.equal(events.filter((event) => event.kind === "assistant-response-completed").length, 1);
  const result = runtime.takeCompletedTurnResult();
  assert.equal(result?.kind, "failed");
  assert.match(result.error, /timed out/u);
});

test("a stall during thinking replaces the empty assistant response", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start }),
  );
  await runtime.startUserTurnStreaming("think and stall");
  await stream.send({ kind: "thinking-chunk", text: "analyzing…" });
  await runtime.poll();

  runtime.handleStreamStallTimeout(Date.now() + STREAM_STALL_TIMEOUT_MS + 1_000);
  assert.equal(stream.cancelled, true);
  assert.ok(
    runtime
      .drainEvents()
      .some(
        (event) => event.kind === "replace-pending-assistant" && event.text.includes("timed out"),
      ),
  );
  assert.equal(runtime.takeCompletedTurnResult()?.kind, "failed");
});

test("thinking resumes after a provider tool finishes mid-answer", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({ startToolAgentRoundStreaming: stream.start }),
  );
  await runtime.startUserTurnStreaming("inspect");
  await stream.send({ kind: "assistant-chunk", text: "Checking sources." });
  await runtime.poll();
  assert.equal(runtime.pendingAuxState(), undefined);
  await stream.send({ kind: "provider-tool", id: "lookup", name: "lookup", phase: "done" });
  await runtime.poll();
  assert.equal(runtime.pendingAuxState()?.kind, "thinking");
  runtime.abort();
});
