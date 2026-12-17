import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mcpUserConfigPath, mcpWorkspaceConfigPath } from "@spiritagent/config/data-paths";

import {
  addDesktopMcpServer,
  buildMcpServerConfigFromRequest,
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
    expect(stdio.transport).toMatchObject({
      type: "stdio",
      command: String.raw`C:\Program Files\node\node.exe`,
      args: [String.raw`C:\my tools\server.js`, "--flag"],
      env: { API_MODE: "local", DEBUG: "1" },
    });

    const unc = buildMcpServerConfigFromRequest({
      name: "shared",
      scope: "workspace",
      transportType: "stdio",
      endpoint: String.raw`\\fileserver\share\mcp.exe C:\tools\config "say \"hi\""`,
    });
    expect(unc.transport).toMatchObject({
      command: String.raw`\\fileserver\share\mcp.exe`,
      args: [String.raw`C:\tools\config`, 'say "hi"'],
    });

    const http = buildMcpServerConfigFromRequest({
      name: "remote-tools",
      scope: "user",
      transportType: "http",
      endpoint: "http://127.0.0.1:4100/mcp",
      metadata: "Authorization: Bearer token-123",
      capabilities: { tools: true, prompts: true, resources: false },
    });
    expect(http.transport).toMatchObject({
      type: "http",
      url: "http://127.0.0.1:4100/mcp",
      headers: { Authorization: "Bearer token-123" },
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

  it("enforces workspace binding and unique server names across scopes", async () => {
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
        expect(listDesktopMcpServersFromDisk(workspaceRoot, "none")).toEqual([]);
      });
    });
  });
});
