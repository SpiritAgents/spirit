import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveMcpLogger } from "./logger.js";
import {
  parseWindowsRegistryEnvironment,
  resolveRuntimeTransportConfig,
  resolveStdioArgsAgainstCwd,
  resolveStdioCwd,
} from "./runtime-env.js";

describe("runtime-env", () => {
  it("parses reg query output lines with REG_* types and preserves spaces in values", () => {
    const sample = [
      "HKEY_CURRENT_USER\\Environment",
      "    PATH    REG_EXPAND_SZ    C:\\Program Files\\Node;C:\\Tools",
      "    EMPTY_LINE_BELOW",
      "    API_TOKEN    REG_SZ    token-123  with-gap",
      "    IGNORED    NOT_REG    value",
    ].join("\r\n");

    expect(parseWindowsRegistryEnvironment(sample)).toEqual({
      PATH: "C:\\Program Files\\Node;C:\\Tools",
      API_TOKEN: "token-123  with-gap",
    });
  });

  it("resolves relative stdio cwd and existing relative script args against cwd", async () => {
    const root = mkdtempSync(join(tmpdir(), "spirit-mcp-runtime-env-"));
    try {
      const scriptPath = join(root, "server.mjs");
      writeFileSync(scriptPath, "// fixture\n", "utf8");

      assert.equal(resolveStdioCwd(root, "sub/dir"), join(root, "sub/dir"));
      assert.equal(resolveStdioCwd(root, root), root);

      const resolvedArgs = await resolveStdioArgsAgainstCwd(
        ["--flag", "server.mjs", "missing.mjs", scriptPath],
        root,
      );
      expect(resolvedArgs).toEqual(["--flag", scriptPath, "missing.mjs", scriptPath]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("logs a warning through the injected logger when requested stdio cwd does not exist", async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), "spirit-mcp-runtime-cwd-"));
    const warnings: Array<{ message: string; data?: Record<string, unknown> }> = [];
    try {
      const missingCwd = join(workspaceRoot, "does-not-exist");
      const transport = await resolveRuntimeTransportConfig(
        {
          type: "stdio",
          command: process.execPath,
          args: [],
          env: {},
          stderr: "pipe",
          cwd: missingCwd,
        },
        workspaceRoot,
        new Map(),
        resolveMcpLogger({
          warn(message, data) {
            warnings.push({ message, ...(data ? { data } : {}) });
          },
        }),
      );

      assert.equal(transport.type, "stdio");
      assert.equal(transport.cwd, workspaceRoot);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0]?.message, "[mcp-service] stdio.cwd.missing");
      expect(warnings[0]?.data).toEqual({
        requested: missingCwd,
        used: workspaceRoot,
      });
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});
