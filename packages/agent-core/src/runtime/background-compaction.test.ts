import { expect, test } from "vitest";
import { wrapCompactSummaryBlock } from "../llm-context-block.js";
import {
  createLlmMessageContentFromText,
  createToolExecutionTextOutput,
  llmMessageTextContent,
  type LlmMessage,
} from "../ports.js";
import { AgentRuntime } from "../runtime.js";
import {
  createScriptedRuntimeOptions,
  finalResponse,
  toolCalls,
} from "../test-support/scripted-runtime-harness.js";

function summarize(history: LlmMessage[]) {
  const beforeLength = history.length;
  history.splice(1, beforeLength - 1, {
    role: "user",
    content: createLlmMessageContentFromText(wrapCompactSummaryBlock("Prepared summary")),
  });
  return {
    beforeLength,
    afterLength: history.length,
    droppedMessages: beforeLength - history.length,
    summary: "Prepared summary",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function session(
  mode: "threshold" | "overflow" | "tool" | "failure" | "normal" = "normal",
  enabled = true,
) {
  const gate = deferred<void>();
  const started = deferred<AbortSignal>();
  const requests: unknown[][] = [];
  const forks: LlmMessage[][] = [];
  const options = createScriptedRuntimeOptions({
    async startToolAgentRound(_, state) {
      requests.push(state.messages);
      const step = requests.length;
      if (step === 2 && mode === "overflow")
        return {
          kind: "failure",
          errorKind: "context-overflow",
          error: "context length exceeded",
          requestTrace: [],
        };
      const reply =
        step === 2 && mode === "tool"
          ? toolCalls(state, [{ id: "read", name: "read_file", argumentsJson: "{}" }])
          : finalResponse(state, "Answer " + step);
      const inputTokens =
        step === 1 ? 650 : step === 2 && (mode === "threshold" || mode === "failure") ? 900 : 100;
      reply.result.usage = { inputTokens, outputTokens: 2, totalTokens: inputTokens + 2 };
      return reply;
    },
    async compactHistory(_, history, progress, context) {
      forks.push([...history]);
      if (forks.length === 1 && enabled) {
        progress?.("Prepared");
        started.resolve(context!.signal!);
        await gate.promise;
        if (mode === "failure") throw new Error("unavailable");
        progress?.(" summary");
      }
      return summarize(history);
    },
  });
  return {
    runtime: new AgentRuntime({ ...options, contextLength: 1000, backgroundCompaction: enabled }),
    forks,
    requests,
    gate,
    started,
  };
}

test.each(["threshold", "overflow"] as const)(
  "a running fork streams only when promoted at %s",
  async (mode) => {
    const { runtime, gate, started, requests, forks } = session(mode);
    await runtime.submitUserTurn("Original");
    await started.promise;
    expect(runtime.isBusy()).toBe(false);
    expect(runtime.compactionText()).toBe("");
    if (mode === "threshold") await runtime.submitUserTurn("While working");
    expect(
      runtime.drainEvents().some((e) => e.kind === "update-pending-assistant-compaction"),
    ).toBe(false);
    const turn = runtime.submitUserTurn("Continue");
    await expect.poll(() => runtime.compactionText()).toBe("Prepared");
    expect(runtime.isBusy()).toBe(true);
    gate.resolve();
    expect((await turn).kind).toBe("completed");
    expect(forks).toHaveLength(1);
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2])).toContain("Prepared summary");
    expect(JSON.stringify(requests[2])).toContain("Continue");
    if (mode === "threshold") expect(JSON.stringify(requests[2])).toContain("While working");
    const events = runtime.drainEvents();
    expect(events.some((e) => e.kind === "background-compaction-completed")).toBe(false);
    expect(
      events.filter((e) => e.kind === "update-pending-assistant-compaction").map((e) => e.text),
    ).toEqual(["Prepared", "Prepared summary", "Prepared summary"]);
  },
);

