import { setImmediate as tick } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { ComposerPredictionService } from "../src/composer-prediction-service.js";
import { sessionFixture, turnManager } from "./session-fixture.js";
import { isTitleRequest, titleResponse, response } from "./model-responses.js";

test("a real turn and two clients share one isolated provider request", async () => {
  const { workspaceRoot, dataDir } = await sessionFixture();
  const requests: Record<string, unknown>[] = [];
  const published = vi.fn();
  const { manager, turn } = turnManager(dataDir, { broadcastComposerPrediction: published });
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (isTitleRequest(body)) return titleResponse("Example");
    requests.push(body);
    return response(
      requests.length === 1 ? "Draft complete." : JSON.stringify({ suggestion: "Run the tests." }),
    );
  });
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await turn(sessionId, { text: "Prepare a draft" });
  const store = openSessionStore(dataDir);
  const before = store.readArchive(sessionId);
  expect(requests).toHaveLength(1);
  manager.setComposerPredictionInterest(sessionId, "one", true);
  manager.setComposerPredictionInterest(sessionId, "two", true);
  await vi.waitFor(
    () =>
      expect(published).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ suggestion: "Run the tests." }),
      ),
    { timeout: 5000 },
  );
  expect(requests).toHaveLength(2);
  const original = requests[0]!,
    sample = requests[1]!;
  const messages = original.messages as unknown[];
  expect((sample.messages as unknown[]).slice(0, messages.length)).toEqual(messages);
  expect((sample.messages as unknown[]).at(-2)).toMatchObject({
    role: "assistant",
    content: "Draft complete.",
  });
  expect(sample.tools).toEqual(original.tools);
  expect(sample.model).toEqual(original.model);
  expect(store.readArchive(sessionId)).toEqual(before);
  expect(manager.getSession(sessionId)?.isBusy).toBe(false);
});

test("catalog recovery resumes catch-up for interested clients without renewing the turn", async () => {
  const { workspaceRoot, dataDir } = await sessionFixture();
  const published = vi.fn();
  const { manager, turn } = turnManager(dataDir, { broadcastComposerPrediction: published });
  let requests = 0;
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    if (isTitleRequest(JSON.parse(String(init?.body)))) return titleResponse("Example");
    return response(++requests === 1 ? "Ready." : JSON.stringify({ suggestion: "Run the tests." }));
  });
  const modelRef = { providerId: "fixture", name: "fixture-model" };
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli", modelRef });
  await turn(sessionId, { text: "Write a test" });
  await manager.closeSession(sessionId);
  const store = openSessionStore(dataDir);
  const source = store.readComposerPredictionSource(sessionId)!;
  const catalog = vi
    .spyOn(manager.providerRuntime.registry, "inspectInstances")
    .mockResolvedValue([]);
  await manager.resumeSession(sessionId, workspaceRoot, "cli");
  manager.setComposerPredictionInterest(sessionId, "cli", true);
  await tick();
  expect(requests).toBe(1);
  catalog.mockRestore();
  await manager.rebindUnconfiguredSessions("fixture");
  await vi.waitFor(() =>
    expect(published).toHaveBeenCalledWith(sessionId, {
      sourceTurnId: source.sourceTurnId,
      suggestion: "Run the tests.",
    }),
  );
  expect(store.readComposerPredictionSource(sessionId)).toEqual({
    ...source,
    suggestion: "Run the tests.",
  });
  published.mockClear();
  await manager.replaceConfig(sessionId, modelRef);
  await vi.waitFor(() =>
    expect(published).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({
        sourceTurnId: source.sourceTurnId,
      }),
    ),
  );
  expect(requests).toBe(2);
  expect(store.readComposerPredictionSource(sessionId)).toEqual({
    ...source,
    suggestion: "Run the tests.",
  });
  published.mockClear();
  await manager.replaceConfig(sessionId, { providerId: "fixture", name: "next-model" });
  await vi.waitFor(() =>
    expect(published).toHaveBeenCalledWith(sessionId, {
      sourceTurnId: source.sourceTurnId,
      suggestion: "Run the tests.",
    }),
  );
  expect(requests).toBe(2);
});

