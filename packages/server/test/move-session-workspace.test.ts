import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DomainError } from "@spiritagent/api/errors";
import { clearWorkspaceCapabilityTrustSessionForTests } from "@spiritagent/config/workspace-trust";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import type { SessionWorkspaceChangedParams } from "../src/protocol/methods.js";
import type { WorkspaceCapabilityTrustDecision } from "../src/session-manager.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";

afterEach(() => clearWorkspaceCapabilityTrustSessionForTests());

describe("SessionManager.moveSessionWorkspace & Extension Domain Host", () => {
  it("moves between existing workspaces and no-workspace, persists updated_at, resets worktree without deleting it, and skips no-op", async () => {
    const { root, dataDir } = await sessionFixture();
    const wsA = path.join(root, "alpha");
    const wsB = path.join(root, "beta");
    const wtDir = path.join(root, "alpha.worktrees", "wt-demo");
    await Promise.all([
      mkdir(wsA, { recursive: true }),
      mkdir(wsB, { recursive: true }),
      mkdir(wtDir, { recursive: true }),
    ]);
    await writeFile(path.join(wsB, "AGENTS.md"), "# Beta Rules\nUse beta conventions.\n", "utf8");

    const workspaceChanges: SessionWorkspaceChangedParams[] = [];
    const manager = sessionManager(dataDir, {
      broadcastTrustRequest: (_sessionId, requestId) => {
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "deny"));
      },
      broadcastSessionWorkspaceChanged: (params) => workspaceChanges.push(params),
    });

    await manager.workspaceCatalog.remember(wsA);
    await manager.workspaceCatalog.remember(wsB);

    const hostProxy = manager.extensionHostBridge.createHostProxy("built-in/spirit");
    const listed = await hostProxy.workspaces!.list();
    assert.equal(listed.length, 2);

    const created = await manager.createSession({
      workspaceRoot: wtDir,
      hostKind: "desktop",
      workLocation: "worktree",
      worktreePath: wtDir,
      worktreeBranch: "feat/demo",
    });
    manager.attachSession("desktop-1", { sessionId: created.sessionId });

    const initialInfo = await hostProxy.sessions!.get(created.sessionId);
    assert.equal(initialInfo?.workLocation, "worktree");
    assert.equal(initialInfo?.worktreePath, wtDir);

    const store = openSessionStore(dataDir);
    const beforeRow = store.getSession(created.sessionId)!;

    await expect.poll(Date.now).toBeGreaterThan(beforeRow.updatedAtUnixMs);
    const movedToB = await hostProxy.sessions!.moveWorkspace(created.sessionId, {
      kind: "workspace",
      workspaceRoot: wsB,
    });

    assert.equal(movedToB.unchanged, false);
    assert.equal(movedToB.previousWorkspaceRoot, wtDir);
    assert.equal(movedToB.session.workspaceRoot, path.resolve(wsB));
    assert.equal(movedToB.session.workspaceBinding, "workspace");
    assert.equal(movedToB.session.workLocation, "local");
    assert.equal(movedToB.session.worktreePath, undefined);
    assert.equal(movedToB.session.worktreeBranch, undefined);
    assert.equal(existsSync(wtDir), true);

    const afterRow = store.getSession(created.sessionId)!;
    assert.equal(afterRow.workspaceRoot, path.resolve(wsB));
    assert.equal(afterRow.workLocation, "local");
    assert.equal(afterRow.worktreePath, undefined);
    assert.equal(afterRow.worktreeBranch, undefined);
    assert.ok(afterRow.updatedAtUnixMs > beforeRow.updatedAtUnixMs);

    assert.equal(workspaceChanges.length, 1);
    assert.equal(workspaceChanges[0]?.sessionId, created.sessionId);
    assert.equal(workspaceChanges[0]?.workspaceRoot, path.resolve(wsB));
    assert.equal(workspaceChanges[0]?.workspaceBinding, "project");

    const exported = (await manager.exportState(created.sessionId)) as {
      systemPrompts: { basicInfo?: string; rules?: string };
    };
    assert.ok(exported.systemPrompts.basicInfo?.includes(path.resolve(wsB)));
    assert.ok(exported.systemPrompts.rules?.includes("Beta Rules"));

    const noop = await hostProxy.sessions!.moveWorkspace(created.sessionId, {
      kind: "workspace",
      workspaceRoot: wsB,
    });
    assert.equal(noop.unchanged, true);
    assert.equal(workspaceChanges.length, 1);

    const movedToNone = await hostProxy.sessions!.moveWorkspace(created.sessionId, {
      kind: "none",
    });
    assert.equal(movedToNone.unchanged, false);
    assert.equal(movedToNone.session.workspaceRoot, path.resolve(homedir()));
    assert.equal(movedToNone.session.workspaceBinding, "none");
    assert.equal(workspaceChanges.length, 2);
    assert.equal(workspaceChanges[1]?.workspaceBinding, "none");

    await assert.rejects(
      () =>
        hostProxy.sessions!.moveWorkspace(created.sessionId, {
          kind: "workspace",
          workspaceRoot: path.join(root, "does-not-exist"),
        }),
      (err: unknown) => err instanceof DomainError && err.domainError.code === "invalid_workspace",
    );
  });

  it("isolates subagent workspace moves from parent and broadcasts, and honors denied vs allowed target workspace trust", async () => {
    const { root, dataDir } = await sessionFixture();
    const wsParent = path.join(root, "parent");
    const wsUntrusted = path.join(root, "untrusted");
    const wsTrusted = path.join(root, "trusted");
    await Promise.all([
      mkdir(wsParent, { recursive: true }),
      mkdir(path.join(wsUntrusted, ".spirit"), { recursive: true }),
      mkdir(path.join(wsTrusted, ".spirit"), { recursive: true }),
    ]);

    const mcpFile = JSON.stringify({
      servers: {
        targetMcp: {
          transport: { type: "stdio", command: "node", args: ["-e", "process.exit(0)"] },
        },
      },
    });
    await writeFile(path.join(wsUntrusted, ".spirit", "mcp.json"), mcpFile, "utf8");
    await writeFile(path.join(wsTrusted, ".spirit", "mcp.json"), mcpFile, "utf8");

    let trustDecision: WorkspaceCapabilityTrustDecision = "deny";
    const workspaceChanges: SessionWorkspaceChangedParams[] = [];

    const manager = sessionManager(dataDir, {
      broadcastTrustRequest: (_sessionId, requestId) => {
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, trustDecision));
      },
      broadcastSessionWorkspaceChanged: (params) => workspaceChanges.push(params),
    });

    await manager.workspaceCatalog.remember(wsParent);
    await manager.workspaceCatalog.remember(wsUntrusted);
    await manager.workspaceCatalog.remember(wsTrusted);

    const parent = await manager.createSession({ workspaceRoot: wsParent, hostKind: "desktop" });
    manager.attachSession("desktop-1", { sessionId: parent.sessionId });

    const subagent = await manager.createSession({
      workspaceRoot: wsParent,
      hostKind: "desktop",
      sessionKind: "subagent",
      origin: {
        subagentOrigin: {
          parentSessionId: parent.sessionId,
          parentToolCallId: "call-sub-1",
        },
      },
    });

    trustDecision = "deny";
    const deniedMove = await manager.moveSessionWorkspace(subagent.sessionId, {
      kind: "workspace",
      workspaceRoot: wsUntrusted,
    });
    assert.equal(deniedMove.unchanged, false);
    assert.equal(deniedMove.untrustedCapabilitiesSkipped, true);
    assert.equal(deniedMove.session.workspaceRoot, path.resolve(wsUntrusted));
    assert.equal(manager.getSessionInfo(parent.sessionId)?.workspaceRoot, path.resolve(wsParent));
    assert.equal(workspaceChanges.length, 0);
    const subServersDenied = (await manager.mcpCall(
      subagent.sessionId,
      "listMcpServers",
      {},
    )) as Array<{ name: string }>;
    assert.ok(!subServersDenied.some((s) => s.name === "targetMcp"));

    trustDecision = "allowOnce";
    const allowedMove = await manager.moveSessionWorkspace(parent.sessionId, {
      kind: "workspace",
      workspaceRoot: wsTrusted,
    });
    assert.equal(allowedMove.unchanged, false);
    assert.equal(allowedMove.untrustedCapabilitiesSkipped, undefined);
    assert.equal(workspaceChanges.length, 1);
    assert.equal(workspaceChanges[0]?.sessionId, parent.sessionId);
    const parentServersAllowed = (await manager.mcpCall(
      parent.sessionId,
      "listMcpServers",
      {},
    )) as Array<{ name: string }>;
    assert.ok(parentServersAllowed.some((s) => s.name === "targetMcp"));
  });

  it("allows moving workspace while a background task is active and keeps the task running", async () => {
    const { root, dataDir } = await sessionFixture();
    const wsA = path.join(root, "ws-a");
    const wsB = path.join(root, "ws-b");
    await Promise.all([mkdir(wsA, { recursive: true }), mkdir(wsB, { recursive: true })]);

    const manager = sessionManager(dataDir, {
      broadcastTrustRequest: (_sessionId, requestId) => {
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "deny"));
      },
    });

    await manager.workspaceCatalog.remember(wsA);
    await manager.workspaceCatalog.remember(wsB);

    const created = await manager.createSession({ workspaceRoot: wsA, hostKind: "cli" });
    manager.attachSession("cli-1", { sessionId: created.sessionId });

    const internalSession = (
      manager as unknown as {
        sessions: Map<
          string,
          { runtimeResult: { tasks: import("@spiritagent/agent-core").SessionTaskManager } }
        >;
      }
    ).sessions.get(created.sessionId)!;
    let releaseTask!: () => void;
    const taskGate = new Promise<void>((resolve) => {
      releaseTask = resolve;
    });
    const taskId = await internalSession.runtimeResult.tasks.launch(
      {
        runtimeId: "main",
        kind: "execute",
        toolCallId: "shell-bg-1",
        input: "sleep 10",
        argumentsJson: '{"command":"sleep 10"}',
      },
      async (ctx) => {
        await ctx.writeOutput(`cwd:${wsA}\n`);
        await taskGate;
        return {
          output: {
            content: [{ type: "text", text: `done:${wsA}` }],
            summaryText: `done:${wsA}`,
          },
          failed: false,
        };
      },
    );

    assert.equal(manager.hasActiveBackgroundTasks(created.sessionId), true);

    const moved = await manager.moveSessionWorkspace(created.sessionId, {
      kind: "workspace",
      workspaceRoot: wsB,
    });
    assert.equal(moved.unchanged, false);
    assert.equal(moved.session.workspaceRoot, path.resolve(wsB));
    assert.equal(manager.hasActiveBackgroundTasks(created.sessionId), true);

    releaseTask();
    await expect
      .poll(
        () => internalSession.runtimeResult.tasks.record(taskId, { runtimeId: "main" })?.status,
        { timeout: 2_000 },
      )
      .toBe("completed");
  });

  it("preserves no-workspace and denied-trust restrictions across replaceConfig()", async () => {
    const { root, dataDir } = await sessionFixture();
    const wsStart = path.join(root, "start");
    const wsDenied = path.join(root, "denied");
    await Promise.all([
      mkdir(wsStart, { recursive: true }),
      mkdir(path.join(wsDenied, ".spirit"), { recursive: true }),
    ]);
    await writeFile(
      path.join(wsDenied, ".spirit", "mcp.json"),
      JSON.stringify({
        servers: {
          blockedMcp: {
            transport: { type: "stdio", command: "node", args: ["-e", "process.exit(0)"] },
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      path.join(wsDenied, ".spirit", "on-start.sh"),
      "#!/bin/sh\necho blocked\n",
      "utf8",
    );
    await writeFile(
      path.join(wsDenied, ".spirit", "hooks.json"),
      JSON.stringify({
        version: 1,
        hooks: { sessionStart: [{ command: "./on-start.sh" }] },
      }),
      "utf8",
    );
    await writeFile(path.join(wsDenied, "AGENTS.md"), "# Denied Workspace Rules\n", "utf8");

    const manager = sessionManager(dataDir, {
      broadcastTrustRequest: (_sessionId, requestId) => {
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "deny"));
      },
    });

    await manager.workspaceCatalog.remember(wsStart);
    await manager.workspaceCatalog.remember(wsDenied);

    const created = await manager.createSession({ workspaceRoot: wsStart, hostKind: "desktop" });
    manager.attachSession("desktop-1", { sessionId: created.sessionId });

    const deniedMove = await manager.moveSessionWorkspace(created.sessionId, {
      kind: "workspace",
      workspaceRoot: wsDenied,
    });
    assert.equal(deniedMove.untrustedCapabilitiesSkipped, true);

    await manager.replaceConfig(created.sessionId);
    const serversAfterReplace = (await manager.mcpCall(
      created.sessionId,
      "listMcpServers",
      {},
    )) as Array<{ name: string }>;
    assert.ok(!serversAfterReplace.some((server) => server.name === "blockedMcp"));

    await manager.moveSessionWorkspace(created.sessionId, { kind: "none" });
    await manager.replaceConfig(created.sessionId);

    const internalSession = (
      manager as unknown as {
        sessions: Map<
          string,
          {
            includeWorkspaceScope: boolean;
            allowWorkspaceHooks: boolean | undefined;
            includeWorkspaceMcp: boolean;
          }
        >;
      }
    ).sessions.get(created.sessionId)!;
    assert.equal(internalSession.includeWorkspaceScope, false);
    assert.equal(internalSession.allowWorkspaceHooks, false);
    assert.equal(internalSession.includeWorkspaceMcp, false);
  });

  it("swaps runtime metadata synchronously before awaiting MCP ensureToolingCache and aborts persist/broadcast if closed mid-move", async () => {
    const { root, dataDir } = await sessionFixture();
    const wsStart = path.join(root, "start");
    const wsTarget = path.join(root, "target");
    await Promise.all([
      mkdir(wsStart, { recursive: true }),
      mkdir(path.join(wsTarget, ".spirit"), { recursive: true }),
    ]);
    await writeFile(
      path.join(wsTarget, ".spirit", "mcp.json"),
      JSON.stringify({
        servers: {
          cachedMcp: {
            transport: { type: "stdio", command: "node", args: ["-e", "process.exit(0)"] },
          },
        },
      }),
      "utf8",
    );

    const workspaceChanges: SessionWorkspaceChangedParams[] = [];
    const manager = sessionManager(dataDir, {
      broadcastTrustRequest: (_sessionId, requestId) => {
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "allowOnce"));
      },
      broadcastSessionWorkspaceChanged: (params) => workspaceChanges.push(params),
    });

    await manager.workspaceCatalog.remember(wsStart);
    await manager.workspaceCatalog.remember(wsTarget);

    // Pause the refresh so the session can close while the new workspace is visible.
    const targetMcp = manager.mcpRegistry.forWorkspace(wsTarget, {
      enableMcpApps: true,
      includeWorkspace: true,
    });
    await targetMcp.waitForInitialToolingCache();

    let releaseEnsure!: () => void;
    const ensureGate = new Promise<void>((resolve) => {
      releaseEnsure = resolve;
    });
    let ensureEntered!: () => void;
    const ensureEnteredPromise = new Promise<void>((resolve) => {
      ensureEntered = resolve;
    });
    const origEnsure = targetMcp.ensureToolingCache.bind(targetMcp);
    targetMcp.ensureToolingCache = async () => {
      ensureEntered();
      await ensureGate;
      await origEnsure();
    };

    const session = await manager.createSession({ workspaceRoot: wsStart, hostKind: "desktop" });
    manager.attachSession("desktop-1", { sessionId: session.sessionId });

    const movePromise = manager.moveSessionWorkspace(session.sessionId, {
      kind: "workspace",
      workspaceRoot: wsTarget,
    });
    await ensureEnteredPromise;
    assert.equal(manager.getSessionInfo(session.sessionId)?.workspaceRoot, path.resolve(wsTarget));

    const closePromise = manager.closeSession(session.sessionId);
    releaseEnsure();
    await assert.rejects(
      () => movePromise,
      (error: unknown) =>
        error instanceof DomainError && error.domainError.code === "session_not_found",
    );
    await closePromise;
    assert.equal(workspaceChanges.length, 0);
  });
});
