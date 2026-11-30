import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

import { McpAppToolApprovalRequiredError } from "./errors.js";
import { McpService } from "./service.js";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "test-fixtures");

function createTitledService(): McpService {
  const fixture = path.join(fixturesDir, "titles-test-server.mjs");
  return new McpService(fixturesDir, false, {
    extraConfigs: () => ({
      servers: {
        notes: { transport: { type: "stdio", command: process.execPath, args: [fixture] } },
      },
    }),
  });
}

test("McpService cached inspection reports the advertised server title", async () => {
  const service = createTitledService();
  try {
    await service.ensureToolingCache();
    const inspection = (await service.inspectServer("notes")) as Record<string, unknown>;
    assert.equal(inspection.name, "notes");
    assert.equal(inspection.serverTitle, "Titled Server");
  } finally {
    await service.dispose();
  }
});

test("McpService app tool approval errors carry advertised display titles", async () => {
  const service = createTitledService();
  try {
    await assert.rejects(
      () => service.callAppTool("notes", "create_note", {}),
      (error: unknown) =>
        error instanceof McpAppToolApprovalRequiredError &&
        error.server === "notes" &&
        error.toolName === "create_note" &&
        error.serverTitle === "Titled Server" &&
        error.toolTitle === "Create Note",
    );
    await assert.rejects(
      () => service.callAppTool("notes", "plain_tool", {}),
      (error: unknown) =>
        error instanceof McpAppToolApprovalRequiredError &&
        error.serverTitle === "Titled Server" &&
        error.toolTitle === undefined,
    );
  } finally {
    await service.dispose();
  }
});
