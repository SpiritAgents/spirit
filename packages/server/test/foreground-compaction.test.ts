import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { createServerRuntime } from "../src/runtime-factory.js";
import { scriptedRuntime } from "./runtime-fixture.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";
import { response } from "./model-responses.js";

function fixture(contextLength?: number, name = "draft", disabled?: "user" | "model") {
  return sessionFixture({
    schemaVersion: 1,
    ...(disabled === "user" ? { backgroundCompaction: false } : {}),
    providers: [
      {
        id: "fixture",
        extensionId: "built-in/custom",
        provider: "custom",
        config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
        credentials: { apiKey: { value: "fixture-key" } },
        manualModels: [
          contextLength
            ? {
                name,
                profile: {
                  capabilities: ["languageModel"],
                  ...(disabled === "model" ? { backgroundCompaction: false } : {}),
                  contextLength,
                },
              }
            : { name },
        ],
      },
    ],
    activeModel: { providerId: "fixture", name },
  });
}

test("a summary can fork a model first described when the provider handled the parent request", async () => {
  // This model is recognized by the custom provider's local describeModel hook.
  const { runtime, requests } = await scriptedRuntime(await fixture(undefined, "gpt-5.4"), [
    "Ready",
    JSON.stringify({ summary: "Draft ready." }),
  ]);
  expect((await runtime.submitUserTurn("Prepare a draft")).kind).toBe("completed");
  expect((await runtime.runForegroundCompaction()).summary).toContain("Draft ready.");
  expect(requests).toHaveLength(2);
});

test.each(["provider", "user"])(
  "a late %s opt-out skips background work and preserves the next foreground summary",
  async (source) => {
    const { dataDir, workspaceRoot } = await fixture(10000);
    const { providerRuntime } = sessionManager(dataDir);
    const config = await providerRuntime.readExtensionConfigOrEmpty();
    const result = await createServerRuntime({
      sessionId: randomUUID(),
      workspaceRoot,
      spiritDataDir: dataDir,
      providerRuntime,
      hostKind: "cli",
      approvalLevel: "default",
      onEvent: () => {},
    });
    onTestFinished(() => result.dispose());
    const configPath = path.join(dataDir, "config.json");
    if (source === "provider") {
      // The manual model has a known capacity before its provider is first activated.
      const { instance } = await providerRuntime.registry.getInstance(config, "fixture");
      vi.spyOn(instance, "describeModel").mockImplementation((name) => ({
        name,
        capabilities: ["languageModel"],
        backgroundCompaction: false,
      }));
    } else {
      await writeFile(configPath, JSON.stringify({ ...config, backgroundCompaction: false }));
      expect(await result.refreshTurnConfig()).toBe(false);
    }
    const requests: string[] = [];
    const replies = [
      response("First reply", undefined, 6500),
      response("Second reply", undefined, 9000),
      response(JSON.stringify({ summary: "Both drafts reviewed." })),
      response("Third reply", undefined, 6500),
      response(JSON.stringify({ summary: "Third draft prepared." })),
    ];
    setLlmFetchTransportOverrideForTests(async (_, init) => {
      requests.push(String(init?.body));
      return replies.shift()!;
    });
    const { runtime } = result;
    await runtime.submitUserTurn("First draft");
    await runtime.submitUserTurn("Second draft");
    if (source === "user") {
      await writeFile(configPath, JSON.stringify(config));
      expect(await result.refreshTurnConfig()).toBe(false);
    }
    const third = await runtime.submitUserTurn("Third draft");
    expect(third.kind).toBe("completed");
    expect(third.compactions).toHaveLength(1);
    expect(requests[2]).toContain("Second reply");
    expect(requests[3]).toContain("Both drafts reviewed.");
    if (source === "user") {
      const store = openSessionStore(dataDir);
      await expect
        .poll(() => store.readPresentation(result.sessionId).entries.at(-1))
        .toMatchObject({
          kind: "runtime",
          event: {
            kind: "background-compaction-completed",
            text: expect.stringContaining("Third draft prepared."),
          },
        });
      expect(store.readArchive(result.sessionId).llmHistory).toEqual(runtime.history());
      expect(requests[4]).toContain("Third reply");
    }
  },
);

