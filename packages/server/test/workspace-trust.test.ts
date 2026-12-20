import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { DomainError } from "@spiritagent/api/errors";
import type { StoredSessionDocument } from "@spiritagent/api/stored-sessions";
import type { WorkspaceCapabilityTrustRequest } from "@spiritagent/api/workspace-trust";
import { clearWorkspaceCapabilityTrustSessionForTests } from "@spiritagent/config/workspace-trust";

import type { WorkspaceCapabilityTrustDecision } from "../src/session-manager.js";
import { executeStoredSessionCommand } from "../src/stored-session-service.js";
import { response } from "./model-responses.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";

afterEach(() => clearWorkspaceCapabilityTrustSessionForTests());

async function writeWorkspaceCapabilities(
  workspaceRoot: string,
  options: { hooks?: boolean; mcp?: boolean },
): Promise<void> {
  const spiritDir = path.join(workspaceRoot, ".spirit");
  await mkdir(spiritDir, { recursive: true });
  if (options.hooks) {
    await writeFile(path.join(spiritDir, "on-start.sh"), "#!/bin/sh\necho ok\n", "utf8");
    await writeFile(
      path.join(spiritDir, "hooks.json"),
      JSON.stringify({
        version: 1,
        hooks: {
          sessionStart: [{ command: "./on-start.sh" }],
        },
      }),
      "utf8",
    );
  }
  if (options.mcp) {
    await writeFile(
      path.join(spiritDir, "mcp.json"),
      JSON.stringify({
        servers: {
          localDemo: {
            transport: { type: "stdio", command: "node", args: ["-e", "process.exit(0)"] },
          },
        },
      }),
      "utf8",
    );
  }
}

