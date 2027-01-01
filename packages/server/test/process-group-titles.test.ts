import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  setLlmFetchTransportOverrideForTests,
  type ProcessGroupTitleInput,
} from "@spiritagent/agent-core";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { ProcessGroupTitleService } from "../src/process-group-title-service.js";
import { sessionFixture, turnManager } from "./session-fixture.js";
import { isTitleRequest, titleResponse, response } from "./model-responses.js";
import { readUsage } from "./daemon-data.js";

afterEach(() => vi.useRealTimers());

function fixture() {
  vi.useFakeTimers();
  const sample = vi.fn(
    async (_input: ProcessGroupTitleInput, _signal: AbortSignal): Promise<string | null> =>
      "Review files",
  );
  const publish = vi.fn();
  const sequence = vi.fn(() => 1);
  const service = new ProcessGroupTitleService({
    read: () => [],
    sequence,
    capture: () => sample,
    publish,
  });
  const add = (id: string, name = "read_file", parentToolCallId?: string) =>
    service.observe({
      kind: "tool-call-started",
      toolCallId: id,
      toolName: name,
      ...(parentToolCallId ? { parentToolCallId } : {}),
      request: { path: "src/" + id, content: "not a hint" },
    });
  return { service, sample, publish, add, sequence };
}

test("coalesces changes behind a single flight then seals against the whole group", async () => {
  const { service, sample, publish, add } = fixture();
  let resolve!: (title: string) => void;
  sample.mockReturnValueOnce(
    new Promise<string>((done) => {
      resolve = done;
    }),
  );
  add("a");
  await vi.advanceTimersByTimeAsync(500);
  add("b");
  await vi.advanceTimersByTimeAsync(700);
  expect(sample).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(sample.mock.calls[0]?.[0]).toEqual({
    actions: ["read_file a", "read_file b"],
    final: false,
  });
  add("c");
  add("c");
  expect(sample.mock.calls[0]?.[0].actions).toEqual(["read_file a", "read_file b"]);
  await vi.advanceTimersByTimeAsync(2000);
  service.observe({ kind: "assistant-chunk", text: "Summary" });
  service.finish();
  expect(sample).toHaveBeenCalledTimes(1);
  sample.mockResolvedValueOnce("Inspect the changes");
  resolve("Check files");
  await vi.advanceTimersByTimeAsync(0);
  expect(sample.mock.calls[1]?.[0]).toEqual({
    actions: ["read_file a", "read_file b", "read_file c"],
    previous: "Check files",
    final: true,
  });
  expect(publish).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls[0]?.[0]).toMatchObject({ firstCallId: "a", throughCallId: "b" });
  expect(service.titles).toEqual([
    { sequence: 1, firstCallId: "a", throughCallId: "c", title: "Inspect the changes" },
  ]);
});

test("background handoff and polling extend the original title without sealing it", async () => {
  const { service, sample, add, sequence } = fixture();
  add("first");
  await vi.advanceTimersByTimeAsync(800);
  sequence.mockReturnValue(3);
  add("exec", "execute");
  add("edit", "edit_file", "exec");
  const task = {
    version: 1,
    id: "task",
    kind: "execute",
    runtimeId: "main",
    toolCallId: "exec",
    input: "check()",
    argumentsJson: "{}",
    owner: { id: "owner", pid: 1 },
    ownerSessionId: "session",
    status: "running",
    background: true,
    outputPath: "task.log",
    startedAtUnixMs: 1,
    updatedAtUnixMs: 2,
    elapsedMs: 1,
  } as const;
  service.observe({ kind: "background-task-changed", task });
  add("poll", "execute");
  add("wait", "delay", "poll");
  await vi.advanceTimersByTimeAsync(800);
  expect(sample).toHaveBeenCalledTimes(2);
  expect(sample.mock.calls.at(-1)?.[0].final).toBe(false);
  expect(service.titles).toMatchObject([{ firstCallId: "first", throughCallId: "wait" }]);
  expect(sample.mock.calls.at(-1)?.[0].previous).toBe("Review files");
  sample.mockResolvedValueOnce("Update files");
  service.observe({
    kind: "background-task-changed",
    task: { ...task, status: "completed", endedAtUnixMs: 3 },
  });
  service.finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(service.titles).toEqual([
    { sequence: 1, firstCallId: "first", throughCallId: "wait", title: "Update files" },
  ]);
});

