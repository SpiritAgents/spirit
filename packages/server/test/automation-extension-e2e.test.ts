import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";

import {
  setLlmFetchTransportOverrideForTests,
  type ToolApprovalRequest,
} from "@spiritagent/agent-core";
import { automationFilePath, createHostAutomationStore } from "@spiritagent/automations";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import { HostService } from "../src/host-service.js";
import { isTitleRequest, titleResponse, response } from "./model-responses.js";
import { executeResponse } from "./runtime-fixture.js";
import { sessionFixture, sessionManager, turnManager } from "./session-fixture.js";

const modelRef = { providerId: "fixture", name: "fixture-model" };
const overview = "Summarize outstanding work.";
const trigger = { kind: "time", schedule: { kind: "hourly" } } as const;

test("a headless Code Mode turn can create an automation with per-call approval and live extension enablement", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { fullCatalog: true });
  const approvals: ToolApprovalRequest[] = [];
  const { manager, turn } = turnManager(dataDir, {
    broadcastRuntimeEvent(sessionId, event) {
      if (event.kind !== "approval-requested") return;
      if (event.approval.prompt.request) approvals.push(event.approval.prompt.request);
      queueMicrotask(
        () =>
          void manager.replyPendingApproval(sessionId, { kind: "allow" }, event.approval.requestId),
      );
    },
  });
  const host = new HostService(dataDir, manager);
  const store = createHostAutomationStore(dataDir);
  const args = { overview, trigger, approval_level: "bypass-approval" };
  const replies = [
    executeResponse(
      "create",
      `return await tools.automation.create_automation(${JSON.stringify(args)});`,
    ),
    response("Created."),
  ];
  const requests: string[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const body = String(init?.body);
    if (isTitleRequest(JSON.parse(body))) return titleResponse("Daily review");
    requests.push(body);
    return replies.shift() ?? response("Done.");
  });

  await manager.startExtensions();
  const callerModel = { providerId: "fixture", name: "next-model" };
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    title: "Manage tasks",
    modelRef: callerModel,
  });
  manager.attachSession("client", { sessionId });
  const tools = (name: string) => manager.mcpCall(sessionId, "listMcpTools", { name });
  expect(await tools("automation")).toMatchObject([{ name: "create_automation" }]);
  await manager.runSessionStart(sessionId, "startup");
  await turn(sessionId, { text: "Schedule an hourly review." });
  expect(requests[0]).toContain("automation.create_automation");
  expect(approvals).toMatchObject([
    {
      kind: "mcp_access",
      server: "automation",
      body: overview,
      requestedApprovalLevel: "bypass-approval",
      title: expect.stringContaining(overview),
      notificationBody: expect.stringContaining(overview),
    },
  ]);
  const [item] = await store.listSummaries();
  assert.ok(item);
  expect((await store.get(item.id))?.definition).toMatchObject({
    title: overview,
    overview,
    trigger,
    workspaceRoot,
    modelRef: callerModel,
    approvalLevel: "bypass-approval",
    enabled: true,
  });
  const setEnabled = (enabled: boolean) =>
    host.handle("host.setExtensionEnabled", { id: "built-in/automation", enabled });
  await setEnabled(false);
  await expect(tools("automation")).rejects.toThrow();
  await expect(host.handle("host.listAutomations", {})).rejects.toThrow(/unavailable/);
  expect(await tools("spirit")).toContainEqual(expect.objectContaining({ name: "move_workspace" }));
  await setEnabled(true);
  expect(await tools("automation")).toMatchObject([{ name: "create_automation" }]);
  expect(await host.handle("host.listAutomations", {})).toMatchObject({ items: [{ id: item.id }] });
});

