import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryBackgroundTaskStore } from "../test-support/memory-background-task-store.js";

vi.mock("@spiritagent/code-mode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spiritagent/code-mode")>();
  return {
    ...actual,
    executeCodeMode: async (options: Parameters<typeof actual.executeCodeMode>[0]) => {
      const parsed = JSON.parse(options.code) as {
        tool: string;
        args?: Record<string, unknown>;
      };
      const controller = new AbortController();
      const signal = options.signal ?? controller.signal;
      const result = await options.invokeTool({
        callId: 1,
        canonicalName: parsed.tool,
        jsPath: parsed.tool,
        args: parsed.args ?? {},
        signal,
        setTimerPaused: () => {},
      });
      if (!result.ok) {
        return {
          ok: false,
          formattedText: `Error: ${result.error}`,
          error: result.error,
          logs: [],
          images: [],
          toolCalls: [],
        };
      }
      const text =
        typeof result.value === "string" ? result.value : JSON.stringify(result.value ?? null);
      return {
        ok: true,
        value: result.value,
        formattedText: text,
        logs: [],
        images: [],
        toolCalls: [],
      };
    },
  };
});
import {
  createToolExecutionTextOutput,
  llmMessageTextContent,
  type ToolAgentRoundCompletion,
  type ToolCallRequest,
  type ToolRequestExecutionMetadata,
} from "../ports.js";
import { AgentRuntime } from "../runtime.js";
import {
  HostExecutor,
  createDeferred,
  createScriptedRuntimeOptions,
  finalResponse,
  toolCalls,
  type ScriptedState,
  type ScriptedToolRequest,
} from "../test-support/scripted-runtime-harness.js";
import { SessionTaskManager, waitForTaskDelay } from "./session-tasks.js";

function fixture() {
  const store = new MemoryBackgroundTaskStore();
  const { records, outputs } = store;
  const errors = vi.fn();
  const manager = new SessionTaskManager({ ownerSessionId: "test", store, onError: errors });
  const scope = { runtimeId: "main" };
  const input = {
    runtimeId: "main",
    toolCallId: "call",
    kind: "execute" as const,
    input: "build",
    argumentsJson: "{}",
  };
  const done = { output: createToolExecutionTextOutput("done"), exitCode: 0 };
  return { manager, store, records, outputs, errors, scope, input, done };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
});
afterEach(() => vi.useRealTimers());