function pollingFixture() {
  const context = fixture();
  context.add("exec", "execute");
  context.add("first", "read_file", "exec");
  context.add("poll", "execute");
  context.add("wait", "delay", "poll");
  return context;
}

test("late children inserted before a wait keep the original five-second deadline", async () => {
  const { sample, add } = pollingFixture();
  for (let i = 1; i <= 9; i++) {
    await vi.advanceTimersByTimeAsync(500);
    add(String(i), "read_file", "exec");
  }
  await vi.advanceTimersByTimeAsync(499);
  expect(sample).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(sample).toHaveBeenCalledTimes(1);
  expect(sample.mock.calls[0]?.[0].actions.slice(-2)).toEqual(["read_file 9", "delay wait"]);
});

test("late children coalesce behind the pending final title after assistant text", async () => {
  const { service, sample, add } = pollingFixture();
  let resolve!: (title: string) => void;
  sample.mockReturnValueOnce(
    new Promise<string>((done) => {
      resolve = done;
    }),
  );
  service.observe({ kind: "assistant-chunk", text: "Summary" });
  expect(sample.mock.calls[0]?.[0].final).toBe(true);
  add("second", "read_file", "exec");
  add("third", "read_file", "exec");
  service.finish();
  expect(sample).toHaveBeenCalledTimes(1);
  expect(sample.mock.calls[0]?.[1].aborted).toBe(false);
  resolve("Check files");
  await vi.advanceTimersByTimeAsync(0);
  expect(sample).toHaveBeenCalledTimes(2);
  expect(sample.mock.calls[1]?.[0]).toEqual({
    actions: ["read_file first", "read_file second", "read_file third", "delay wait"],
    previous: "Check files",
    final: true,
  });
});

test("a confirmed subagent splitting a group cancels its pending title", async () => {
  const { service, sample, add, publish } = fixture();
  add("first");
  add("thread", "tool_call");
  add("last");
  vi.advanceTimersByTime(800);
  service.confirmSubagent("thread");
  expect(sample.mock.calls[0]?.[1].aborted).toBe(true);
  service.finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(service.titles.map((title) => title.throughCallId)).toEqual(["first", "last"]);
});

test("places delayed children next to their parent and ignores children from a previous turn", () => {
  const { service, sample, add } = fixture();
  add("old", "execute");
  service.finish();
  add("current", "execute");
  add("first", "read_file", "current");
  add("tail");
  add("old-child", "read_file", "old");
  service.observe({
    kind: "tool-execution-finished",
    execution: {
      toolCallId: "old-child",
      toolName: "read_file",
      request: {},
      output: "",
      failed: false,
    },
  });
  add("second", "read_file", "current");
  service.finish();
  expect(sample.mock.calls.map(([input]) => input.actions)).toEqual([
    ["read_file first", "read_file second", "read_file tail"],
  ]);
});

test("only confirmed child threads split groups, even when the parent events were queued", () => {
  const { service, sample, add } = fixture();
  add("first");
  add("thread", "tool_call");
  service.confirmSubagent("thread");
  add("unconfirmed", "tool_call");
  service.confirmSubagent("queued");
  add("queued", "tool_call");
  add("last");
  service.finish();
  expect(sample.mock.calls.map(([input]) => input.actions)).toEqual([
    ["read_file first"],
    ["tool_call unconfirmed"],
    ["read_file last"],
  ]);
});

test("a declared media card splits groups even without output, while an attached image alone does not", () => {
  const { service, sample, add } = fixture();
  add("first");
  service.observe({
    kind: "tool-call-started",
    toolName: "tool_call",
    toolCallId: "media",
    request: {
      kind: "lazyToolGateway",
      name: "tool_call",
      argumentsJson: JSON.stringify({ provider: "mcp", server: "graphics", tool: "draw" }),
      mcpToolCard: { action: "create", title: "Diagram", artifact: "image" },
    },
  });
  add("document");
  service.observe({
    kind: "tool-execution-finished",
    execution: {
      toolCallId: "document",
      toolName: "read_file",
      request: {},
      output: "",
      failed: false,
      artifacts: [{ kind: "image", path: "diagram.png" }],
    },
  });
  add("last");
  service.finish();
  expect(sample.mock.calls.map(([input]) => input.actions)).toEqual([
    ["read_file first"],
    ["read_file document", "read_file last"],
  ]);
});

