import { expect, test } from "vitest";
import { scriptedRuntime } from "./runtime-fixture.js";
import { sessionFixture } from "./session-fixture.js";
import { response } from "./model-responses.js";

function fixture(contextLength?: number, name = "draft") {
  return sessionFixture({
    schemaVersion: 1,
    providers: [
      {
        id: "fixture",
        extensionId: "built-in/custom",
        provider: "custom",
        config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
        credentials: { apiKey: { value: "fixture-key" } },
        manualModels: [
          contextLength
            ? { name, profile: { capabilities: ["languageModel"], contextLength } }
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

test("foreground compaction forks the previous request before sending the next user turn", async () => {
  const { runtime, requests, events } = await scriptedRuntime(await fixture(10000), [
    response("First reply", undefined, 8999),
    response("Second reply", undefined, 9000),
    JSON.stringify({ summary: "Reviewed the draft." }),
    "Done",
    "Next",
  ]);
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
  expect(users).toHaveLength(2);
  expect(users[0]?.content).toContain(
    "Reviewed the draft.\n\n[User Messages]\n\nFirst prompt\n\nSecond prompt\n\n[Transcript]",
  );
  expect(users[1]?.content).toContain("Pending edit");
  const updates = events.filter((e) => e.kind === "update-pending-assistant-compaction");
  expect(updates[0]?.text).toEqual("Reviewed the draft.");
  expect(updates.at(-1)?.text).toContain("Second prompt");
});

test("compacts between a tool batch and continuation without replaying the batch", async () => {
  const { runtime, requests } = await scriptedRuntime(await fixture(10000), [
    response("", { id: "probe", name: "execute", arguments: { code: "return 42" } }, 9500),
    JSON.stringify({ summary: "The probe returned 42." }),
    "Finished",
  ]);
  const result = await runtime.submitUserTurn("Check the value");
  expect(result.kind).toBe("completed");
  expect(result.compactions).toHaveLength(1);
  expect(requests[1]?.messages.at(-2)?.role).toBe("tool");
  expect(requests[2]?.messages.filter((m) => m.role !== "system").map((m) => m.role)).toEqual([
    "user",
  ]);
  expect(requests[2]?.messages.at(-1)?.content).toContain("Check the value");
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
  const { runtime, requests } = await scriptedRuntime(await fixture(10000), [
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