test("prediction metadata failures leave the live turn scheduler usable", async () => {
  const { workspaceRoot, dataDir } = await sessionFixture();
  const { manager, turn } = turnManager(dataDir);
  const store = openSessionStore(dataDir);
  const fail = () => {
    throw new Error("Metadata unavailable");
  };
  vi.spyOn(store, "readComposerPredictionSource").mockImplementation(fail);
  vi.spyOn(store, "setComposerPredictionSource").mockImplementation(fail);
  setLlmFetchTransportOverrideForTests(async () => response("Done."));
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    title: "Example",
  });
  await turn(sessionId, { text: "First" });
  await turn(sessionId, { text: "Second" });
  expect(store.setComposerPredictionSource).toHaveBeenCalledWith(sessionId, null);
  expect(manager.getSession(sessionId)?.isBusy).toBe(false);
});

test("archive replacement clears a stored suggestion after a failed read on resume", async () => {
  const { workspaceRoot, dataDir } = await sessionFixture();
  const { manager, turn } = turnManager(dataDir);
  setLlmFetchTransportOverrideForTests(async () => response("Done."));
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    title: "Example",
  });
  await turn(sessionId, { text: "Prepare a draft" });
  await manager.closeSession(sessionId);
  const store = openSessionStore(dataDir);
  const source = store.readComposerPredictionSource(sessionId)!;
  store.setComposerPredictionSource(sessionId, { ...source, suggestion: "Review the draft." });
  vi.spyOn(store, "readComposerPredictionSource").mockImplementationOnce(() => {
    throw new Error("Metadata temporarily unavailable");
  });
  await manager.resumeSession(sessionId, workspaceRoot, "cli");
  await manager.replaceFromArchive(sessionId, { messages: [], assistantAux: [], llmHistory: [] });
  expect(store.readComposerPredictionSource(sessionId)).toBeUndefined();
});