test("a non-cooperative live sample cannot block the final title or replace it after timeout", async () => {
  const { service, sample, publish, add } = fixture();
  let resolve!: (title: string) => void;
  sample.mockReturnValueOnce(
    new Promise<string>((done) => {
      resolve = done;
    }),
  );
  add("a");
  await vi.advanceTimersByTimeAsync(800);
  service.finish();
  await vi.advanceTimersByTimeAsync(30000);
  expect(sample.mock.calls[0]?.[1].aborted).toBe(true);
  expect(sample.mock.calls[1]?.[0].final).toBe(true);
  resolve("Too late");
  await vi.advanceTimersByTimeAsync(1);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(service.titles[0]?.title).toBe("Review files");
});

test("a reused call ID has independent hints and titles even if the earlier summary arrives last", async () => {
  const { service, sample, add, sequence } = fixture();
  let resolve!: (title: string) => void;
  sample
    .mockResolvedValueOnce("First live")
    .mockReturnValueOnce(
      new Promise<string>((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValueOnce("Second");
  add("reused");
  await vi.advanceTimersByTimeAsync(800);
  service.finish();
  sequence.mockReturnValue(2);
  add("reused");
  service.finish();
  await vi.advanceTimersByTimeAsync(1);
  expect(sample.mock.calls[1]?.[0].previous).toBe("First live");
  expect(sample.mock.calls[2]?.[0].previous).toBeUndefined();
  resolve("First summary");
  await vi.advanceTimersByTimeAsync(1);
  expect(service.titles.map(({ sequence, title }) => [sequence, title])).toEqual([
    [1, "First summary"],
    [2, "Second"],
  ]);
});

test("bounds the wait during a burst, preserves an accurate title and skips internal activity", async () => {
  const { service, add, sample } = fixture();
  add("ignored", "todo_write");
  service.observe({ kind: "update-pending-assistant-thinking", text: "reasoning" });
  await vi.advanceTimersByTimeAsync(6000);
  expect(sample).not.toHaveBeenCalled();
  for (let i = 0; i < 10; i++) {
    add(String(i));
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(sample).toHaveBeenCalledTimes(1);
  sample.mockResolvedValueOnce(null);
  service.finish();
  await vi.advanceTimersByTimeAsync(1);
  expect(sample).toHaveBeenCalledTimes(2);
  expect(service.titles[0]?.title).toBe("Review files");
});

test("a history replacement discards even a late non-cooperative summary", async () => {
  const { service, add, sample, publish } = fixture();
  add("file");
  service.finish();
  service.reload();
  expect(sample.mock.calls[0]?.[1].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(publish).not.toHaveBeenCalled();
});

test("a desktop turn forks a valid tool prefix and reloads its summary without another request", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  await writeFile(join(workspaceRoot, "example.txt"), "Example");
  const { manager, turn } = turnManager(dataDir);
  const agents: Record<string, unknown>[] = [];
  const samples: Record<string, unknown>[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (body.tool_choice === "none") {
      samples.push(body);
      return titleResponse("Inspect the example");
    }
    if (isTitleRequest(body)) return titleResponse("Example");
    agents.push(body);
    return agents.length === 1
      ? response("", {
          id: "inspect",
          name: "execute",
          arguments: {
            code: 'return await tools.read_file({path:"example.txt"})',
            background: { type: false },
          },
        })
      : response("Read the file.");
  });
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "Example",
  });
  await turn(sessionId, { text: "Read the example" });
  await vi.waitFor(
    () =>
      expect(manager.snapshot(sessionId).processGroupTitles?.[0]?.title).toBe(
        "Inspect the example",
      ),
    { timeout: 5000 },
  );
  const titles = manager.snapshot(sessionId).processGroupTitles;
  expect(samples.at(-1)?.tools).toEqual(agents.at(-1)?.tools);
  expect((samples.at(-1)!.messages as unknown[]).slice(0, -1)).toEqual(agents.at(-1)?.messages);
  expect(readUsage(dataDir).some((row) => row.purpose === "process-group-title")).toBe(true);
  const store = openSessionStore(dataDir);
  expect(store.readProcessGroupTitles(sessionId)).toEqual(titles);
  expect(JSON.stringify(store.readArchive(sessionId))).not.toContain("Inspect the example");
  const count = samples.length;
  await manager.closeSession(sessionId);
  await manager.createSession({ workspaceRoot, sessionId, hostKind: "desktop" });
  expect(manager.snapshot(sessionId).processGroupTitles).toEqual(titles);
  expect(samples.length).toBe(count);
});
