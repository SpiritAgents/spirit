import assert from "node:assert/strict";
import { test } from "vitest";

import { allocateUniqueToolJsPath } from "./identifier.js";
import { buildDescribePayload, compileToolTypeScriptSignature } from "./schema-to-ts.js";
import type { CodeModeToolDescriptor } from "./types.js";

function descriptor(namespace: string, toolName: string): CodeModeToolDescriptor {
  const { jsPath, rawAlias } = allocateUniqueToolJsPath(namespace, toolName, new Set());
  return {
    namespace,
    toolName,
    canonicalName: `mcp:${namespace}/${toolName}`,
    jsPath,
    ...(rawAlias ? { rawAlias } : {}),
    description: "Inspect a workspace entry.",
    inputSchema: { type: "object" },
    lazy: true,
  };
}

test("batch descriptions retain query order, catalog order and exact aliases before namespaces", () => {
  const first = descriptor("files", "index.get-item");
  const second = descriptor("records", "index.get-item");
  const hiddenByExact = descriptor("files", "search");
  const exact = descriptor("records", "files");
  const nested = descriptor("project", "tabs.open");
  const sibling = descriptor("project", "tabs.close");
  const upper = descriptor("other", "read");
  const tools = [first, hiddenByExact, second, exact, nested, sibling, upper];
  const batch = buildDescribePayload(tools, [
    "files",
    "get-item",
    "tools.OTHER.READ",
    "records/index.get-item",
    nested.canonicalName,
    "project.tabs",
  ]);

  assert.equal(
    batch,
    [exact, first, second, upper, nested, sibling]
      .map((tool) => compileToolTypeScriptSignature(tool))
      .join("\n\n"),
  );
});