test("a scheduled task preserves an explicit default effort over the global high preference", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { fullCatalog: true });
  const file = path.join(dataDir, "config.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  const provider = config.providers[0];
  provider.manualModels[0].profile = {
    capabilities: ["languageModel"],
    effort: { values: ["low", "high"] },
  };
  provider.modelPreferences = { [modelRef.name]: { effort: "high" } };
  await writeFile(file, JSON.stringify(config));
  let finish!: (sessionId: string, reason: string) => void;
  const finished = new Promise<{ sessionId: string; reason: string }>((resolve) => {
    finish = (sessionId, reason) => resolve({ sessionId, reason });
  });
  const manager = sessionManager(dataDir, {
    broadcastTurnFinished: finish,
    broadcastRuntimeEvent(sessionId, event) {
      if (event.kind === "approval-requested") {
        queueMicrotask(
          () =>
            void manager.replyPendingApproval(
              sessionId,
              { kind: "allow" },
              event.approval.requestId,
            ),
        );
      }
    },
  });
  const store = createHostAutomationStore(dataDir);
  const create = executeResponse(
    "create",
    `return await tools.automation.create_automation(${JSON.stringify({ overview, trigger, approval_level: "default" })});`,
  );
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    if (isTitleRequest(request)) return titleResponse();
    return request.messages.some((m: { role: string }) => m.role === "tool")
      ? response("Scheduled.")
      : create;
  });
  await manager.startExtensions();
  const parent = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  const host = manager.extensionHostBridge.createHostProxy("fixture");
  expect(await host.models!.getSessionModel(parent.sessionId)).toEqual({
    modelRef,
    effort: "high",
  });
  const child = await manager.createThread(parent.sessionId, "schedule", {
    kind: "user",
    message: "Schedule a review.",
    title: "Scheduling",
    effort: "default",
  });
  expect(await finished).toEqual({ sessionId: child.sessionId, reason: "completed" });
  const tasks = await store.listSummaries();
  expect(tasks).toHaveLength(1);
  expect((await store.get(tasks[0]!.id))?.definition).toMatchObject({
    modelRef,
    effort: "default",
  });
});

test("startup catches up one missed schedule with no client and journals a readable conversation", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { fullCatalog: true });
  const store = createHostAutomationStore(dataDir);
  const task = await store.create({
    title: "Review",
    overview,
    workspaceRoot,
    trigger,
    modelRef,
    approvalLevel: "default",
    effort: "high",
  });
  const file = automationFilePath(dataDir, task.id);
  const saved = JSON.parse(await readFile(file, "utf8"));
  saved.definition.createdAtUnixMs -= 7_200_000;
  await writeFile(file, JSON.stringify(saved));
  const changes: Array<[string, boolean]> = [];
  let holds = 0;
  const manager = sessionManager(dataDir, {
    keepAlive() {
      holds++;
      return () => {
        holds--;
      };
    },
    onBackgroundSessionChanged: (id, running) => changes.push([id, running]),
  });
  const prompts: string[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    prompts.push(String(init?.body));
    return response("All clear.");
  });
  await manager.startExtensions();
  await expect
    .poll(async () => (await store.get(task.id))?.runs[0]?.status, { timeout: 8000 })
    .toBe("completed");
  const record = await store.get(task.id);
  assert.ok(record);
  const [run] = record.runs;
  assert.ok(run);
  expect(changes).toEqual([
    [run.sessionId, true],
    [run.sessionId, false],
  ]);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("automation.create_automation");
  expect(prompts[0]).toContain("<automation_trigger>");
  expect(prompts[0]).toContain(overview);
  expect(openSessionStore(dataDir).getSession(run.sessionId)).toMatchObject({
    initialized: true,
    kind: "automation",
    workspaceRoot,
    modelRef,
    origin: { automationId: task.id, automationRunId: run.id },
  });
  const host = new HostService(dataDir, manager);
  const doc = await host.handle("session.loadStored", { sessionId: run.sessionId });
  expect(doc).toMatchObject({
    projectedMessages: expect.arrayContaining([
      expect.objectContaining({ role: "user", content: overview }),
      expect.objectContaining({ role: "assistant", content: "All clear." }),
    ]),
  });
  await manager.refreshExtensions();
  expect(holds).toBe(1);
  await host.handle("host.toggleAutomation", { id: task.id, enabled: false });
  expect(holds).toBe(0);
  expect((await store.get(task.id))?.runs).toHaveLength(1);
});
