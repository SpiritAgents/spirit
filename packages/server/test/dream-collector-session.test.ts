import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { expect, onTestFinished, test, vi } from "vitest";

import {
  setLlmFetchTransportOverrideForTests,
  toolNamesFromDefinitions,
} from "@spiritagent/agent-core";
import { setKeyringStoreForTests } from "@spiritagent/config/credentials";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import { createServerRuntime } from "../src/runtime-factory.js";
import { sessionFixture, turnManager } from "./session-fixture.js";
import { isWorktreeNamingRequest, response, worktreeResponse } from "./model-responses.js";

test("dream collector scopes tool access to dream operations across metadata reloads", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  setKeyringStoreForTests({
    getPassword: () => undefined,
    setPassword: () => {},
    deletePassword: () => {},
  });
  onTestFinished(() => setKeyringStoreForTests(undefined));
  const result = await createServerRuntime({
    workspaceRoot,
    spiritDataDir: dataDir,
    sessionId: randomUUID(),
    hostKind: "desktop",
    approvalLevel: "default",
    sessionKind: "dream-collector",
    dreamScope: { workspaceRoot, gitBranch: "main" },
    dreamSourceSession: {
      sessionId: "11111111-1111-4111-8111-111111111111",
      displayName: "Source chat",
      savedAtUnixMs: Date.now(),
    },
    onEvent: () => {},
  });
  onTestFinished(() => result.dispose());

  const executor = result.toolExecutor;
  const toolNames = () => toolNamesFromDefinitions(executor.toolDefinitionsJson());
  const expected = toolNames();
  assert.deepEqual([...expected], ["execute"]);
  assert.deepEqual(
    executor
      .codeModeToolDescriptors()
      .map((descriptor) => descriptor.canonicalName)
      .sort(),
    ["dream_delete", "dream_list", "dream_read", "dream_record", "dream_update"],
  );
  assert.equal(result.enabledRules.length, 0);
  assert.equal(result.enabledSkillCatalog.length, 0);
  await result.reloadHostMetadata();
  assert.deepEqual(toolNames(), expected);
});

test("a collector forks the answering provider after a switch and rejects a changed source", async () => {
  const modelRef = { providerId: "first", name: "chat" };
  const activeModel = { providerId: "second", name: "chat" };
  const config = {
    schemaVersion: 1,
    activeModel,
    providers: ["first", "second"].map((id) => ({
      id,
      extensionId: "built-in/custom",
      provider: "custom",
      config: { protocol: "chat-completions", baseUrl: `https://${id}.invalid/v1` },
      credentials: { apiKey: { value: "fixture-key" } },
      manualModels: [
        {
          name: "chat",
          profile: {
            capabilities: ["languageModel"],
            effort: { values: ["low", "high"] },
            thinking: { switchable: true },
          },
        },
      ],
    })),
  };
  const { dataDir, workspaceRoot } = await sessionFixture(config);
  const { manager, turn } = turnManager(dataDir);
  const stream = vi.spyOn(manager.providerRuntime.registry, "streamChatTurn");
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    if (isWorktreeNamingRequest(JSON.parse(String(init?.body)))) {
      return worktreeResponse({ worktreeName: "spirit-report", branchName: "spirit/report" });
    }
    return response("Completed.");
  });
  const source = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "Source",
    modelRef: { ...modelRef, options: { effort: "high", thinkingEnabled: true } },
    origin: { promptCacheKey: "original-route" },
  });
  await turn(source.sessionId, { text: "Draft a report" });
  await manager.generateWorktreeNames(source.sessionId, {
    task: "Prepare a report",
    baseBranch: "main",
    repoRoot: workspaceRoot,
  });
  await manager.replaceConfig(source.sessionId, activeModel);
  await manager.closeSession(source.sessionId);
  const store = openSessionStore(dataDir);
  store.updateSession(source.sessionId, { gitBranch: "main" });
  const stored = store.requireSession(source.sessionId);
  expect(stored.modelRef).toMatchObject(activeModel);
  expect(stored.requestSource).toMatchObject({
    model: modelRef,
    knobs: { effort: "high", thinking: true },
  });
  const options = {
    workspaceRoot,
    hostKind: "desktop" as const,
    sessionKind: "dream-collector" as const,
    dreamScope: { workspaceRoot, gitBranch: "main" },
    dreamSourceSession: { sessionId: source.sessionId, savedAtUnixMs: stored.updatedAtUnixMs },
    modelRef,
  };
  await expect(manager.createSession({ ...options, modelRef: activeModel })).rejects.toThrow(
    /source/,
  );
  const collector = await manager.createSession(options);
  await turn(collector.sessionId, { text: "Collect the summary" });
  const calls = stream.mock.calls.map(([, request]) => request);
  expect(calls.map((request) => request.purpose)).toEqual([
    "agent",
    "worktree-naming",
    "dream-collector",
  ]);
  for (const request of calls.slice(1)) {
    expect(request).toMatchObject({
      promptCacheKey: "original-route",
      modelName: modelRef.name,
      instanceId: modelRef.providerId,
      resolvedModel: { knobs: { effort: "high", thinking: true } },
    });
  }
  expect(calls[1]!.messages.slice(0, -2)).toEqual(calls[0]!.messages);
  expect(JSON.stringify(calls[2]!.messages)).not.toContain("Draft a report");
  config.providers[0]!.config.baseUrl = "https://reconfigured.invalid/v1";
  await writeFile(path.join(dataDir, "config.json"), JSON.stringify(config));
  await expect(manager.createSession(options)).rejects.toThrow(/provider changed/);
  expect(stream).toHaveBeenCalledTimes(calls.length);
  store.updateSession(source.sessionId, { updatedAtUnixMs: stored.updatedAtUnixMs + 1 });
  await expect(manager.createSession(options)).rejects.toThrow(/source/);
});
