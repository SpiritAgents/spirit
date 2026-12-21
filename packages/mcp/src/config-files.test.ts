import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  addMcpServer,
  deleteMcpServer,
  loadMcpConfigFileAt,
  setMcpServerEnabled,
} from "./config-files.js";
import { mcpUserConfigPath } from "@spiritagent/config/data-paths";

test("MCP file mutations share add toggle and delete semantics", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-mcp-files-"));
  const workspaceRoot = path.join(spiritDataDir, "workspace");
  try {
    await addMcpServer({
      scope: "user",
      spiritDataDir,
      workspaceRoot,
      name: "fixture",
      config: { transport: { type: "stdio", command: "fixture-command" } },
    });
    await setMcpServerEnabled({
      scope: "user",
      spiritDataDir,
      workspaceRoot,
      name: "fixture",
      enabled: false,
    });
    assert.equal(
      loadMcpConfigFileAt(mcpUserConfigPath(spiritDataDir)).servers["fixture"]?.enabled,
      false,
    );
    await deleteMcpServer({
      scope: "user",
      spiritDataDir,
      workspaceRoot,
      name: "fixture",
    });
    assert.deepEqual(loadMcpConfigFileAt(mcpUserConfigPath(spiritDataDir)), { servers: {} });
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("concurrent MCP file mutations in one process do not lose updates", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-mcp-files-concurrent-"));
  const workspaceRoot = path.join(spiritDataDir, "workspace");
  const names = Array.from({ length: 8 }, (_, index) => `fixture-${index}`);
  try {
    await Promise.all(
      names.map((name) =>
        addMcpServer({
          scope: "user",
          spiritDataDir,
          workspaceRoot,
          name,
          config: { transport: { type: "stdio", command: "fixture-command" } },
        }),
      ),
    );
    assert.deepEqual(
      Object.keys(loadMcpConfigFileAt(mcpUserConfigPath(spiritDataDir)).servers).sort(),
      names,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("loadMcpConfigFileAt treats ENOTDIR ancestor files as empty config", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-mcp-files-enotdir-"));
  try {
    const fileInsteadOfDir = path.join(root, ".spirit");
    await writeFile(fileInsteadOfDir, "not a directory", "utf8");
    assert.deepEqual(loadMcpConfigFileAt(path.join(fileInsteadOfDir, "mcp.json")), {
      servers: {},
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