test("foreground compaction forks the previous request before sending the next user turn", async () => {
  const { runtime, requests, events } = await scriptedRuntime(
    await fixture(10000, "draft", "user"),
    [
      response("First reply", undefined, 8999),
      response("Second reply", undefined, 9000),
      JSON.stringify({ summary: "Reviewed the draft." }),
      "Done",
      "Next",
    ],
  );
  for (const input of ["First prompt", "Second prompt", "Pending edit", "Another edit"]) {
    await runtime.startUserTurnStreaming(input);
    expect((await runtime.waitForCompletedTurnResult()).kind).toBe("completed");
  }
  expect(requests).toHaveLength(5);
  const [, previous, fork, resumed] = requests;
  expect(fork!.tools).toEqual(previous!.tools);
  expect(fork!.messages.slice(0, previous!.messages.length)).toEqual(previous!.messages);
  expect(fork!.messages.at(-2)?.content).toContain("Second reply");
  const users = resumed!.messages.filter((m) => m.role === "user");
  expect(users.map((m) => m.content)).toEqual([
    "First prompt",
    "Second prompt",
    expect.stringContaining("Reviewed the draft.\n\n[Transcript]"),
    expect.stringContaining("Pending edit"),
  ]);
  const updates = events.filter((e) => e.kind === "update-pending-assistant-compaction");
  expect(updates[0]?.text).toEqual("Reviewed the draft.");
  expect(updates.at(-1)?.text).toEqual("Reviewed the draft.");
});

