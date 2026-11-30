import assert from "node:assert/strict";
import { test } from "vitest";

import { DesktopToolExecutor } from "../../../../packages/sessions/dist/host/tool-executor.js";

function functionToolNames(definitions) {
  return Array.isArray(definitions)
    ? definitions.flatMap((entry) => {
        if (!entry || typeof entry !== "object") {
          return [];
        }
        const tool = entry.function;
        return tool && typeof tool === "object" && typeof tool.name === "string" ? [tool.name] : [];
      })
    : [];
}

test("desktop todo tools are declared on the main agent executor only when enabled", () => {
  const names = functionToolNames(
    new DesktopToolExecutor(process.cwd(), { todoToolsEnabled: true }).toolDefinitionsJson(),
  );
  assert.ok(names.includes("todo_write"));
  assert.ok(names.includes("todo_list"));
  assert.equal(names.filter((name) => name.startsWith("todo_")).length, 2);

  const without = functionToolNames(
    new DesktopToolExecutor(process.cwd(), {}).toolDefinitionsJson(),
  );
  assert.equal(without.filter((name) => name.startsWith("todo_")).length, 0);
});
