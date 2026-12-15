import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import type { WorkspaceCapabilityTrustRequest } from "@spiritagent/api/workspace-trust";
import { clearWorkspaceCapabilityTrustSessionForTests } from "@spiritagent/config/workspace-trust";

import { SessionManager, type WorkspaceCapabilityTrustDecision } from "../src/session-manager.js";

const tempDirs: string[] = [];

afterEach(async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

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
  it("prompts once with both Hooks and Workspace MCP items, honors deny and allowOnce, and isolates no-ws MCP cache", async () => {
    const root = await makeTempDir("wt-");
    const dataDir = path.join(root, "d");
    const wsA = path.join(root, "ws-a");
    const wsB = path.join(root, "ws-b");
    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(wsA, { recursive: true }),
      mkdir(wsB, { recursive: true }),
    ]);
    await writeWorkspaceCapabilities(wsA, { hooks: true, mcp: true });
    await writeWorkspaceCapabilities(wsB, { hooks: true, mcp: true });

    const prompted: Array<{
      sessionId: string;
      requestId: string;
      request: WorkspaceCapabilityTrustRequest;
    }> = [];
    let nextDecision: WorkspaceCapabilityTrustDecision = "deny";

    const manager = new SessionManager(dataDir, {
      broadcastRuntimeEvent: () => {},
      broadcastTurnFinished: () => {},
      broadcastSnapshot: () => {},
      broadcastFileChange: () => {},
      broadcastTrustRequest: (sessionId, requestId, request) => {
        prompted.push({ sessionId, requestId, request });
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, nextDecision));
      },
    });

    try {
      const session = await manager.createSession({ workspaceRoot: wsA, hostKind: "desktop" });
      manager.attachSession("client-1", { sessionId: session.sessionId });

      // 1. Deny combined Hooks + MCP trust for wsA.
      nextDecision = "deny";
      const denied = await manager.ensureSessionWorkspaceTrust(session.sessionId, wsA);
      assert.equal(prompted.length, 1);
      assert.equal(prompted[0]?.sessionId, session.sessionId);
      assert.equal(prompted[0]?.request.hooks.length, 1);
      assert.equal(prompted[0]?.request.mcp?.items.length, 1);
      assert.equal(prompted[0]?.request.mcp?.items[0]?.name, "localDemo");
      assert.deepEqual(denied, {
        allowWorkspaceHooks: false,
        allowWorkspaceMcp: false,
        untrustedCapabilitiesSkipped: true,
      });

      // 2. AllowOnce combined Hooks + MCP trust for wsB.
      nextDecision = "allowOnce";
      const allowed = await manager.ensureSessionWorkspaceTrust(session.sessionId, wsB);
      assert.equal(prompted.length, 2);
      assert.deepEqual(allowed, {
        allowWorkspaceHooks: true,
        allowWorkspaceMcp: true,
        untrustedCapabilitiesSkipped: false,
      });

      // 3. Per-session isolation: ws vs no-ws MCP services are distinct cache entries.
      const withWs = manager.mcpRegistry.forWorkspace(wsB, { includeWorkspace: true });
      const withoutWs = manager.mcpRegistry.forWorkspace(wsB, { includeWorkspace: false });
      assert.notEqual(withWs, withoutWs);
      assert.ok((await withWs.listServers()).some((server) => server.name === "localDemo"));
      assert.ok(!(await withoutWs.listServers()).some((server) => server.name === "localDemo"));

      // 4. Home directory (no-workspace) never prompts.
      const noneOutcome = await manager.ensureSessionWorkspaceTrust(session.sessionId, homedir());
      assert.equal(prompted.length, 2);
      assert.deepEqual(noneOutcome, {
        allowWorkspaceHooks: false,
        allowWorkspaceMcp: false,
        untrustedCapabilitiesSkipped: false,
      });
    } finally {
      await manager.shutdown();
    }
  });

  it("routes subagent workspace trust prompts to the attached parent session", async () => {
    const root = await makeTempDir("st-");
    const dataDir = path.join(root, "d");
    const wsParent = path.join(root, "ws-parent");
    const wsTarget = path.join(root, "ws-target");
    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(wsParent, { recursive: true }),
      mkdir(wsTarget, { recursive: true }),
    ]);
    await writeWorkspaceCapabilities(wsTarget, { hooks: false, mcp: true });

    const routedSessionIds: string[] = [];
    const manager = new SessionManager(dataDir, {
      broadcastRuntimeEvent: () => {},
      broadcastTurnFinished: () => {},
      broadcastSnapshot: () => {},
      broadcastFileChange: () => {},
      broadcastTrustRequest: (sessionId, requestId) => {
        routedSessionIds.push(sessionId);
        assert.equal(manager.pendingTrustSessionId(requestId), sessionId);
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "allowOnce"));
      },
    });

    try {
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

      const outcome = await manager.ensureSessionWorkspaceTrust(child.sessionId, wsTarget);
      assert.deepEqual(routedSessionIds, [parent.sessionId]);
      assert.equal(outcome.allowWorkspaceMcp, true);
      assert.equal(outcome.untrustedCapabilitiesSkipped, false);
    } finally {
      await manager.shutdown();
    }
  });
});