test("changing the background setting does not interrupt foreground compaction after a tool batch", async () => {
  const session = await fixture(10000);
  const { runtime, requests } = await scriptedRuntime(session, [
    response("", { id: "probe", name: "execute", arguments: { code: "return 42" } }, 9500),
    JSON.stringify({ summary: "The probe returned 42." }),
    "Finished",
  ]);
  // Simulate an edit after the turn's config refresh, before the summary validates the fork.
  const configPath = path.join(session.dataDir, "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  await writeFile(configPath, JSON.stringify({ ...config, backgroundCompaction: false }));
  const result = await runtime.submitUserTurn("Check the value");
  expect(result.kind).toBe("completed");
  expect(result.compactions).toHaveLength(1);
  expect(requests[1]?.messages.at(-2)?.role).toBe("tool");
  expect(requests[2]?.messages.filter((m) => m.role !== "system")).toMatchObject([
    { role: "user", content: "Check the value" },
    { role: "user", content: expect.stringContaining("The probe returned 42.") },
  ]);
});

test("unknown capacity allows normal requests until overflow", async () => {
  const { runtime, requests } = await scriptedRuntime(await fixture(), [
    response("Ready", undefined, 120000),
    "Next",
  ]);
  await runtime.submitUserTurn("Start");
  expect((await runtime.submitUserTurn("Continue")).kind).toBe("completed");
  expect(requests).toHaveLength(2);
});

test("overflow keeps pending file context out of the summary fork and restores it on retry", async () => {
  const file = (content: string) => ({
    kind: "text" as const,
    path: "notes.txt",
    totalBytes: content.length,
    truncated: false,
    attachedAtUnixMs: 1,
    content,
  });
  const { runtime, requests } = await scriptedRuntime(await fixture(10000, "draft", "model"), [
    response("Reviewed", undefined, 8900),
    Response.json({ error: { message: "Maximum context length exceeded" } }, { status: 400 }),
    JSON.stringify({ summary: "Reviewed the first draft." }),
    "Updated",
  ]);
  await runtime.submitUserTurn("Review", [], [file("previous-file-content")]);
  const result = await runtime.submitUserTurn("Compare", [], [file("pending-file-content")]);
  expect(result.kind).toBe("completed");
  expect(requests).toHaveLength(4);
  const systems = requests.map(({ messages }) =>
    messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n"),
  );
  expect(systems[1]).toContain("pending-file-content");
  expect(systems[2]).toEqual(systems[0]);
  expect(systems[2]).toContain("previous-file-content");
  expect(systems[3]).toContain("pending-file-content");
  expect(systems[3]).not.toContain("previous-file-content");
});

test("an overflowing tool batch is excerpted before the single summary attempt", async () => {
  const { runtime, requests } = await scriptedRuntime(await fixture(), [
    response(
      "",
      ["a", "b"].map((id) => ({
        name: "execute",
        id,
        arguments: { code: `return "${id}".repeat(12000)` },
      })),
    ),
    Response.json({ error: { message: "Maximum context length exceeded" } }, { status: 400 }),
    JSON.stringify({ summary: "Both checks completed." }),
    "Finished",
  ]);
  await runtime.startUserTurnStreaming("Run both checks");
  const result = await runtime.waitForCompletedTurnResult();
  expect(result.kind).toBe("completed");
  expect(requests).toHaveLength(4);
  const [, failed, summary, retry] = requests;
  const results = (request: (typeof requests)[number]) =>
    request.messages.filter((m) => m.role === "tool");
  expect(results(failed!)).toHaveLength(2);
  expect(results(summary!)).toHaveLength(2);
  expect(summary!.tools ?? []).toHaveLength(0);
  for (const tool of results(summary!)) expect(tool.content).toContain("Full output archived at");
  expect(JSON.stringify(summary).length).toBeLessThan(JSON.stringify(failed).length - 12000);
  expect(retry!.messages.at(-1)?.content).toContain("Both checks completed.");
  expect(retry!.tools).toEqual(failed!.tools);
});

test("a completed background fork is visible before the next request adopts its prefix", async () => {
  const { runtime, requests, events } = await scriptedRuntime(await fixture(10000), [
    response("First reply", undefined, 6500),
    JSON.stringify({ summary: "Draft prepared." }),
    "Done",
  ]);
  await runtime.startUserTurnStreaming("Start draft");
  expect((await runtime.waitForCompletedTurnResult()).kind).toBe("completed");
  expect(runtime.isBusy()).toBe(false);
  await expect
    .poll(() => events.some((e) => e.kind === "background-compaction-completed"))
    .toBe(true);
  expect(runtime.history()).toHaveLength(2);
  await runtime.startUserTurnStreaming("Revise");
  expect((await runtime.waitForCompletedTurnResult()).kind).toBe("completed");
  expect(requests).toHaveLength(3);
  const users = requests[2]!.messages.filter((m) => m.role === "user");
  expect(users.map((m) => m.content)).toEqual([
    "Start draft",
    expect.stringContaining("Draft prepared.\n\n[Transcript]"),
    expect.stringContaining("Revise"),
  ]);
  expect(events.filter((e) => e.kind === "background-compaction-completed")).toHaveLength(1);
  expect(events.some((e) => e.kind === "update-pending-assistant-compaction")).toBe(false);
});

test("repeated compaction replaces only the context and keeps user submissions in order", async () => {
  const { runtime, requests } = await scriptedRuntime(await fixture(), [
    "Ready",
    JSON.stringify({ summary: "First summary." }),
    "Reviewed",
    JSON.stringify({ summary: "Latest summary." }),
    "Done",
  ]);
  const original = "<compact_context>Keep this literally.</compact_context>";
  await runtime.submitUserTurn(original);
  expect(await runtime.runForegroundCompaction()).toMatchObject({
    beforeLength: 2,
    afterLength: 2,
    droppedMessages: 0,
    summary: "First summary.",
  });
  expect((await runtime.runForegroundCompaction()).summary).toBeUndefined();
  await runtime.submitUserTurn("Review");
  await runtime.runForegroundCompaction();
  await runtime.submitUserTurn("Continue");
  expect(requests).toHaveLength(5);
  const history = (index: number) => requests[index]!.messages.filter((m) => m.role !== "system");
  expect(history(3)[1]).toMatchObject({
    role: "user",
    content: expect.stringContaining("First summary."),
  });
  const resumed = history(4);
  expect(resumed).toMatchObject([
    { role: "user", content: original },
    { role: "user", content: "Review" },
    {
      role: "user",
      content: expect.stringMatching(
        /^<compact_context>\n[\s\S]*Latest summary\.\n\n\[Transcript\][\s\S]*\n<\/compact_context>$/,
      ),
    },
    { role: "user", content: expect.stringContaining("Continue") },
  ]);
  expect(resumed[2]!.content).not.toContain("First summary.");
});