test("completed work is announced once and suffix tool batches stay paired across adoption", async () => {
  const { runtime, gate, started, requests } = session("tool");
  await runtime.submitUserTurn("Original");
  await started.promise;
  await runtime.submitUserTurn("Read");
  const suffix = runtime.history().slice(2);
  expect(suffix.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
  gate.resolve();
  await expect
    .poll(() => runtime.drainEvents().some((e) => e.kind === "background-compaction-completed"))
    .toBe(true);
  expect(llmMessageTextContent(runtime.history()[0]!.content)).toContain("Original");
  await runtime.submitUserTurn("Next");
  expect(runtime.history().slice(2, 6)).toEqual(suffix);
  expect(requests).toHaveLength(4);
  expect(runtime.drainEvents().some((e) => e.kind === "update-pending-assistant-compaction")).toBe(
    false,
  );
});

test.each(["running", "ready"])(
  "overflow with a %s fork retries the tool suffix once using only an archived excerpt",
  async (status) => {
    const output = "x".repeat(12_000);
    const archive = "/sessions/test/tool-outputs/read.txt";
    const finishSummary = deferred<void>();
    const toolRequest = deferred<void>();
    const reportOverflow = deferred<void>();
    const finishArchive = deferred<string>();
    const requests: unknown[][] = [];
    const archived: string[] = [];
    let summaries = 0;
    const options = createScriptedRuntimeOptions({
      async startToolAgentRound(_, state) {
        requests.push(state.messages);
        if (requests.length === 1) {
          const response = finalResponse(state, "Ready");
          response.result.usage = { inputTokens: 650, outputTokens: 1, totalTokens: 651 };
          return response;
        }
        if (requests.length === 2)
          return toolCalls(state, [{ id: "read", name: "read_file", argumentsJson: "{}" }]);
        if (requests.length === 3) {
          toolRequest.resolve();
          await reportOverflow.promise;
          return {
            kind: "failure",
            errorKind: "context-overflow",
            error: "context length exceeded",
            requestTrace: [],
          };
        }
        return finalResponse(state, "Done");
      },
      async compactHistory(_, history, progress) {
        summaries++;
        progress?.("Prepared");
        await finishSummary.promise;
        return summarize(history);
      },
    });
    options.toolExecutor.execute = async () => createToolExecutionTextOutput(output);
    options.persistToolOutputArchive = async ({ content }) => {
      archived.push(content);
      return finishArchive.promise;
    };
    const runtime = new AgentRuntime({ ...options, contextLength: 1000 });
    await runtime.submitUserTurn("Start");
    const turn = runtime.submitUserTurn("Read");
    await toolRequest.promise;
    if (status === "ready") {
      finishSummary.resolve();
      await expect
        .poll(() =>
          runtime.drainEvents().some((event) => event.kind === "background-compaction-completed"),
        )
        .toBe(true);
    }
    reportOverflow.resolve();
    if (status === "running") {
      await expect.poll(() => runtime.compactionText()).toBe("Prepared");
      finishSummary.resolve();
    }
    await expect.poll(() => archived.length).toBe(1);
    await runtime.poll();
    expect(requests).toHaveLength(3);
    finishArchive.resolve(archive);
    expect((await turn).kind).toBe("completed");
    expect(summaries).toBe(1);
    expect(requests).toHaveLength(4);
    expect(archived).toEqual([output]);
    expect(requests[2]?.at(-1)).toMatchObject({ role: "tool", content: output });
    expect(requests[3]).toMatchObject([
      { role: "user", content: expect.stringContaining("Start") },
      { role: "user", content: expect.stringContaining("Prepared summary") },
      { role: "user", content: expect.stringContaining("Read") },
      { role: "assistant", tool_calls: [{ id: "read" }] },
      { role: "tool", tool_call_id: "read", content: expect.stringContaining(archive) },
    ]);
    expect(JSON.stringify(requests[3]).length).toBeLessThan(output.length);
    expect(llmMessageTextContent(runtime.history().at(-2)!.content)).toBe(output);
  },
);

test("direct approval completion schedules idle compaction once at the background threshold", async () => {
  const prefixes: string[][] = [];
  const options = createScriptedRuntimeOptions({
    async startToolAgentRound(_, state) {
      if (!state.steps)
        return toolCalls(state, [
          { id: "remove", name: "delete_file", argumentsJson: '{"path":"old.md"}' },
        ]);
      const response = finalResponse(state, "Done");
      response.result.usage = { inputTokens: 650, outputTokens: 1, totalTokens: 651 };
      return response;
    },
    async compactHistory(_, history) {
      prefixes.push(history.map((message) => message.role));
      return summarize(history);
    },
  });
  const runtime = new AgentRuntime({ ...options, contextLength: 1000 });
  expect((await runtime.submitUserTurn("Remove old file")).kind).toBe("requires-approval");
  expect((await runtime.resumePendingApproval({ kind: "allow" })).kind).toBe("completed");
  expect(runtime.isBusy()).toBe(false);
  expect(runtime.takeCompletedTurnResult()).toBeUndefined();
  await expect
    .poll(() =>
      runtime.drainEvents().filter((event) => event.kind === "background-compaction-completed"),
    )
    .toHaveLength(1);
  expect(prefixes).toEqual([["user", "assistant", "tool", "assistant"]]);
});

test.each(["rewind", "shutdown", "manual", "rebind"] as const)(
  "a late fork cannot commit after %s",
  async (action) => {
    const { runtime, gate, started } = session();
    await runtime.submitUserTurn("Original");
    const signal = await started.promise;
    if (action === "rewind") runtime.replaceHistory([]);
    if (action === "shutdown") await runtime.shutdown();
    if (action === "manual") await runtime.runForegroundCompaction();
    if (action === "rebind") runtime.replaceHostOptions(createScriptedRuntimeOptions({}));
    expect(signal.aborted).toBe(true);
    gate.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.drainEvents().some((e) => e.kind === "background-compaction-completed")).toBe(
      false,
    );
  },
);

test("a silent failure leaves foreground recovery available", async () => {
  const { runtime, gate, started, forks } = session("failure");
  await runtime.submitUserTurn("Original");
  await started.promise;
  gate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  expect(
    runtime
      .drainEvents()
      .some(
        (e) =>
          e.kind === "background-compaction-completed" ||
          e.kind === "update-pending-assistant-compaction",
      ),
  ).toBe(false);
  await runtime.submitUserTurn("Edit");
  expect((await runtime.submitUserTurn("Next")).kind).toBe("completed");
  expect(forks.map((prefix) => prefix.length)).toEqual([2, 4]);
});

test("disabling background work preserves foreground compaction", async () => {
  const { runtime, forks } = session("threshold", false);
  await runtime.submitUserTurn("Original");
  await runtime.submitUserTurn("Edit");
  expect(forks).toHaveLength(0);
  await runtime.submitUserTurn("Next");
  expect(forks.map((prefix) => prefix.length)).toEqual([4]);
});
