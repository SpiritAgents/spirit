import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mcpUserConfigPath, mcpWorkspaceConfigPath } from "@spiritagent/config/data-paths";
import { loadMcpConfigFileAt } from "@spiritagent/mcp/config-files";

import {
  addDesktopMcpServer,
  buildMcpServerConfigFromRequest,
  deleteDesktopMcpServer,
  emptyMcpStatusSnapshot,
  listDesktopMcpServersFromDisk,
} from "./service-mcp.js";
import { runWithSpiritDataDir } from "./storage.js";

async function withTempDirs(
  work: (dirs: { dataDir: string; workspaceRoot: string }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-service-mcp-"));
  const dataDir = path.join(root, "data");
  const workspaceRoot = path.join(root, "workspace");
  await mkdir(dataDir, { recursive: true });
  await mkdir(workspaceRoot, { recursive: true });
  try {
    await work({ dataDir, workspaceRoot });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("service-mcp", () => {
  it("builds stdio and http MCP server configs while preserving Windows backslashes", () => {
    const stdio = buildMcpServerConfigFromRequest({
      name: "local-tools",
      scope: "workspace",
      transportType: "stdio",
      endpoint: String.raw`"C:\Program Files\node\node.exe" "C:\my tools\server.js" --flag`,
      metadata: "API_MODE=local;DEBUG=1",
      capabilities: { tools: true, prompts: false, resources: true },
    });
    expect(stdio.transport).toEqual({
      type: "stdio",
      command: String.raw`C:\Program Files\node\node.exe`,
      args: [String.raw`C:\my tools\server.js`, "--flag"],
      env: { API_MODE: "local", DEBUG: "1" },
      timeoutMs: 20_000,
    });

    const http = buildMcpServerConfigFromRequest({
      name: "remote-tools",
      scope: "user",
      transportType: "http",
      endpoint: "http://127.0.0.1:4100/mcp",
      metadata: "Authorization: Bearer token-123",
      capabilities: { tools: true, prompts: true, resources: false },
    });
    expect(http.transport).toEqual({
      type: "http",
      url: "http://127.0.0.1:4100/mcp",
      headers: { Authorization: "Bearer token-123" },
      timeoutMs: 20_000,
    });

    expect(() =>
      buildMcpServerConfigFromRequest({
        name: "bad-quote",
        scope: "workspace",
        transportType: "stdio",
        endpoint: 'node "unterminated',
      }),
    ).toThrow();
  });

  it("delegates add, list, and delete CRUD to @spiritagent/mcp/config-files", async () => {
    await withTempDirs(async ({ dataDir, workspaceRoot }) => {
      await runWithSpiritDataDir(dataDir, async () => {
        expect(listDesktopMcpServersFromDisk(workspaceRoot, "project")).toEqual([]);

        await addDesktopMcpServer({
          workspaceRoot,
          workspaceBinding: "project",
          request: {
            name: "user-srv",
            scope: "user",
            transportType: "stdio",
            endpoint: "node user-server.js",
          },
        });

        await addDesktopMcpServer({
          workspaceRoot,
          workspaceBinding: "project",
          request: {
            name: "ws-srv",
            scope: "workspace",
            transportType: "http",
            endpoint: "http://127.0.0.1:4200/mcp",
          },
        });

        expect(listDesktopMcpServersFromDisk(workspaceRoot, "project")).toEqual([
          { name: "user-srv", enabled: true, scope: "user" },
          { name: "ws-srv", enabled: true, scope: "workspace" },
        ]);
        expect(listDesktopMcpServersFromDisk(workspaceRoot, "none")).toEqual([
          { name: "user-srv", enabled: true, scope: "user" },
        ]);

        // Verify persisted files are readable via @spiritagent/mcp/config-files directly.
        const userDoc = loadMcpConfigFileAt(mcpUserConfigPath(dataDir));
        const wsDoc = loadMcpConfigFileAt(mcpWorkspaceConfigPath(workspaceRoot));
        expect(Object.keys(userDoc.servers)).toEqual(["user-srv"]);
        expect(Object.keys(wsDoc.servers)).toEqual(["ws-srv"]);

        // Duplicate name across scopes is rejected.
        await expect(
          addDesktopMcpServer({
            workspaceRoot,
            workspaceBinding: "project",
            request: {
              name: "user-srv",
              scope: "workspace",
              transportType: "stdio",
              endpoint: "node dup.js",
            },
          }),
        ).rejects.toThrow();

        // Workspace scope is rejected when workspace binding is disabled.
        await expect(
          addDesktopMcpServer({
            workspaceRoot,
            workspaceBinding: "none",
            request: {
              name: "another-ws",
              scope: "workspace",
              transportType: "stdio",
              endpoint: "node ws.js",
            },
          }),
        ).rejects.toThrow(/workspace binding/i);

        await deleteDesktopMcpServer({
          workspaceRoot,
          request: { name: "ws-srv", scope: "workspace" },
        });
        expect(listDesktopMcpServersFromDisk(workspaceRoot, "project")).toEqual([
          { name: "user-srv", enabled: true, scope: "user" },
        ]);
      });
    });
  });

  it("throws instead of silently returning [] when an MCP config file is malformed", async () => {
    await withTempDirs(async ({ dataDir, workspaceRoot }) => {
      const userPath = mcpUserConfigPath(dataDir);
      await mkdir(path.dirname(userPath), { recursive: true });
      await writeFile(userPath, "{ not valid json", "utf8");

      runWithSpiritDataDir(dataDir, () => {
        expect(() => listDesktopMcpServersFromDisk(workspaceRoot, "project")).toThrow();
        expect(() => listDesktopMcpServersFromDisk(workspaceRoot, "none")).toThrow();
      });

      await writeFile(userPath, JSON.stringify({ servers: {} }), "utf8");
      const workspacePath = mcpWorkspaceConfigPath(workspaceRoot);
      await mkdir(path.dirname(workspacePath), { recursive: true });
      await writeFile(workspacePath, JSON.stringify({ servers: "wrong-shape" }), "utf8");

      runWithSpiritDataDir(dataDir, () => {
        expect(() => listDesktopMcpServersFromDisk(workspaceRoot, "project")).toThrow();
        // When workspace binding is "none", only the valid user config is read.
        expect(listDesktopMcpServersFromDisk(workspaceRoot, "none")).toEqual([]);
      });
    });
  });

  it("returns an idle empty status snapshot", () => {
    expect(emptyMcpStatusSnapshot()).toEqual({
      revision: 0,
      state: "idle",
      configuredServers: 0,
      loadedServers: 0,
      cachedTools: 0,
    });
  });
});
