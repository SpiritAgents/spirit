import { executeResponse, scriptedRuntime } from "./runtime-fixture.js";
import { response } from "./model-responses.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { readdir, readFile, writeFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi, onTestFinished } from "vitest";

import { sessionFixture, turnManager } from "./session-fixture.js";
import { StreamDiagnostics } from "../src/stream-diagnostics.js";
import { streamLog, StreamLog } from "../src/stream-log.js";
import { observeResponse, TransportStats } from "../src/stream-transport.js";

async function records(dir: string) {
  await streamLog(dir).flush();
  const path = join(dir, "logs", "stream-diagnostics");
  const content = (
    await Promise.all(
      (await readdir(path))
        .filter((name) => name.endsWith(".jsonl"))
        .sort()
        .map((name) => readFile(join(path, name), "utf8")),
    )
  ).join("");
  expect(content).not.toMatch(/private-|fixture-key/);
  return content
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

it.each([true, false])(
  "correlates a real daemon turn through the SDK and runtime (terminal frame %s)",
  async (terminal) => {
    const server = createServer((req, res) => {
      req.resume();
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const message = { type: "message", id: "m1", role: "assistant", content: [] };
      const events = [
        {
          type: "response.created",
          response: { id: "resp_test", created_at: 1, model: "fixture-model" },
        },
        { type: "response.output_item.added", output_index: 0, item: message },
        {
          type: "response.output_text.delta",
          item_id: "m1",
          output_index: 0,
          content_index: 0,
          delta: "private-output",
        },
        { type: "response.output_item.done", output_index: 0, item: message },
        ...(terminal
          ? [
              {
                type: "response.completed",
                response: {
                  id: "resp_test",
                  status: "completed",
                  usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
                },
              },
            ]
          : [
              {
                type: "response.output_item.added",
                output_index: 1,
                item: {
                  id: "fc_1",
                  type: "function_call",
                  call_id: "private-call",
                  name: "execute",
                  arguments: "",
                },
              },
              {
                type: "response.function_call_arguments.delta",
                item_id: "fc_1",
                output_index: 1,
                delta: '{"code":"private-code(',
              },
            ]),
      ];
      res.end(
        events.map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(() => {
      server.closeAllConnections();
      server.close();
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    const baseUrl = "http://127.0.0.1:" + address.port + "/v1";
    const { dataDir, workspaceRoot } = await sessionFixture({
      schemaVersion: 1,
      providers: [
        {
          id: "fixture",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "responses", baseUrl },
          credentials: { apiKey: { value: "fixture-key" } },
          manualModels: [{ name: "fixture-model" }],
        },
      ],
      activeModel: { providerId: "fixture", name: "fixture-model" },
    });
    const { manager, turn } = turnManager(dataDir);
    const { sessionId } = await manager.createSession({
      workspaceRoot,
      hostKind: "cli",
      title: "Diagnostic fixture",
    });
    await turn(sessionId, { text: "private-prompt" });
    const lines = (await records(dataDir)).filter((line) => line.purpose === "agent");
    expect(lines.map((l) => l.kind)).toEqual(["start", "end"]);
    const end = lines[1];
    expect(end).toMatchObject({
      sessionId,
      requestId: lines[0].requestId,
      attempt: 1,
      hasUsage: terminal,
      finishReason: terminal ? "stop" : "other",
      transport: { status: 200, terminal: terminal ? "response.completed" : "" },
    });
    expect(end.transport.bytes).toBeGreaterThan(0);
    expect(end.sdk.total).toBeGreaterThan(0);
    expect(end.provider.total).toBeGreaterThan(0);
    expect(end.queue.consumed).toBeGreaterThan(0);
    expect(end.queue.consumed).toBe(end.queue.enqueued);
    if (!terminal)
      expect(end.tools).toMatchObject([
        { execute: true, jsonValid: false, complete: false, dispatched: false },
      ]);
  },
);

it("preserves split SSE frames, unknown categories, bytes, and downstream cancellation", async () => {
  const body = ": ping\r\n\r\nevent: private-event\r\ndata: private-data\r\n\r\ndata: [DONE]\n\n";
  const encoder = new TextEncoder();
  const cancelled = vi.fn();
  const original = new Response(
    new ReadableStream({
      start(c) {
        for (const char of body) c.enqueue(encoder.encode(char));
      },
      cancel: cancelled,
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
  const stats = new TransportStats();
  const reader = observeResponse(original, stats).body!.getReader();
  const decoder = new TextDecoder();
  let actual = "";
  while (actual.length < body.length) actual += decoder.decode((await reader.read()).value);
  await reader.cancel();
  expect(cancelled).toHaveBeenCalledOnce();
  expect(actual).toBe(body);
  expect(stats.frames).toEqual({ comment: 1, other: 1, done: 1 });
  expect(JSON.stringify(stats)).not.toContain("private");
});

it("samples a blocked pump independently and keeps timeout decisions and fork identity separate", async () => {
  const { dataDir } = await sessionFixture();
  const session = new StreamDiagnostics(dataDir, "session");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try {
    const trace = session.begin({}, "agent");
    session.poll("refresh-caches");
    trace.enqueue({ kind: "assistant-chunk", text: "private-text" });
    trace.check("pending-raw-events", 120000);
    const fork = session.provider("composer-prediction").request;
    fork.close("completed");
    vi.advanceTimersByTime(65000);
    const live = await records(dataDir);
    expect(live.filter((row) => row.kind === "sample")).toHaveLength(13);
    expect(live.at(-1)).toMatchObject({
      poll: { phase: "refresh-caches" },
      queue: { enqueued: 1, consumed: 0 },
      timeout: { decision: "pending-raw-events" },
    });
    expect(live[1].requestId).not.toEqual(live[0].requestId);
    trace.check("expired", 120000, 120001);
    trace.close("cancelled");
    expect((await records(dataDir)).at(-1).outcome).toBe("timeout");
  } finally {
    vi.useRealTimers();
  }
});

it("expires only diagnostic logs and tolerates an unavailable log directory", async () => {
  const { dataDir } = await sessionFixture();
  const old = join(dataDir, "stream-1600000000000-1.jsonl");
  await writeFile(old, "");
  await utimes(old, 0, 0);
  const log = new StreamLog(dataDir);
  log.append("{}\n");
  await log.flush();
  expect(await readdir(dataDir)).not.toContain("stream-1600000000000-1.jsonl");
  const unavailable = new StreamLog(join(dataDir, "config.json"));
  unavailable.append("{}\n");
  await unavailable.flush();
  expect(JSON.parse(await readFile(join(dataDir, "config.json"), "utf8")).schemaVersion).toBe(1);
});

it("links dispatched tool rounds and separates the summary request", async () => {
  const fixture = await sessionFixture();
  const { runtime } = await scriptedRuntime(fixture, [
    executeResponse("private-call", "return 42"),
    response("Done"),
    response(JSON.stringify({ summary: "Done" })),
  ]);
  await runtime.startUserTurnStreaming("private-task");
  expect((await runtime.waitForCompletedTurnResult()).kind).toBe("completed");
  await runtime.runForegroundCompaction();
  const all = await records(fixture.dataDir);
  const ends = all.filter((row) => row.kind === "end");
  expect(ends.map((e) => e.purpose)).toEqual(["agent", "agent", "compaction-summary"]);
  expect(ends[1]).toMatchObject({ turnId: ends[0].turnId, roundId: 2 });
  expect(ends[0].tools).toMatchObject([{ execute: true, complete: true }]);
  expect(
    ends[0].tools[0].dispatched ||
      all.some(
        (row) =>
          row.kind === "dispatch" && row.requestId === ends[0].requestId && row.toolIndex === 0,
      ),
  ).toBe(true);
});
