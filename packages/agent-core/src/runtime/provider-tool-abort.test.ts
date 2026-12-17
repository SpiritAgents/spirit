import assert from "node:assert/strict";
import { test } from "vitest";
import { AgentRuntime } from "../runtime.js";
import {
  createScriptedRuntimeOptions,
  createScriptedStream,
  finalResponse,
  streamFromEvents,
} from "../test-support/scripted-runtime-harness.js";

test("abort preserves finished provider tools before partial text, without leaking them into the next turn", async () => {
  const stream = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({
      async startToolAgentRoundStreaming(_config, state) {
        if (!stream.cancelled) return stream.start();
        return {
          eventStream: streamFromEvents([
            { kind: "assistant-chunk", text: "Follow-up reply" },
            { kind: "done" },
          ]),
          completion: Promise.resolve(finalResponse(state, "Follow-up reply")),
        };
      },
    }),
  );
  await runtime.startUserTurnStreaming("search and explain");
  await stream.send(
    {
      kind: "provider-tool",
      id: "pt-in-flight",
      name: "web_search",
      label: "Web Search",
      phase: "start",
      input: { query: "never finishes" },
    },
    {
      kind: "provider-tool",
      id: "pt-1",
      name: "web_search",
      label: "Web Search",
      phase: "done",
      input: { query: "initial query", encrypted_content: "secret-blob" },
      output: {},
    },
    {
      kind: "provider-tool",
      id: "pt-1",
      name: "web_search",
      label: "Web Search",
      phase: "done",
      input: { query: "deduped query", signature: "opaque-sig" },
      output: { action: { type: "search", query: "deduped query" } },
    },
    {
      kind: "provider-tool",
      id: "pt-2",
      name: "code_execution",
      label: "",
      phase: "error",
      input: {},
      output: { message: "sandbox timeout" },
    },
    { kind: "assistant-chunk", text: "Partial answer before stop" },
  );
  await runtime.poll();
  runtime.abort();

  assert.equal(stream.cancelled, true);
  assert.equal(runtime.isBusy(), false);
  assert.ok(runtime.drainEvents().some((event) => event.kind === "assistant-response-completed"));

  const history = runtime.history();
  assert.equal(history.length, 2);
  const assistantMessage = history[1];
  assert.ok(assistantMessage);
  assert.equal(assistantMessage.role, "assistant");
  assert.deepEqual(assistantMessage.content, [
    {
      type: "provider-tool",
      id: "pt-1",
      name: "web_search",
      label: "Web Search",
      status: "done",
      input: { query: "deduped query" },
      output: { action: { type: "search", query: "deduped query" } },
    },
    {
      type: "provider-tool",
      id: "pt-2",
      name: "code_execution",
      status: "error",
      output: { message: "sandbox timeout" },
    },
    { type: "text", text: "Partial answer before stop" },
  ]);

  await runtime.startUserTurnStreaming("continue");
  assert.equal((await runtime.waitForCompletedTurnResult()).kind, "completed");
  assert.deepEqual(runtime.history()[3]?.content, [{ type: "text", text: "Follow-up reply" }]);
});

test("aborting before text discards provider tool state and the pending assistant message", async () => {
  const first = createScriptedStream();
  const second = createScriptedStream();
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({
      startToolAgentRoundStreaming: () => (first.cancelled ? second.start() : first.start()),
    }),
  );

  await runtime.startUserTurnStreaming("first prompt");
  await first.send({ kind: "provider-tool", id: "pt-aborted", name: "web_search", phase: "done" });
  await runtime.poll();
  runtime.abort();
  assert.ok(runtime.drainEvents().some((event) => event.kind === "remove-pending-assistant"));
  assert.deepEqual(
    runtime.history().map((message) => message.role),
    ["user"],
  );

  await runtime.startUserTurnStreaming("second prompt");
  await second.send({ kind: "assistant-chunk", text: "Fresh partial text" });
  await runtime.poll();
  runtime.abort();
  assert.deepEqual(runtime.history()[2]?.content, [{ type: "text", text: "Fresh partial text" }]);
});
