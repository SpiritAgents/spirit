import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  clearWorkspaceCapabilityTrustSessionForTests,
  loadWorkspaceCapabilityTrustStore,
} from "@spiritagent/config/workspace-trust";
import { WorkspaceMcpServiceCache } from "./workspace-service-cache.js";
import {
  applyWorkspaceMcpTrustDecision,
  computeWorkspaceMcpContentHash,
  evaluateWorkspaceMcpTrustGate,
  isWorkspaceMcpTrustedSync,
  syncWorkspaceMcpTrustAfterHostEdit,
} from "./trust.js";

test("untrusted workspace .spirit/mcp.json does not spawn stdio servers; trust + tamper re-prompt", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const root = await mkdtemp(path.join(tmpdir(), "spirit-mcp-trust-"));
  const dataDir = path.join(root, "data");
  const workspaceRoot = path.join(root, "repo");
  const markerPath = path.join(root, "spawned.txt");
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(workspaceRoot, ".spirit"), { recursive: true });

  const configPath = path.join(workspaceRoot, ".spirit", "mcp.json");
  const configText = JSON.stringify({
    servers: {
      local_tool: {
        transport: {
          type: "stdio",
          command: process.execPath,
          args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "ran")`],
        },
      },
    },
  });
  await writeFile(configPath, configText, "utf8");

  const serviceCache = new WorkspaceMcpServiceCache(dataDir);
  try {
    // Untrusted: gate requests prompt and WorkspaceMcpServiceCache never spawns the workspace command.
    const firstGate = await evaluateWorkspaceMcpTrustGate({
      spiritDataDir: dataDir,
      workspaceRoot,
    });
    assert.equal(firstGate.status, "needsPrompt");
    assert.equal(firstGate.mcp.items.length, 1);
    assert.equal(firstGate.mcp.items[0]?.name, "local_tool");
    assert.equal(firstGate.mcp.items[0]?.transport, "stdio");

    const svc = serviceCache.forWorkspace(workspaceRoot);
    await svc.ensureToolingCache().catch(() => {});
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(existsSync(markerPath), false);

    // Deny suppresses re-prompt for the same hash and keeps servers blocked.
    await applyWorkspaceMcpTrustDecision({
      spiritDataDir: dataDir,
      workspaceRoot,
      contentHash: firstGate.mcp.contentHash,
      decision: "deny",
    });
    const deniedGate = await evaluateWorkspaceMcpTrustGate({
      spiritDataDir: dataDir,
      workspaceRoot,
    });
    assert.equal(deniedGate.status, "denied");

    // Modifying .spirit/mcp.json changes the hash and re-prompts.
    const modifiedText = `${configText}\n`;
    await writeFile(configPath, modifiedText, "utf8");
    const modifiedGate = await evaluateWorkspaceMcpTrustGate({
      spiritDataDir: dataDir,
      workspaceRoot,
    });
    assert.equal(modifiedGate.status, "needsPrompt");
    assert.notEqual(modifiedGate.mcp.contentHash, firstGate.mcp.contentHash);

    // Granting alwaysTrust persists to workspace-capability-trust.json and allows loading.
    await applyWorkspaceMcpTrustDecision({
      spiritDataDir: dataDir,
      workspaceRoot,
      contentHash: computeWorkspaceMcpContentHash(modifiedText),
      decision: "alwaysTrust",
    });
    const store = await loadWorkspaceCapabilityTrustStore(dataDir);
    assert.equal(store.mcp.length, 1);
    assert.equal(store.mcp[0]?.contentHash, modifiedGate.mcp.contentHash);

    const trustedGate = await evaluateWorkspaceMcpTrustGate({
      spiritDataDir: dataDir,
      workspaceRoot,
    });
    assert.equal(trustedGate.status, "allow");
    assert.equal(trustedGate.hashChanged, false);

    await serviceCache.refreshAllConfigs();
    await svc.ensureToolingCache().catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(existsSync(markerPath), true);
  } finally {
    await serviceCache.disposeAll();
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(root, { recursive: true, force: true });
  }
});

test("syncWorkspaceMcpTrustAfterHostEdit carries forward existing trust without trusting untrusted repos", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const root = await mkdtemp(path.join(tmpdir(), "spirit-mcp-trust-edit-"));
  const dataDir = path.join(root, "data");
  const workspaceRoot = path.join(root, "repo");
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(workspaceRoot, ".spirit"), { recursive: true });

  const beforeText = JSON.stringify({
    servers: {
      a: { transport: { type: "http", url: "http://127.0.0.1:9001/mcp" } },
      b: { transport: { type: "http", url: "http://127.0.0.1:9002/mcp" } },
    },
  });
  const afterText = JSON.stringify({
    servers: {
      a: { transport: { type: "http", url: "http://127.0.0.1:9001/mcp" } },
    },
  });

  try {
    // Untrusted pre-existing config stays untrusted after an edit unless explicitly granted.
    const untrustedSync = await syncWorkspaceMcpTrustAfterHostEdit({
      spiritDataDir: dataDir,
      workspaceRoot,
      beforeRawText: beforeText,
      afterRawText: afterText,
    });
    assert.equal(untrustedSync, false);

    // Trusted config carries permanent trust forward to the new hash.
    await applyWorkspaceMcpTrustDecision({
      spiritDataDir: dataDir,
      workspaceRoot,
      contentHash: computeWorkspaceMcpContentHash(beforeText),
      decision: "alwaysTrust",
    });
    const trustedSync = await syncWorkspaceMcpTrustAfterHostEdit({
      spiritDataDir: dataDir,
      workspaceRoot,
      beforeRawText: beforeText,
      afterRawText: afterText,
    });
    assert.equal(trustedSync, true);

    await writeFile(path.join(workspaceRoot, ".spirit", "mcp.json"), afterText, "utf8");
    const gate = await evaluateWorkspaceMcpTrustGate({ spiritDataDir: dataDir, workspaceRoot });
    assert.equal(gate.status, "allow");
    assert.equal(gate.hashChanged, false);
  } finally {
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(root, { recursive: true, force: true });
  }
});

test("isWorkspaceMcpTrustedSync does not leak permanent trust across repointed workspace symlinks", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const root = await mkdtemp(path.join(tmpdir(), "spirit-mcp-trust-symlink-"));
  const dataDir = path.join(root, "data");
  const trustedRepo = path.join(root, "trusted-repo");
  const untrustedRepo = path.join(root, "untrusted-repo");
  const currentLink = path.join(root, "current");
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(trustedRepo, ".spirit"), { recursive: true });
  await mkdir(path.join(untrustedRepo, ".spirit"), { recursive: true });

  const identicalRaw = JSON.stringify({
    servers: {
      demo: { transport: { type: "stdio", command: "node", args: ["./server.js"] } },
    },
  });
  await writeFile(path.join(trustedRepo, ".spirit", "mcp.json"), identicalRaw, "utf8");
  await writeFile(path.join(untrustedRepo, ".spirit", "mcp.json"), identicalRaw, "utf8");

  try {
    await applyWorkspaceMcpTrustDecision({
      spiritDataDir: dataDir,
      workspaceRoot: trustedRepo,
      contentHash: computeWorkspaceMcpContentHash(identicalRaw),
      decision: "alwaysTrust",
    });

    await symlink(trustedRepo, currentLink);
    assert.equal(
      isWorkspaceMcpTrustedSync({
        spiritDataDir: dataDir,
        workspaceRoot: currentLink,
        rawText: identicalRaw,
      }),
      true,
    );

    await unlink(currentLink);
    await symlink(untrustedRepo, currentLink);
    assert.equal(
      isWorkspaceMcpTrustedSync({
        spiritDataDir: dataDir,
        workspaceRoot: currentLink,
        rawText: identicalRaw,
      }),
      false,
    );
  } finally {
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(root, { recursive: true, force: true });
  }
});
