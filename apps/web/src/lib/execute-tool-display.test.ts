import assert from "node:assert/strict";
import { describe, test } from "vitest";

import type { ToolBlockSnapshot } from "@/types";
import { formatExecuteToolSingleLinePreview, parseExecuteToolCode } from "./execute-tool-display";
import { getToolCallSummaryParts, toolHasExpandableContent } from "./tool-call-display";

function makeExecuteTool(overrides: Partial<ToolBlockSnapshot> = {}): ToolBlockSnapshot {
  return {
    toolCallId: "call_exec_1",
    toolName: "execute",
    phase: "succeeded",
    headline: "Executed",
    detailLines: [],
    argsExcerpt: JSON.stringify({
      code: "const x = await tools.read_file({ path: 'a.ts' });\nreturn x;",
    }),
    outputExcerpt: "hello",
    ...overrides,
  };
}

describe("execute tool display", () => {
  test("extracts full code and formats single-line JS preview", () => {
    const tool = makeExecuteTool();
    const code = parseExecuteToolCode(tool);
    assert.equal(code, "const x = await tools.read_file({ path: 'a.ts' });\nreturn x;");
    assert.equal(
      formatExecuteToolSingleLinePreview(code),
      "const x = await tools.read_file({ path: 'a.ts' }); return x;",
    );
  });

  test("extracts partial streaming code from argsExcerpt during preview phase", () => {
    const tool = makeExecuteTool({
      phase: "preview",
      argsExcerpt: '{"code":"const a = 1;\\nawait tools.glob',
    });
    assert.equal(parseExecuteToolCode(tool), "const a = 1;\nawait tools.glob");
  });

  test("resolves Executing / Executed / Execute headlines and task-notice expandability", () => {
    const running = getToolCallSummaryParts(makeExecuteTool({ phase: "running" }));
    assert.equal(running.headline, "Executing");
    assert.match(running.detail ?? "", /^const x = await tools\.read_file/);

    const succeeded = getToolCallSummaryParts(makeExecuteTool({ phase: "succeeded" }));
    assert.equal(succeeded.headline, "Executed");

    const failed = getToolCallSummaryParts(makeExecuteTool({ phase: "failed" }));
    assert.equal(failed.headline, "Execute");

    assert.equal(
      toolHasExpandableContent(
        makeExecuteTool({
          taskNotification: {
            eventId: "task_1:completed",
            origin: "background-task",
            restored: false,
          },
        }),
      ),
      true,
    );
  });
});
