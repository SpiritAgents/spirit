import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createHostMcpService, createMcpConfigSource } from "./mcp-config-source.js";
import { WorkspaceMcpServiceCache } from "./workspace-service-cache.js";
import { applyWorkspaceMcpTrustDecision, computeWorkspaceMcpContentHash } from "./trust.js";
import { mcpUserConfigPath, mcpWorkspaceConfigPath } from "@spiritagent/config/data-paths";
import { clearWorkspaceCapabilityTrustSessionForTests } from "@spiritagent/config/workspace-trust";

test("MCP reads the injected daemon root and gates workspace configuration behind trust", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const root = await mkdtemp(path.join(tmpdir(), "product-mcp-"));
  try {
    const userRoot = path.join(root, "daemon-user");
    const secondRoot = path.join(root, "other-user");
    const workspaceRoot = path.join(root, "workspace");
    const workspaceFile = mcpWorkspaceConfigPath(workspaceRoot);
    await mkdir(userRoot, { recursive: true });
    await mkdir(path.dirname(workspaceFile), { recursive: true });
    await writeFile(
      mcpUserConfigPath(userRoot),
      JSON.stringify({
        servers: { shared: { transport: { type: "stdio", command: "user-command" } } },
      }),
    );
    const workspaceRaw = JSON.stringify({
      servers: { shared: { transport: { type: "stdio", command: "workspace-command" } } },
    });
    await writeFile(workspaceFile, workspaceRaw);
    const source = createMcpConfigSource(userRoot, workspaceRoot);
    assert.notEqual(source.scopeKey, createMcpConfigSource(secondRoot, workspaceRoot).scopeKey);
    assert.deepEqual(source.read(false).workspace, { servers: {} });

    // Before workspace trust is granted, workspace MCP servers stay excluded (fail-closed).
    assert.deepEqual(source.read(true).workspace, { servers: {} });
    const untrustedService = createHostMcpService(workspaceRoot, userRoot);
    expect(await untrustedService.listServers()).toMatchObject([
      { scope: "user", transport: { command: "user-command" } },
    ]);

    // Once workspace trust is granted for the exact content hash, workspace servers load.
    await applyWorkspaceMcpTrustDecision({
      spiritDataDir: userRoot,
      workspaceRoot,
      contentHash: computeWorkspaceMcpContentHash(workspaceRaw),
      decision: "alwaysTrust",
    });
    const service = createHostMcpService(workspaceRoot, userRoot);
    const servers = await service.listServers();
    assert.equal(servers.length, 1);
    expect(servers).toMatchObject([
      { scope: "workspace", transport: { command: "workspace-command" } },
    ]);
    const userOnly = createHostMcpService(workspaceRoot, userRoot, false);
    const userServers = await userOnly.listServers();
    expect(userServers).toMatchObject([{ scope: "user", transport: { command: "user-command" } }]);
    await writeFile(workspaceFile, "{invalid");
    assert.doesNotThrow(() => source.read(false));
    assert.throws(() => source.read(true), /Failed to parse MCP config/);
    assert.deepEqual(createMcpConfigSource(secondRoot, workspaceRoot).read(false), {
      user: { servers: {} },
      workspace: { servers: {} },
    });
  } finally {
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(root, { recursive: true, force: true });
  }
});

test("WorkspaceMcpServiceCache.refreshAllConfigs skips forced background refresh when resolved config is unchanged", async () => {
  const http = await import("node:http");
  const root = await mkdtemp(path.join(tmpdir(), "product-mcp-registry-"));
  let listToolsCalls = 0;

  const server = http.createServer(async (req, res) => {
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "GET") {
      res.writeHead(405);
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      id?: number | string;
      method?: string;
    };
    if (msg.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }
    if (msg.method === "initialize") {
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "sess-reg" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "reg-test", version: "1.0.0" },
          },
        }),
      );
      return;
    }
    if (msg.method === "tools/list") {
      listToolsCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "sess-reg" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            tools: [{ name: "ping", description: "Ping", inputSchema: { type: "object" } }],
          },
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const serviceCache = new WorkspaceMcpServiceCache(path.join(root, "data"), () => ({
    servers: {
      reg_test: {
        transport: { type: "http", url: `http://127.0.0.1:${address.port}/mcp` },
      },
    },
  }));

  try {
    const workspaceRoot = path.join(root, "workspace");
    await mkdir(workspaceRoot, { recursive: true });
    const service = serviceCache.forWorkspace(workspaceRoot, { enableMcpApps: true });
    await service.waitForInitialToolingCache(5_000);
    assert.equal(listToolsCalls, 1);

    // Unchanged extension/disk config must not trigger redundant server re-discovery.
    await serviceCache.refreshAllConfigs();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(listToolsCalls, 1);
  } finally {
    await serviceCache.disposeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("WorkspaceMcpServiceCache shares no-ws services across background sessions while isolating workspace grants", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const root = await mkdtemp(path.join(tmpdir(), "product-mcp-bg-cache-"));
  const dataDir = path.join(root, "data");
  const wsRoot = path.join(root, "workspace");
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(wsRoot, ".spirit"), { recursive: true });

  const wsRaw = JSON.stringify({
    servers: {
      ws_only: { transport: { type: "stdio", command: "node", args: ["-e", ""] } },
    },
  });
  await writeFile(mcpWorkspaceConfigPath(wsRoot), wsRaw, "utf8");
  const wsHash = computeWorkspaceMcpContentHash(wsRaw);

  const serviceCache = new WorkspaceMcpServiceCache(dataDir);
  try {
    // Background sessions with includeWorkspace: false safely share one no-ws service.
    const noWsA = serviceCache.forWorkspace(wsRoot, {
      includeWorkspace: false,
      trust: { sessionId: "bg-1", contentHash: () => wsHash },
    });
    const noWsB = serviceCache.forWorkspace(wsRoot, {
      includeWorkspace: false,
      trust: { sessionId: "bg-2", contentHash: () => undefined },
    });
    assert.equal(noWsA, noWsB);
    assert.deepEqual(await noWsA.listServers(), []);

    // Background sessions with includeWorkspace: true stay isolated from interactive and each other.
    let grantForBg1: string | undefined;
    const interactive = serviceCache.forWorkspace(wsRoot, { includeWorkspace: true });
    const bg1 = serviceCache.forWorkspace(wsRoot, {
      includeWorkspace: true,
      trust: { sessionId: "bg-1", contentHash: () => grantForBg1 },
    });
    assert.notEqual(bg1, interactive);
    assert.deepEqual(await bg1.listServers(), []);

    grantForBg1 = wsHash;
    assert.equal(
      (await bg1.listServers()).some((server) => server.name === "ws_only"),
      true,
    );
    assert.equal(
      (await interactive.listServers()).some((server) => server.name === "ws_only"),
      false,
    );
  } finally {
    await serviceCache.disposeAll();
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(root, { recursive: true, force: true });
  }
});
