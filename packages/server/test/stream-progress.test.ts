import { getEventListeners } from "node:events";
import { expect, it, onTestFinished, vi } from "vitest";
import type { JsonObject } from "@spiritagent/provider";
import { observingFetch, StreamDiagnostics } from "../src/stream-diagnostics.js";
import { streamLog } from "../src/stream-log.js";

function fixture() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const session = new StreamDiagnostics("fixture", "session");
  const append = vi.spyOn(streamLog("fixture"), "append").mockImplementation(() => {});
  onTestFinished(() => {
    session.dispose();
    append.mockRestore();
    vi.useRealTimers();
  });
  return {
    session,
    records() {
      return append.mock.calls.map(([line]) => {
        expect(line).not.toContain("private");
        return JSON.parse(line);
      });
    },
  };
}

const preview = {
  type: "tool-call-preview",
  toolCallId: "private-id",
  toolName: "execute",
} as const;

it("samples repeated deltas and whitespace from the latest cumulative preview", () => {
  const { session, records } = fixture();
  const request = session.begin({}, "agent");
  let args = '{"private":"';
  for (let i = 0; i < 5000; i++) {
    args += "private ";
    request.record({ ...preview, argumentsJson: args });
  }
  vi.advanceTimersByTime(5000);
  request.record({ ...preview, argumentsJson: args + '" }', done: true });
  request.close("cancelled");
  expect(records().slice(1)).toMatchObject([
    { tools: [{ chars: args.length, repeats: 128, whitespace: 5000, jsonValid: false }] },
    { tools: [{ newChars: 3, newWhitespace: 1, repeats: 0, jsonValid: true }] },
  ]);
});

it("uses corrected raw or structured final arguments and leaves unavailable JSON validity unknown", () => {
  const { session, records } = fixture();
  const request = session.begin({}, "agent");
  request.record({ ...preview, argumentsJson: "{   " });
  const cycle: JsonObject = {};
  cycle.private = cycle;
  request.record({
    type: "finish",
    result: {
      finishReason: "tool-calls",
      usage: { inputTokens: 1, outputTokens: 1 },
      assistant: {
        role: "assistant",
        content: [],
        toolCalls: [
          { id: preview.toolCallId, name: "execute", arguments: {}, rawArguments: "{ } " },
          { id: "private-2", name: "execute", arguments: { input: "private" } },
          { id: "private-3", name: "execute", arguments: cycle },
        ],
      },
    },
  });
  request.close("completed");
  const tools = records().at(-1).tools;
  expect(tools).toMatchObject([
    { chars: 4, whitespace: 2, complete: true, jsonValid: true },
    { chars: '{"input":"private"}'.length, complete: true, jsonValid: true },
    { complete: true },
  ]);
  expect(tools[2].jsonValid).toBeUndefined();
});

it("closes stalled independent requests on abort and disposal without waiting for next()", () => {
  const { session, records } = fixture();
  const first = new AbortController();
  const second = new AbortController();
  const foreground = session.begin({}, "agent");
  const fork = session.provider("composer-prediction", first.signal).request;
  const other = session.provider("session-title", second.signal).request;
  const stalled = fork.observe({
    [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }),
  });
  void stalled[Symbol.asyncIterator]().next();
  first.abort();
  expect(fork.closed).toBe(true);
  expect(other.closed).toBe(false);
  expect(foreground.closed).toBe(false);
  session.dispose();
  expect(getEventListeners(first.signal, "abort")).toHaveLength(0);
  expect(getEventListeners(second.signal, "abort")).toHaveLength(0);
  second.abort();
  fork.close("failed");
  vi.advanceTimersByTime(65000);
  expect(records().filter((row) => row.kind !== "start")).toMatchObject([
    { requestId: fork.requestId, kind: "end", outcome: "cancelled" },
    { requestId: foreground.requestId, kind: "end", outcome: "cancelled" },
    { requestId: other.requestId, kind: "end", outcome: "cancelled" },
  ]);
});

it("attributes task delivery only to the active round, including after silent cancellation", () => {
  const { session, records } = fixture();
  const notify = () =>
    session.event({
      kind: "background-task-notification",
      restored: false,
      content: "private-content",
      task: {
        version: 1,
        id: "private-task",
        runtimeId: "runtime",
        toolCallId: "private-id",
        kind: "execute",
        input: "private-input",
        argumentsJson: "{}",
        owner: { id: "owner", pid: 1 },
        ownerSessionId: "session",
        status: "completed",
        background: true,
        outputPath: "private-path",
        startedAtUnixMs: 1,
        updatedAtUnixMs: 2,
        elapsedMs: 1,
      },
    });
  const first = session.begin({}, "agent");
  notify();
  first.close("cancelled");
  notify();
  session.begin({}, "agent").close("completed");
  expect(records().filter((row) => row.kind === "end")).toMatchObject([
    { trigger: "background-notification", outcome: "cancelled" },
    { trigger: "turn", outcome: "completed" },
  ]);
});

it("keeps out-of-order auxiliary fetches separate from SSE attempts", async () => {
  const { session, records } = fixture();
  const request = session.begin({}, "agent");
  let resolveUpload!: (response: Response) => void;
  const upload = new Promise<Response>((resolve) => {
    resolveUpload = resolve;
  });
  const fetch = observingFetch(async (input) => {
    if (input === "private-upload") return upload;
    if (input === "private-failure") throw new Error("private-error");
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  let pending!: Promise<Response>;
  let stream!: Promise<Response>;
  let failure!: Promise<Response>;
  request.run(() => {
    pending = fetch("private-upload");
    stream = fetch("private-stream");
    failure = fetch("private-failure");
  });
  await expect(failure).rejects.toThrow("private-error");
  const response = await stream;
  resolveUpload(new Response(null, { status: 403 }));
  expect((await pending).status).toBe(403);
  await response.text();
  request.close("completed");
  expect(records().slice(1)).toMatchObject([
    { kind: "http", httpId: 3, state: "fetch-error" },
    { kind: "http", httpId: 1, state: "headers", status: 403 },
    {
      kind: "end",
      attempt: 1,
      http: { started: 3, pending: 0, failed: 1, nonStream: 1 },
      transport: { httpId: 2, status: 200, terminal: "done", state: "eof" },
    },
  ]);
});