describe("session task lifecycle", () => {
  it.each(["stopping", "stopped"] as const)(
    "rejects descendants launched while their parent is %s",
    async (status) => {
      const { manager, input, scope, done } = fixture();
      const parent = await manager.launch(input, async (context) => {
        await waitForTaskDelay(60, context.signal);
        return done;
      });
      await manager.initialResult(parent, scope, { delay: 0 });
      const stopping = manager.stop(parent, scope);
      if (status === "stopped") await stopping;
      await expect(
        manager.launch({ ...input, runtimeId: "child", parentTaskId: parent }, async () => done),
      ).rejects.toThrow("Parent task is no longer active");
      await stopping;
    },
  );

  it("does not start work cancelled while its task record is being created", async () => {
    const { manager, store, input, scope, done } = fixture();
    const create = store.create.bind(store);
    let release!: () => void;
    store.create = async (value) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return create(value);
    };
    const foreground = new AbortController();
    const run = vi.fn(async () => done);
    const launching = manager.launch(input, run, foreground.signal);
    foreground.abort(new Error("Turn cancelled."));
    release();
    const id = await launching;
    expect(await manager.initialResult(id, scope, { type: false })).toMatchObject({
      kind: "completed",
      record: { status: "stopped" },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("waits for in-flight task creation before completing shutdown", async () => {
    const { manager, store, input, done } = fixture();
    const create = store.create.bind(store);
    let release!: () => void;
    store.create = async (value) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return create(value);
    };
    const run = vi.fn(async () => done);
    const launching = manager.launch(input, run);
    let closed = false;
    const closing = manager.shutdown().then(() => {
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toBe(false);
    release();
    await launching;
    await closing;
    expect(manager.records()[0]?.status).toBe("stopped");
    expect(run).not.toHaveBeenCalled();
  });

  it("waits for a child's in-flight creation when stopping its parent task", async () => {
    const { manager, store, input, scope, done } = fixture();
    const parent = await manager.launch(input, async (context) => {
      await waitForTaskDelay(60, context.signal);
      return done;
    });
    await manager.initialResult(parent, scope, { delay: 0 });
    const create = store.create.bind(store);
    let release!: () => void;
    store.create = async (value) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return create(value);
    };
    const launching = manager.launch(
      { ...input, runtimeId: "child", parentTaskId: parent },
      async (context) => {
        await waitForTaskDelay(60, context.signal);
        return done;
      },
    );
    let stopped = false;
    const stopping = manager.stop(parent, scope).then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    release();
    await launching;
    await stopping;
    expect(manager.records().every((record) => record.status === "stopped")).toBe(true);
  });

  it("propagates a child's failure when a late checkpoint makes it active again", async () => {
    const { manager, store, input, done, scope, errors } = fixture();
    const run = async ({ signal }: { signal: AbortSignal }) => {
      await waitForTaskDelay(60, signal);
      return done;
    };
    const parent = await manager.launch(input, run);
    const child = await manager.launch({ ...input, parentTaskId: parent }, run);
    await Promise.all([parent, child].map((id) => manager.initialResult(id, scope, { delay: 0 })));

    await vi.advanceTimersByTimeAsync(1000);
    const saving = createDeferred<void>();
    const resume = createDeferred<void>();
    const save = store.save.bind(store);
    store.save = async (record) => {
      if (record.id === child) {
        saving.resolve();
        await resume.promise;
      }
      await save(record);
    };
    const checkpoint = manager.checkpoint();
    await saving.promise;

    const creation = createDeferred<never>();
    store.create = () => creation.promise;
    const launch = manager.launch({ ...input, parentTaskId: child }, run);
    const stop = manager.stop(child, scope);
    await vi.advanceTimersByTimeAsync(0);
    const failure = new Error("Cannot create task.");
    creation.reject(failure);
    await expect(launch).rejects.toBe(failure);
    await expect(stop).rejects.toMatchObject({ errors: [failure] });
    expect(errors).toHaveBeenCalledWith(expect.any(AggregateError), child);

    resume.resolve();
    await checkpoint;
    await expect(manager.stop(parent, scope)).rejects.toMatchObject({ errors: [failure] });
  });

  it.each([16_384, 16_385])(
    "marks output previews truncated only beyond the limit (%i)",
    async (size) => {
      const { manager, input, scope, outputs, done } = fixture();
      const id = await manager.launch(input, async (context) => {
        await waitForTaskDelay(60, context.signal);
        return done;
      });
      outputs.set(id, "x".repeat(size));
      const result = await manager.initialResult(id, scope, { delay: 0 });
      expect(result).toMatchObject({
        kind: "background",
        outputTail: "x".repeat(16_384),
        outputTruncated: size > 16_384,
      });
      await manager.stop(id, scope);
    },
  );

  it("returns final output without a duplicate notification when work finishes in the initial wait", async () => {
    const { manager, input, done, scope } = fixture();
    const id = await manager.launch(input, async () => {
      await waitForTaskDelay(2);
      return done;
    });
    const initial = manager.initialResult(id, scope);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await initial).toMatchObject({ kind: "completed", result: done });
    expect(manager.pendingNotifications(scope)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("detaches after the default 30 seconds and keeps one terminal notification", async () => {
    const { manager, input, done, scope } = fixture();
    const id = await manager.launch(input, async (context) => {
      await context.writeOutput("before detach");
      await waitForTaskDelay(35, context.signal);
      await context.writeOutput("\nafter detach");
      return done;
    });
    const initial = manager.initialResult(id, scope);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await initial).toMatchObject({ kind: "background", outputTail: "before detach" });
    await manager.stopForeground(scope);
    expect(manager.hasActive(scope)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(manager.pendingNotifications(scope)).toHaveLength(1);
    expect(manager.pendingNotifications(scope)[0]).toMatchObject({
      status: "completed",
      elapsedMs: 35000,
      exitCode: 0,
    });
    await manager.markNotified(id, scope);
    expect(manager.pendingNotifications(scope)).toEqual([]);
  });

  it("keeps explicitly foreground tasks in the foreground regardless of delay", async () => {
    const { manager, input, done, scope } = fixture();
    const id = await manager.launch(input, async (context) => {
      await waitForTaskDelay(60, context.signal);
      return done;
    });
    const initial = manager.initialResult(id, scope, { type: false, delay: 0 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(manager.records()[0]!.background).toBe(false);
    await manager.stopForeground(scope);
    expect(await initial).toMatchObject({ kind: "completed", record: { status: "stopped" } });
    expect(manager.pendingNotifications(scope)).toEqual([]);
  });

  it("waits indefinitely for a task or returns early from a bounded wait with actual elapsed time", async () => {
    const { manager, input, done, scope } = fixture();
    const id = await manager.launch(input, async () => {
      await waitForTaskDelay(5);
      return done;
    });
    await manager.initialResult(id, scope, { delay: 0 });
    const indefinite = manager.delay({ task_id: id }, scope);
    const bounded = manager.delay({ task_id: id, seconds: 100 }, scope);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await indefinite).toMatchObject({ elapsedSeconds: 5, task: { status: "completed" } });
    expect(await bounded).toMatchObject({ elapsedSeconds: 5, task: { status: "completed" } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out a bounded task wait without cancelling the task", async () => {
    const { manager, input, done, scope } = fixture();
    const id = await manager.launch(input, async (context) => {
      await waitForTaskDelay(10, context.signal);
      return done;
    });
    await manager.initialResult(id, scope, { delay: 0 });
    const delay = manager.delay({ task_id: id, seconds: 2 }, scope);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await delay).toMatchObject({ elapsedSeconds: 2, task: { status: "running" } });
    expect(manager.hasActive(scope)).toBe(true);
    await manager.shutdown();
  });

  it("stops owned descendants and rejects sibling task access", async () => {
    const { manager, input, done, scope } = fixture();
    const run = async ({ signal }: { signal: AbortSignal }) => {
      await waitForTaskDelay(100, signal);
      return done;
    };
    const parent = await manager.launch({ ...input, kind: "execute" }, run);
    const child = await manager.launch({ ...input, runtimeId: "child", parentTaskId: parent }, run);
    const grandchild = await manager.launch(
      { ...input, runtimeId: "grandchild", parentTaskId: child },
      run,
    );
    await Promise.all([
      manager.initialResult(parent, scope, { delay: 0 }),
      manager.initialResult(child, scope, { delay: 0 }),
      manager.initialResult(grandchild, scope, { delay: 0 }),
    ]);
    await expect(
      manager.stop(child, { runtimeId: "sibling", parentTaskId: "another-task" }),
    ).rejects.toThrow("another agent");
    expect((await manager.stop(parent, scope)).status).toBe("stopped");
    expect(manager.records().every((record) => record.status === "stopped")).toBe(true);
    expect(manager.pendingNotifications({ runtimeId: "child", parentTaskId: parent })).toHaveLength(
      1,
    );
    expect(manager.pendingNotifications(scope)).toHaveLength(1);
  });

  it.each(["running", "completed"] as const)(
    "uses the latest %s state and original ownership order of restored children",
    async (status) => {
      const { manager, store, input, done, scope } = fixture();
      const run = async ({ signal }: { signal: AbortSignal }) => {
        await waitForTaskDelay(60, signal);
        return done;
      };
      const parent = await manager.launch(input, run);
      await manager.initialResult(parent, scope, { delay: 0 });
      const first = await store.create({ ...input, ownerSessionId: "test" });
      const second = await store.create({ ...input, ownerSessionId: "test", parentTaskId: parent });
      await manager.restore();
      await store.save({ ...first, parentTaskId: parent, status });
      await store.save({ ...second, status });
      await manager.restore();

      if (status === "running") {
        await expect(manager.stop(parent, scope)).rejects.toThrow(
          `Task ${first.id} is owned by another host instance.`,
        );
      } else {
        expect((await manager.stop(parent, scope)).status).toBe("stopped");
      }
      expect(manager.record(first.id, scope).status).toBe(status);
      expect(manager.record(second.id, scope).status).toBe(status);
    },
  );

  it("checkpoints monotonic time rather than wall-clock jumps", async () => {
    const { manager, input, done, scope, records } = fixture();
    const id = await manager.launch(input, async (context) => {
      await waitForTaskDelay(10, context.signal);
      return done;
    });
    await manager.initialResult(id, scope, { delay: 0 });
    await vi.advanceTimersByTimeAsync(2500);
    vi.setSystemTime(Date.now() + 86_400_000);
    await manager.checkpoint();
    expect(records.get(id)!.elapsedMs).toBe(2500);
    await manager.shutdown();
  });

  it("aborts on output IO failure and does not advertise a persisted terminal result", async () => {
    const { manager, input, scope, store, errors, done } = fixture();
    store.appendOutput = async () => {
      throw new Error("output storage full");
    };
    const id = await manager.launch(input, async (context) => {
      await context.writeOutput("result");
      return done;
    });
    await expect(manager.initialResult(id, scope, { type: false })).rejects.toThrow(
      "output storage full",
    );
    expect(errors).toHaveBeenCalledTimes(1);
    expect(manager.pendingNotifications(scope)).toEqual([]);
    expect(manager.hasActive(scope)).toBe(false);
  });

  it("restores notifications without executing work, and marks delivery only after persistence", async () => {
    const { manager, input, done, scope, store } = fixture();
    const id = await manager.launch(input, async () => {
      await waitForTaskDelay(1);
      return done;
    });
    await manager.initialResult(id, scope, { delay: 0 });
    await vi.advanceTimersByTimeAsync(1000);
    const restored = new SessionTaskManager({ ownerSessionId: "test", store, onError: vi.fn() });
    await restored.restore();
    expect(restored.hasActive(scope)).toBe(false);
    expect(restored.pendingNotifications(scope)).toHaveLength(1);
    const save = store.save;
    store.save = async () => {
      throw new Error("cannot persist acknowledgement");
    };
    await expect(restored.markNotified(id, scope)).rejects.toThrow("cannot persist");
    expect(restored.pendingNotifications(scope)).toHaveLength(1);
    store.save = save;
    await restored.markNotified(id, scope);
    expect(restored.pendingNotifications(scope)).toEqual([]);
  });

  it("cancels waits and slices waits longer than the platform timer limit", async () => {
    const { manager, scope } = fixture();
    const cancel = new AbortController();
    const waiting = manager.delay({ seconds: 3_000_000 }, scope, cancel.signal);
    const rejected = expect(waiting).rejects.toThrow("stop waiting");
    await vi.advanceTimersByTimeAsync(1000);
    cancel.abort(new Error("stop waiting"));
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("delivers frozen immutable snapshots to callbacks and isolates returned task records", async () => {
    const store = new MemoryBackgroundTaskStore();
    const observedOutputs: Array<{
      record: import("../background-tasks.js").BackgroundTaskRecord;
      chunk: string;
    }> = [];
    const observedChanges: Array<import("../background-tasks.js").BackgroundTaskRecord> = [];
    const manager = new SessionTaskManager({
      ownerSessionId: "test",
      store,
      onOutput: (record, chunk) => observedOutputs.push({ record, chunk }),
      onChanged: (record) => observedChanges.push(record),
      onError: vi.fn(),
    });
    const scope = { runtimeId: "main" };
    const id = await manager.launch(
      {
        runtimeId: "main",
        toolCallId: "call_immut",
        kind: "execute",
        input: "echo hi",
        argumentsJson: "{}",
      },
      async (context) => {
        await context.writeOutput("chunk-1\n");
        await context.update({ model: "demo::model" }, "blocked");
        await context.writeOutput("chunk-2\n");
        await waitForTaskDelay(2, context.signal);
        return { output: createToolExecutionTextOutput("done"), exitCode: 0 };
      },
    );

    const initial = manager.initialResult(id, scope, { delay: 0 });
    await vi.advanceTimersByTimeAsync(0);
    const bg = await initial;
    expect(bg.kind).toBe("background");

    // Callback records are frozen snapshots and historical snapshots do not drift across updates.
    expect(observedOutputs.length).toBeGreaterThanOrEqual(2);
    const firstOutputRecord = observedOutputs[0]!.record;
    const secondOutputRecord = observedOutputs[1]!.record;
    expect(Object.isFrozen(firstOutputRecord)).toBe(true);
    expect(Object.isFrozen(firstOutputRecord.owner)).toBe(true);
    expect(() => {
      (firstOutputRecord as { status: string }).status = "failed";
    }).toThrow(TypeError);
    expect(() => {
      firstOutputRecord.owner.pid = -1;
    }).toThrow(TypeError);
    expect(firstOutputRecord.status).toBe("running");
    expect(secondOutputRecord.status).toBe("blocked");
    expect(secondOutputRecord.model).toBe("demo::model");
    expect(observedChanges.every((record) => Object.isFrozen(record))).toBe(true);

    // Returned records from query methods are isolated from internal manager state.
    const queried = manager.record(id, scope);
    queried.status = "failed";
    queried.owner.pid = 999_999;
    expect(manager.record(id, scope).status).toBe("blocked");
    expect(manager.record(id, scope).owner.pid).not.toBe(999_999);

    const allRecords = manager.records();
    allRecords[0]!.status = "stopped";
    allRecords[0]!.owner.pid = 888_888;
    expect(manager.record(id, scope).status).toBe("blocked");

    expect(manager.hasPendingNotifications(scope)).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(manager.hasPendingNotifications(scope)).toBe(true);
    expect(manager.hasPendingNotifications({ runtimeId: "other" })).toBe(false);

    const pending = manager.pendingNotifications(scope);
    expect(pending).toHaveLength(1);
    pending[0]!.notificationDelivered = true;
    pending[0]!.owner.pid = 777_777;
    expect(manager.hasPendingNotifications(scope)).toBe(true);
    expect(manager.pendingNotifications(scope)[0]!.notificationDelivered).toBeUndefined();

    await manager.markNotified(id, scope);
    expect(manager.hasPendingNotifications(scope)).toBe(false);
    expect(manager.pendingNotifications(scope)).toEqual([]);
  });
});

function executeCall(
  id: string,
  tool: string,
  args: Record<string, unknown>,
  background?: { type?: boolean; delay?: number },
): ToolCallRequest {
  return {
    id,
    name: "execute",
    argumentsJson: JSON.stringify({
      code: JSON.stringify({ tool, args }),
      ...(background !== undefined ? { background } : {}),
    }),
  };
}

function runtimeFixture(
  script: (state: ScriptedState) => ToolAgentRoundCompletion<ScriptedState>,
  shellSeconds = 2,
) {
  const tasks = fixture();
  class Executor extends HostExecutor {
    metadata = new WeakMap<ScriptedToolRequest, ToolRequestExecutionMetadata>();
    attachRequestMetadata(request: ScriptedToolRequest, metadata: ToolRequestExecutionMetadata) {
      this.metadata.set(request, { ...this.metadata.get(request), ...metadata });
      return request;
    }
    override async execute(request: ScriptedToolRequest) {
      if (request.name !== "shell") return super.execute(request);
      const metadata = this.metadata.get(request);
      await metadata?.onOutputChunk?.("running\n");
      await waitForTaskDelay(shellSeconds, metadata?.signal);
      await metadata?.onOutputChunk?.("complete\n");
      return { ...createToolExecutionTextOutput("shell complete"), execution: { exitCode: 0 } };
    }
  }
  const persisted = vi.fn(async () => {});
  const runtime = new AgentRuntime({
    ...createScriptedRuntimeOptions({
      startToolAgentRound: async (_config, state) => script(state),
    }),
    toolExecutor: new Executor(),
    backgroundTasks: { manager: tasks.manager, scope: tasks.scope, persistHistory: persisted },
  });
  return { ...tasks, runtime, persisted };
}

async function advanceRuntime(
  runtime: AgentRuntime<undefined, ScriptedState, ScriptedToolRequest>,
  milliseconds: number,
) {
  for (let elapsed = 0; elapsed < milliseconds; elapsed += 25) {
    await runtime.poll();
    await vi.advanceTimersByTimeAsync(25);
  }
}

describe("managed tasks in AgentRuntime", () => {
  it.each([{ background: undefined }, { background: { type: false as const } }])(
    "moves a foreground task to the background without completing it",
    async ({ background }) => {
      const { manager, scope, input, done } = fixture();
      const id = await manager.launch(input, async () => {
        await waitForTaskDelay(1);
        return done;
      });
      const initial = manager.initialResult(id, scope, background);
      const moved = await manager.moveToBackground(id, scope);
      expect(moved.background).toBe(true);
      expect(moved.status).toBe("running");
      await expect(initial).resolves.toMatchObject({
        kind: "background",
        record: { id, background: true, status: "running" },
      });
      await vi.advanceTimersByTimeAsync(1100);
      expect(manager.record(id, scope).status).toBe("completed");
      expect(manager.pendingNotifications(scope).map((task) => task.id)).toEqual([id]);
    },
  );

  it.each(["shutdown", "abort", "reset"] as const)(
    "finishes pending notification persistence without starting a model call after %s",
    async (action) => {
      const invoke = vi.fn((state: ScriptedState) => finalResponse(state, "unexpected"));
      const { runtime, manager, store, input, done, scope } = runtimeFixture(invoke);
      const id = await manager.launch(input, async () => {
        await waitForTaskDelay(1);
        return done;
      });
      await manager.initialResult(id, scope, { delay: 0 });
      await vi.advanceTimersByTimeAsync(1000);
      const save = store.save.bind(store);
      let release!: () => void;
      store.save = async (record) => {
        if (record.notificationDelivered) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        await save(record);
      };
      await runtime.startUserTurnStreaming("Inspect the completed task.");
      await vi.advanceTimersByTimeAsync(0);
      expect(release).toBeTypeOf("function");
      let closed = false;
      const closing = (async () => {
        if (action === "shutdown") await runtime.shutdown();
        else {
          runtime.abort();
          if (action === "reset") {
            await manager.cancelOwnedWork();
            await runtime.settlePendingTaskNotifications();
            runtime.replaceHistory([], { retainBackgroundHistory: false });
          }
        }
        closed = true;
      })();
      await vi.advanceTimersByTimeAsync(0);
      try {
        expect(closed).toBe(action === "abort");
      } finally {
        release();
        await closing;
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(invoke).not.toHaveBeenCalled();
      if (action === "reset") expect(runtime.history()).toEqual([]);
      await runtime.shutdown();
    },
  );

  it("starts multiple default-delay calls concurrently before the 30-second handoff", async () => {
    let rounds = 0;
    const { runtime, manager } = runtimeFixture(
      (state) =>
        ++rounds === 1
          ? toolCalls(state, [
              executeCall("first-default", "shell", { command: "first" }),
              executeCall("second-default", "shell", { command: "second" }),
            ])
          : finalResponse(state, "Both started."),
      35,
    );
    await runtime.startUserTurnStreaming("Run two independent tasks.");
    await advanceRuntime(runtime, 1000);
    expect(manager.records()).toHaveLength(2);
    expect(manager.records().every((record) => !record.background)).toBe(true);
    await advanceRuntime(runtime, 29_500);
    expect(manager.records().every((record) => record.background)).toBe(true);
    expect(runtime.takeCompletedTurnResult()).toMatchObject({ assistantText: "Both started." });
    expect(
      runtime
        .history()
        .filter((message) => message.role === "tool")
        .map((message) => message.toolCallId),
    ).toEqual(["first-default", "second-default"]);
    await advanceRuntime(runtime, 5000);
    expect(manager.records().every((record) => record.status === "completed")).toBe(true);
    await runtime.shutdown();
  });

  it("cancels every concurrent foreground task before handoff", async () => {
    let rounds = 0;
    const { runtime, manager } = runtimeFixture(
      (state) =>
        ++rounds === 1
          ? toolCalls(state, [
              executeCall("first-foreground", "shell", { command: "first" }, { type: false }),
              executeCall("second-foreground", "shell", { command: "second" }, { type: false }),
            ])
          : finalResponse(state, "Finished."),
      35,
    );
    await runtime.startUserTurnStreaming("Start the work.");
    await advanceRuntime(runtime, 1000);
    expect(manager.records()).toHaveLength(2);
    runtime.abort();
    await advanceRuntime(runtime, 250);
    expect(
      manager.records().every((record) => record.status === "stopped" && !record.background),
    ).toBe(true);
    expect(rounds).toBe(1);
    await runtime.shutdown();
  });

  it("can stop a task while an earlier call in the same batch waits for it", async () => {
    let rounds = 0;
    const { runtime, manager } = runtimeFixture((state) => {
      if (++rounds === 1)
        return toolCalls(state, [
          executeCall("shell-control", "shell", { command: "work" }, { delay: 0 }),
        ]);
      if (rounds === 2)
        return toolCalls(state, [
          executeCall("wait-control", "delay", { task_id: "task_000000000001", seconds: 60 }),
          executeCall("stop-control", "stop_task", { task_id: "task_000000000001" }),
        ]);
      return finalResponse(state, "Stopped.");
    }, 35);
    await runtime.startUserTurnStreaming("Manage the background task.");
    await advanceRuntime(runtime, 500);
    expect(manager.records()[0]?.status).toBe("stopped");
    expect(runtime.takeCompletedTurnResult()).toMatchObject({ assistantText: "Stopped." });
    expect(
      runtime
        .history()
        .filter((message) => message.role === "tool")
        .map((message) => message.toolCallId),
    ).toEqual(["shell-control", "wait-control", "stop-control"]);
    await runtime.shutdown();
  });

  it("publishes host timing before a delay resolves and records actual elapsed time", async () => {
    let rounds = 0;
    const { runtime } = runtimeFixture((state) =>
      ++rounds === 1
        ? toolCalls(state, [executeCall("delay-ui", "delay", { seconds: 2 })])
        : finalResponse(state, "Finished."),
    );
    await runtime.startUserTurnStreaming("Wait briefly.");
    await advanceRuntime(runtime, 250);
    const started = runtime
      .drainEvents()
      .find((event) => event.kind === "tool-execution-ui-updated");
    expect(started).toMatchObject({
      kind: "tool-execution-ui-updated",
      toolName: "delay",
      hostUi: {
        delay: { deadlineUnixMs: expect.any(Number), startedAtUnixMs: expect.any(Number) },
      },
    });
    const timing = started?.hostUi.delay;
    expect(timing).toBeDefined();
    expect(timing?.deadlineUnixMs).toBe((timing?.startedAtUnixMs ?? 0) + 2000);
    expect(timing?.elapsedMs).toBeUndefined();
    await advanceRuntime(runtime, 2200);
    const finished = runtime
      .drainEvents()
      .filter((event) => event.kind === "tool-execution-finished")
      .find((event) => event.execution.toolName === "delay");
    expect(finished?.execution.toolCallId).toBe(started?.toolCallId);
    expect(finished?.execution.hostUi?.delay?.elapsedMs).toBe(2000);
    await runtime.shutdown();
  });

  it("steers only after every tool result in a batch has been paired", async () => {
    let rounds = 0;
    const { runtime } = runtimeFixture((state) => {
      if (++rounds === 1)
        return toolCalls(state, [
          executeCall("shell-batch", "shell", { command: "build" }, { delay: 0 }),
          executeCall("delay-batch", "delay", { seconds: 3 }),
        ]);
      return finalResponse(state, "Finished.");
    });
    await runtime.startUserTurnStreaming("Build and wait.");
    await advanceRuntime(runtime, 2500);
    expect(
      runtime
        .history()
        .some((message) => llmMessageTextContent(message.content).includes("\ntask_event_id: ")),
    ).toBe(false);
    await advanceRuntime(runtime, 1000);
    expect(runtime.takeCompletedTurnResult()).toMatchObject({ assistantText: "Finished." });
    const history = runtime.history();
    const notice = history.findIndex((message) =>
      llmMessageTextContent(message.content).includes("\ntask_event_id: "),
    );
    expect(notice).toBeGreaterThan(
      history.findIndex(
        (message) => message.role === "tool" && message.toolCallId === "delay-batch",
      ),
    );
    expect(rounds).toBe(2);
    await runtime.shutdown();
  });

  it("aborts a foreground wait without killing an already detached task", async () => {
    let rounds = 0;
    const { runtime, manager } = runtimeFixture((state) => {
      if (++rounds === 1)
        return toolCalls(state, [
          executeCall("shell-abort", "shell", { command: "build" }, { delay: 0 }),
          executeCall("delay-abort", "delay", { seconds: 100 }),
        ]);
      return finalResponse(state, "Background output reviewed.");
    });
    await runtime.startUserTurnStreaming("Keep the build running.");
    await advanceRuntime(runtime, 250);
    expect(runtime.isBusy()).toBe(true);
    runtime.abort();
    expect(manager.records().find((record) => record.toolCallId === "shell-abort")).toMatchObject({
      status: "running",
      background: true,
    });
    await advanceRuntime(runtime, 2400);
    expect(runtime.takeCompletedTurnResult()).toMatchObject({
      assistantText: "Background output reviewed.",
    });
    expect(manager.records().find((record) => record.toolCallId === "shell-abort")?.status).toBe(
      "completed",
    );
    expect(rounds).toBe(2);
    await runtime.shutdown();
  });

  it("finishes the foreground turn and wakes once with a file-only completion notice", async () => {
    let rounds = 0;
    const seen: ScriptedState[] = [];
    const { runtime, manager, persisted } = runtimeFixture((state) => {
      seen.push(state);
      if (++rounds === 1)
        return toolCalls(state, [
          executeCall("shell-one", "shell", { command: "build" }, { delay: 0 }),
        ]);
      return finalResponse(state, rounds === 2 ? "Dispatched." : "Reviewed output.");
    });
    await runtime.startUserTurnStreaming("Build the workspace.");
    await advanceRuntime(runtime, 200);
    expect(runtime.takeCompletedTurnResult()).toMatchObject({
      kind: "completed",
      assistantText: "Dispatched.",
    });
    expect(runtime.isBusy()).toBe(false);
    expect(manager.records()[0]).toMatchObject({ status: "running", background: true });
    await advanceRuntime(runtime, 2200);
    expect(runtime.takeCompletedTurnResult()).toMatchObject({
      kind: "completed",
      assistantText: "Reviewed output.",
    });
    expect(rounds).toBe(3);
    const notices = runtime
      .history()
      .filter((message) => llmMessageTextContent(message.content).includes("\ntask_event_id: "));
    expect(notices).toHaveLength(1);
    expect(llmMessageTextContent(notices[0]!.content)).not.toContain("running\ncomplete");
    expect(persisted).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(seen[2])).toContain("Build the workspace.");
    await runtime.shutdown();
  });

  it("delivers a detached task once without a chat round after switching to a direct model", async () => {
    let rounds = 0;
    const { runtime, manager, persisted } = runtimeFixture((state) =>
      ++rounds === 1
        ? toolCalls(state, [executeCall("build", "shell", { command: "build" }, { delay: 0 })])
        : finalResponse(state, "Dispatched."),
    );
    const startToolAgentRound = vi.fn(async (_config: undefined, state: ScriptedState) =>
      finalResponse(state, "Unexpected chat round."),
    );
    const directToolTurn = vi.fn(() => {
      throw new Error("Unexpected generation request.");
    });
    try {
      await runtime.startUserTurnStreaming("Build the workspace.");
      await advanceRuntime(runtime, 200);
      expect(runtime.takeCompletedTurnResult()).toMatchObject({ assistantText: "Dispatched." });
      expect(manager.records()[0]).toMatchObject({ status: "running", background: true });
      runtime.replaceHostOptions({
        ...createScriptedRuntimeOptions({ startToolAgentRound }),
        directToolTurn,
      });
      await vi.advanceTimersByTimeAsync(2200);
      expect(runtime.hasPendingBackgroundTaskNotifications()).toBe(true);
      runtime.drainEvents();
      expect(
        await Promise.all([
          runtime.resumeBackgroundTaskNotifications(),
          runtime.resumeBackgroundTaskNotifications(),
        ]),
      ).toEqual([false, false]);
      await runtime.poll();
      expect(runtime.hasPendingBackgroundTaskNotifications()).toBe(false);
      expect(runtime.pendingUserTurn()).toBeUndefined();
      expect(runtime.isBusy()).toBe(false);
      expect(startToolAgentRound).not.toHaveBeenCalled();
      expect(directToolTurn).not.toHaveBeenCalled();
      expect(persisted).toHaveBeenCalledTimes(1);
      expect(runtime.drainEvents()).toMatchObject([
        { kind: "background-task-notification", restored: false, task: { status: "completed" } },
      ]);
      expect(runtime.backgroundTaskNotifications()).toHaveLength(1);
      expect(llmMessageTextContent(runtime.history().at(-1)!.content)).toContain(
        "\ntask_event_id: ",
      );
    } finally {
      await runtime.shutdown();
    }
  });

  it("restores a terminal notice idempotently without starting the model", async () => {
    const invoke = vi.fn((state: ScriptedState) => finalResponse(state, "unexpected"));
    const { runtime, manager, input, done, scope } = runtimeFixture(invoke);
    const id = await manager.launch(input, async () => {
      await waitForTaskDelay(1);
      return done;
    });
    await manager.initialResult(id, scope, { delay: 0 });
    await vi.advanceTimersByTimeAsync(1000);
    await runtime.restoreBackgroundTaskNotifications();
    await runtime.restoreBackgroundTaskNotifications();
    runtime.replaceHistory([]);
    await runtime.poll();
    expect(invoke).not.toHaveBeenCalled();
    expect(
      runtime
        .history()
        .filter((message) => llmMessageTextContent(message.content).includes("\ntask_event_id: ")),
    ).toHaveLength(1);
    await runtime.shutdown();
  });
});