describe("Daemon unified workspace Hooks + MCP trust", () => {
  it("isolates temporary background grants and preserves the display prompt after startup hook context", async () => {
    const { dataDir, workspaceRoot } = await sessionFixture();
    await writeWorkspaceCapabilities(workspaceRoot, { hooks: true, mcp: true });
    const script = path.join(workspaceRoot, ".spirit", "on-start.sh");
    await writeFile(
      script,
      `#!/bin/sh
cat > /dev/null
echo '{"additionalContext":"Workspace startup context"}'
`,
    );
    await chmod(script, 0o755);
    const prompted: WorkspaceCapabilityTrustRequest[] = [];
    const manager = sessionManager(dataDir, {
      broadcastTrustRequest: (_sessionId, requestId, request) => {
        prompted.push(request);
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "deny"));
      },
    });
    const interactive = await manager.createSession({ workspaceRoot, hostKind: "cli" });
    const sessionId = randomUUID();
    const servers = async (id: string) =>
      ((await manager.mcpCall(id, "listMcpServers", {})) as Array<{ name: string }>).map(
        (server) => server.name,
      );
    let finish!: (value: Response) => void;
    const pendingResponse = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    setLlmFetchTransportOverrideForTests(() => pendingResponse);
    const { result } = await manager.extensionHostBridge
      .createHostProxy("fixture")
      .background!.start({
        sessionId,
        workspaceRoot,
        modelRef: { providerId: "fixture", name: "fixture-model" },
        approvalLevel: "bypass-approval",
        title: "Check project",
        prompt: "<automation_trigger>Scheduled run</automation_trigger>\nCheck project",
        displayPrompt: "Check project",
      });
    manager.attachSession("viewer", { sessionId });
    expect(await servers(sessionId)).toContain("localDemo");
    expect(await servers(interactive.sessionId)).not.toContain("localDemo");
    expect(prompted).toHaveLength(0);
    const mcpFile = path.join(workspaceRoot, ".spirit", "mcp.json");
    await writeFile(
      mcpFile,
      JSON.stringify({
        servers: {
          changed: {
            transport: { type: "stdio", command: "node", args: ["-e", "process.exit(0)"] },
          },
        },
      }),
    );
    expect(await servers(sessionId)).not.toContain("changed");
    await writeWorkspaceCapabilities(workspaceRoot, { mcp: true });
    expect(await servers(sessionId)).toContain("localDemo");
    finish(response("Checked."));
    expect(await result).toEqual({ status: "completed", finalReply: "Checked." });
    expect(await servers(sessionId)).not.toContain("localDemo");
    const document = (await executeStoredSessionCommand(
      "session.loadStored",
      { sessionId },
      {
        sessions: manager,
        spiritDataDir: dataDir,
      },
    )) as StoredSessionDocument;
    expect(JSON.stringify(document.llmHistory)).toContain("Workspace startup context");
    expect(document.projectedMessages?.map((message) => message.content)).toEqual([
      "Check project",
      "Checked.",
    ]);
    await manager.runSessionStart(interactive.sessionId, "open");
    expect(prompted).toHaveLength(1);
    expect(prompted[0]?.hooks).toHaveLength(1);
    expect(prompted[0]?.mcp?.items[0]?.name).toBe("localDemo");
  });

  it("prompts once with both Hooks and Workspace MCP items, honors deny and allowOnce, and isolates no-ws MCP cache", async () => {
    const { root, dataDir } = await sessionFixture();
    const wsA = path.join(root, "ws-a");
    const wsB = path.join(root, "ws-b");
    await Promise.all([mkdir(wsA, { recursive: true }), mkdir(wsB, { recursive: true })]);
    await writeWorkspaceCapabilities(wsA, { hooks: true, mcp: true });
    await writeWorkspaceCapabilities(wsB, { hooks: true, mcp: true });

    const prompted: Array<{
      sessionId: string;
      requestId: string;
      request: WorkspaceCapabilityTrustRequest;
    }> = [];
    let nextDecision: WorkspaceCapabilityTrustDecision = "deny";

    const manager = sessionManager(dataDir, {
      broadcastTrustRequest: (sessionId, requestId, request) => {
        prompted.push({ sessionId, requestId, request });
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, nextDecision));
      },
    });

    const session = await manager.createSession({ workspaceRoot: wsA, hostKind: "desktop" });
    manager.attachSession("client-1", { sessionId: session.sessionId });

    const denied = await manager.ensureSessionWorkspaceTrust(session.sessionId, wsA);
    assert.equal(prompted.length, 1);
    assert.equal(prompted[0]?.sessionId, session.sessionId);
    assert.equal(prompted[0]?.request.hooks.length, 1);
    assert.equal(prompted[0]?.request.mcp?.items.length, 1);
    assert.equal(prompted[0]?.request.mcp?.items[0]?.name, "localDemo");
    assert.deepEqual(denied, {
      allowWorkspaceHooks: false,
      allowWorkspaceMcp: false,
      workspaceMcpActive: false,
      untrustedCapabilitiesSkipped: true,
    });

    nextDecision = "allowOnce";
    const allowed = await manager.ensureSessionWorkspaceTrust(session.sessionId, wsB);
    assert.equal(prompted.length, 2);
    assert.deepEqual(allowed, {
      allowWorkspaceHooks: true,
      allowWorkspaceMcp: true,
      workspaceMcpActive: true,
      untrustedCapabilitiesSkipped: false,
    });

    const withWs = manager.mcpRegistry.forWorkspace(wsB, { includeWorkspace: true });
    const withoutWs = manager.mcpRegistry.forWorkspace(wsB, { includeWorkspace: false });
    assert.notEqual(withWs, withoutWs);
    assert.ok((await withWs.listServers()).some((server) => server.name === "localDemo"));
    assert.ok(!(await withoutWs.listServers()).some((server) => server.name === "localDemo"));

    const noneOutcome = await manager.ensureSessionWorkspaceTrust(session.sessionId, homedir());
    assert.equal(prompted.length, 2);
    assert.deepEqual(noneOutcome, {
      allowWorkspaceHooks: false,
      allowWorkspaceMcp: false,
      workspaceMcpActive: false,
      untrustedCapabilitiesSkipped: false,
    });
  });

  it.each([false, true])(
    "routes subagent trust prompts to an attached ancestor (closed intermediate = %s)",
    async (nested) => {
      const { root, dataDir } = await sessionFixture();
      const wsParent = path.join(root, "ws-parent");
      const wsTarget = path.join(root, "ws-target");
      await Promise.all([
        mkdir(wsParent, { recursive: true }),
        mkdir(wsTarget, { recursive: true }),
      ]);
      await writeWorkspaceCapabilities(wsTarget, { hooks: false, mcp: true });

      const routedSessionIds: string[] = [];
      const manager = sessionManager(dataDir, {
        broadcastTrustRequest: (sessionId, requestId) => {
          routedSessionIds.push(sessionId);
          assert.equal(manager.pendingTrustSessionId(requestId), sessionId);
          queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "allowOnce"));
        },
      });

      const parent = await manager.createSession({ workspaceRoot: wsParent, hostKind: "desktop" });
      manager.attachSession("desktop-1", { sessionId: parent.sessionId });
      const child = await manager.createSession({
        workspaceRoot: wsParent,
        hostKind: "desktop",
        sessionKind: "subagent",
        origin: {
          subagentOrigin: {
            parentSessionId: parent.sessionId,
            parentToolCallId: "call-1",
          },
        },
      });

      let requester = child;
      if (nested) {
        requester = await manager.createSession({
          workspaceRoot: wsParent,
          hostKind: "desktop",
          sessionKind: "subagent",
          origin: {
            subagentOrigin: { parentSessionId: child.sessionId, parentToolCallId: "call-2" },
          },
        });
        await manager.closeSession(child.sessionId);
      }
      const outcome = await manager.ensureSessionWorkspaceTrust(requester.sessionId, wsTarget);
      assert.deepEqual(routedSessionIds, [parent.sessionId]);
      assert.equal(outcome.allowWorkspaceMcp, true);
      assert.equal(outcome.workspaceMcpActive, true);
      assert.equal(outcome.untrustedCapabilitiesSkipped, false);
    },
  );

  it("distinguishes absent workspace capabilities from denied so clean workspaces stay open to later hooks and MCP", async () => {
    const { root, dataDir } = await sessionFixture();
    const wsClean = path.join(root, "ws-clean");
    const wsStart = path.join(root, "ws-start");
    await Promise.all([mkdir(wsClean, { recursive: true }), mkdir(wsStart, { recursive: true })]);

    const manager = sessionManager(dataDir, {
      broadcastTrustRequest: (_sessionId, requestId) => {
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "allowOnce"));
      },
    });

    await manager.workspaceCatalog.remember(wsStart);
    await manager.workspaceCatalog.remember(wsClean);
    const session = await manager.createSession({ workspaceRoot: wsStart, hostKind: "desktop" });
    manager.attachSession("client-1", { sessionId: session.sessionId });

    const cleanOutcome = await manager.ensureSessionWorkspaceTrust(session.sessionId, wsClean);
    assert.deepEqual(cleanOutcome, {
      allowWorkspaceHooks: undefined,
      allowWorkspaceMcp: true,
      workspaceMcpActive: false,
      untrustedCapabilitiesSkipped: false,
    });

    await manager.moveSessionWorkspace(session.sessionId, {
      kind: "workspace",
      workspaceRoot: wsClean,
    });

    // Later adding and trusting workspace MCP must become visible without requiring another move.
    await writeWorkspaceCapabilities(wsClean, { hooks: false, mcp: true });
    const granted = await manager.ensureSessionWorkspaceTrust(session.sessionId, wsClean);
    assert.equal(granted.allowWorkspaceMcp, true);
    assert.equal(granted.workspaceMcpActive, true);
    const servers = (await manager.mcpCall(session.sessionId, "listMcpServers", {})) as Array<{
      name: string;
    }>;
    assert.ok(servers.some((server) => server.name === "localDemo"));
  });

  it("never persists synthetic trust denials (0 recipients, detach, subagent destroy, abort) and cancels aborted moves", async () => {
    const { root, dataDir } = await sessionFixture();
    const wsStart = path.join(root, "ws-start");
    const wsTarget = path.join(root, "ws-target");
    await Promise.all([mkdir(wsStart, { recursive: true }), mkdir(wsTarget, { recursive: true })]);
    await writeWorkspaceCapabilities(wsTarget, { hooks: true, mcp: true });

    let mode: "no-recipients" | "hold" | "allow" = "no-recipients";
    const pendingIds: string[] = [];

    const manager = sessionManager(dataDir, {
      broadcastTrustRequest: (_sessionId, requestId) => {
        if (mode === "no-recipients") {
          return false;
        }
        pendingIds.push(requestId);
        if (mode === "allow") {
          queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "allowOnce"));
        }
        return true;
      },
    });

    await manager.workspaceCatalog.remember(wsStart);
    await manager.workspaceCatalog.remember(wsTarget);
    const session = await manager.createSession({ workspaceRoot: wsStart, hostKind: "desktop" });
    manager.attachSession("client-1", { sessionId: session.sessionId });

    const zeroRecip = await manager.ensureSessionWorkspaceTrust(session.sessionId, wsTarget);
    assert.equal(zeroRecip.allowWorkspaceHooks, false);
    assert.equal(zeroRecip.allowWorkspaceMcp, false);
    assert.equal(zeroRecip.untrustedCapabilitiesSkipped, true);

    mode = "hold";
    const detachTrustPromise = manager.ensureSessionWorkspaceTrust(session.sessionId, wsTarget);
    await expect.poll(() => pendingIds.length).toBe(1);
    await manager.detachSession("client-1", session.sessionId);
    const afterDetach = await detachTrustPromise;
    assert.equal(afterDetach.untrustedCapabilitiesSkipped, true);
    assert.equal(manager.pendingTrustSessionId(pendingIds[0]!), undefined);

    manager.attachSession("client-1", { sessionId: session.sessionId });
    const sub = await manager.createSession({
      workspaceRoot: wsStart,
      hostKind: "desktop",
      sessionKind: "subagent",
      origin: {
        subagentOrigin: { parentSessionId: session.sessionId, parentToolCallId: "call-sub-x" },
      },
    });
    const subTrustPromise = manager.ensureSessionWorkspaceTrust(sub.sessionId, wsTarget);
    await expect.poll(() => pendingIds.length).toBe(2);
    assert.equal(manager.pendingTrustSessionId(pendingIds[1]!), session.sessionId);
    await manager.closeSession(sub.sessionId);
    const afterSubClose = await subTrustPromise;
    assert.equal(afterSubClose.untrustedCapabilitiesSkipped, true);
    assert.equal(manager.pendingTrustSessionId(pendingIds[1]!), undefined);

    const movePromise = manager.moveSessionWorkspace(session.sessionId, {
      kind: "workspace",
      workspaceRoot: wsTarget,
    });
    await expect.poll(() => pendingIds.length).toBe(3);
    await manager.abort(session.sessionId);
    await assert.rejects(
      () => movePromise,
      (error: unknown) => error instanceof DomainError && error.domainError.code === "aborted",
    );
    assert.equal(manager.getSessionInfo(session.sessionId)?.workspaceRoot, path.resolve(wsStart));

    // Only an explicit denial should suppress future prompts.
    mode = "allow";
    const allowed = await manager.ensureSessionWorkspaceTrust(session.sessionId, wsTarget);
    assert.equal(allowed.allowWorkspaceHooks, true);
    assert.equal(allowed.allowWorkspaceMcp, true);
    assert.equal(allowed.workspaceMcpActive, true);
    assert.equal(allowed.untrustedCapabilitiesSkipped, false);
  });
});