test("replay checks the setting and keeps resolved suggestions beyond three days", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const publish = vi.fn();
  let enabled = true;
  const sample = vi.fn(async () => ({
    outcome: "suggested" as const,
    suggestion: "Run the tests.",
  }));
  const service = new ComposerPredictionService({
    readSource: () => ({ sourceTurnId: "source", endedAt: now }),
    writeSource: vi.fn(),
    ready: () => true,
    enabled: async () => enabled,
    publish,
    sample,
  });
  try {
    service.interest("web", true);
    await tick();
    expect(publish).toHaveBeenLastCalledWith({
      sourceTurnId: "source",
      suggestion: "Run the tests.",
    });
    enabled = false;
    service.interest("cli", true);
    await tick();
    expect(publish).toHaveBeenLastCalledWith(null);
    enabled = true;
    publish.mockClear();
    clock.mockReturnValue(now + 3 * 86_400_000 + 1);
    service.interest("web", true);
    await tick();
    expect(publish).toHaveBeenCalledWith({ sourceTurnId: "source", suggestion: "Run the tests." });
    expect(sample).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

test("catch-up expires at three days and abstentions are cached", async () => {
  const sample = vi.fn(async () => ({ outcome: "abstained" as const, suggestion: null }));
  for (const days of [4, 2]) {
    const service = new ComposerPredictionService({
      readSource: () => ({ sourceTurnId: "source", endedAt: Date.now() - days * 86_400_000 }),
      writeSource: vi.fn(),
      ready: () => true,
      enabled: async () => true,
      publish: vi.fn(),
      sample,
    });
    service.interest("web", true);
    await tick();
    service.interest("cli", true);
    await tick();
    expect(sample).toHaveBeenCalledTimes(days === 4 ? 0 : 1);
  }
});

test.each(["same-model refresh", "new turn"])(
  "%s cancels sampling and ignores late replies",
  async (reason) => {
    type Result = { outcome: "suggested"; suggestion: string };
    let resolve!: (value: Result) => void;
    const pending = new Promise<Result>((done) => {
      resolve = done;
    });
    const publish = vi.fn();
    const sample = vi
      .fn(async (_signal: AbortSignal) => ({
        outcome: "suggested" as const,
        suggestion: "Fresh",
      }))
      .mockReturnValueOnce(pending);
    const service = new ComposerPredictionService({
      readSource: () => ({ sourceTurnId: "source", endedAt: Date.now() }),
      writeSource: vi.fn(),
      ready: () => true,
      enabled: async () => true,
      publish,
      sample,
    });
    service.interest("web", true);
    await tick();
    if (reason === "new turn") service.invalidate();
    else {
      service.stop();
      service.schedule();
      await tick();
    }
    expect(sample.mock.calls[0]![0].aborted).toBe(true);
    resolve({ outcome: "suggested", suggestion: "Late" });
    await tick();
    if (reason === "new turn") expect(publish).not.toHaveBeenCalled();
    else
      expect(publish).toHaveBeenCalledExactlyOnceWith({
        sourceTurnId: "source",
        suggestion: "Fresh",
      });
  },
);

test.each(["Run the tests.", null])(
  "a cold session reuses %j without another request, then invalidates on send",
  async (suggestion) => {
    const { workspaceRoot, dataDir } = await sessionFixture();
    const published = vi.fn();
    const { manager, turn } = turnManager(dataDir, { broadcastComposerPrediction: published });
    const store = openSessionStore(dataDir);
    let requests = 0;
    setLlmFetchTransportOverrideForTests(async (_url, init) => {
      if (isTitleRequest(JSON.parse(String(init?.body)))) return titleResponse("Example");
      return response(++requests === 2 ? JSON.stringify({ suggestion }) : "Done.");
    });
    const { sessionId } = await manager.createSession({
      workspaceRoot,
      hostKind: "cli",
      title: "Example",
    });
    await turn(sessionId, { text: "Make the change" });
    manager.setComposerPredictionInterest(sessionId, "first", true);
    await vi.waitFor(() =>
      expect(store.readComposerPredictionSource(sessionId)?.suggestion).toBe(suggestion),
    );
    const source = store.readComposerPredictionSource(sessionId)!;
    await manager.closeSession(sessionId);
    published.mockClear();
    await manager.resumeSession(sessionId, workspaceRoot, "cli");
    manager.setComposerPredictionInterest(sessionId, "second", true);
    await vi.waitFor(() =>
      expect(published).toHaveBeenCalledWith(
        sessionId,
        suggestion === null ? null : { sourceTurnId: source.sourceTurnId, suggestion },
      ),
    );
    expect(requests).toBe(2);
    manager.setComposerPredictionInterest(sessionId, "second", false);
    await turn(sessionId, { text: "Another change" });
    const next = store.readComposerPredictionSource(sessionId)!;
    expect(next.sourceTurnId).not.toBe(source.sourceTurnId);
    expect(next.suggestion).toBeUndefined();
    expect(requests).toBe(3);
  },
);

test.each(["invalid", "failed", "tool", "cancelled"] as const)(
  "an unsuccessful sample (%s) is not a durable abstention",
  async (outcome) => {
    const writeSource = vi.fn();
    const sample = vi.fn(async () => ({ outcome, suggestion: null }));
    const service = new ComposerPredictionService({
      readSource: () => ({ sourceTurnId: "turn", endedAt: Date.now() }),
      writeSource,
      ready: () => true,
      enabled: async () => true,
      publish: vi.fn(),
      sample,
    });
    service.interest("client", true);
    await tick();
    expect(sample).toHaveBeenCalledTimes(1);
    expect(writeSource).not.toHaveBeenCalled();
  },
);

test("native suggestions follow interest without triggering another model turn", async () => {
  const publish = vi.fn(),
    sample = vi.fn();
  const service = new ComposerPredictionService({
    readSource: () => undefined,
    writeSource: () => {},
    ready: () => true,
    enabled: async () => true,
    sample,
    publish,
  });
  service.settled(true, "  Run checks  ");
  service.interest("client", true);
  await tick();
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({ suggestion: "Run checks" }));
  service.settled(true, null);
  await tick();
  expect(publish).toHaveBeenLastCalledWith(null);
  expect(sample).not.toHaveBeenCalled();
});
