import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  createLlmMessageContentFromText,
  setLlmFetchTransportOverrideForTests,
} from "@spiritagent/agent-core";
import { isSpiritBranchName, isSpiritWorktreeName } from "@spiritagent/workspace/git-workspace";
import { createServerRuntime } from "../src/runtime-factory.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";
import { response, worktreeResponse } from "./model-responses.js";

async function fixture() {
  const { workspaceRoot, dataDir } = await sessionFixture();
  const { providerRuntime } = sessionManager(dataDir);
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
  return {
    result,
    providerRuntime,
    configPath: path.join(dataDir, "config.json"),
    request: { task: "Review the contribution", baseBranch: "main", repoRoot: workspaceRoot },
  };
}

test.each(["worktree", "prediction"])(
  "a %s fork keeps the authorized prefix when history is replaced during config validation",
  async (kind) => {
    const { result, request, providerRuntime } = await fixture();
    const requests: string[] = [];
    setLlmFetchTransportOverrideForTests(async (_url, init) => {
      const messages: { role: string }[] = JSON.parse(String(init?.body)).messages;
      requests.push(JSON.stringify(messages.filter(({ role }) => role !== "system")));
      if (requests.length === 1) return response("Original reply.");
      return kind === "worktree"
        ? worktreeResponse({ worktreeName: "spirit-review", branchName: "spirit/review" })
        : response(JSON.stringify({ suggestion: "Review it." }));
    });
    expect((await result.runtime.submitUserTurn("Original prompt.")).kind).toBe("completed");
    const source = result.captureRequestSource();
    expect(source).toBeDefined();

    const config = await providerRuntime.readExtensionConfigOrEmpty();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(providerRuntime, "readExtensionConfigOrEmpty").mockImplementationOnce(async () => {
      await gate;
      return config;
    });
    const pending =
      kind === "worktree"
        ? result.generateWorktreeNames(request, source)
        : result.predictComposerMessage(new AbortController().signal, false, source);
    result.clearAgentRequest();
    result.runtime.replaceFromArchive({
      messages: [],
      assistantAux: [],
      llmHistory: [{ role: "user", content: createLlmMessageContentFromText("Private archive.") }],
    });
    release();
    await pending;
    expect(requests).toHaveLength(2);
    expect(requests[1]).not.toContain("Private archive.");
    expect(requests[1]).toContain("Original prompt.");
    expect(requests[1]).toContain("Original reply.");
  },
);

test.each(["disabled", "moved", "unavailable"])(
  "no auxiliary request follows a provider that became %s during the primary request",
  async (change) => {
    const { result, configPath, request } = await fixture();
    const config = JSON.parse(await readFile(configPath, "utf8"));
    const provider = config.providers[0];
    if (change === "disabled") provider.enabled = false;
    else if (change === "moved") provider.config.baseUrl = "https://moved.invalid/v1";
    else provider.manualModels = provider.manualModels.slice(1);
    let calls = 0;
    setLlmFetchTransportOverrideForTests(async () => {
      if (++calls === 1) await writeFile(configPath, JSON.stringify(config));
      return response("Done.");
    });

    const { signal } = new AbortController();
    const title = result.generateSessionTitle(signal);
    expect((await result.runtime.submitUserTurn("Check this change.")).kind).toBe("completed");
    const source = result.captureRequestSource();
    expect(source).toBeDefined();
    await expect(title).resolves.toBeUndefined();
    expect((await result.predictComposerMessage(signal, true, source)).outcome).toBe("cancelled");
    await expect(result.runtime.runForegroundCompaction()).rejects.toThrow();
    const local = await result.generateWorktreeNames(request, source);
    expect(isSpiritWorktreeName(local.worktreeName)).toBe(true);
    expect(calls).toBe(1);
  },
);

test("invalid names and tool calls do not prevent a local worktree, but cancellation does", async () => {
  const { result, request } = await fixture();
  const controller = new AbortController();
  const replies = [
    response("Not JSON"),
    response(JSON.stringify({ worktreeName: "../other", branchName: "branch" })),
    response("", { name: "execute", arguments: { code: "return 1" } }),
  ];
  let calls = 0;
  setLlmFetchTransportOverrideForTests(async () => {
    const reply = replies[calls++];
    if (reply) return reply;
    controller.abort();
    throw controller.signal.reason;
  });
  for (const _ of replies) {
    const local = await result.generateWorktreeNames(request);
    expect(isSpiritWorktreeName(local.worktreeName)).toBe(true);
    expect(isSpiritBranchName(local.branchName)).toBe(true);
  }
  await expect(
    result.generateWorktreeNames({ ...request, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toBe(4);
});
