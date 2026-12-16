import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { throwUnknownToolError, unknownToolErrorMessage } from "./unknown-tool-error.js";

describe("unknownToolErrorMessage", () => {
  test("defaults available label to tools and deduplicates/sorts names", () => {
    assert.equal(
      unknownToolErrorMessage("  missing_tool ", ["read_file", "execute", "read_file", " "]),
      "Unknown tool: missing_tool. Available tools: execute, read_file",
    );
  });

  test("formats custom availableLabel when provided", () => {
    assert.equal(
      unknownToolErrorMessage("totally_unknown", ["execute"], { availableLabel: "direct tools" }),
      "Unknown tool: totally_unknown. Available direct tools: execute",
    );
  });

  test("falls back to tools when availableLabel is blank", () => {
    assert.equal(
      unknownToolErrorMessage("totally_unknown", ["execute"], { availableLabel: "   " }),
      "Unknown tool: totally_unknown. Available tools: execute",
    );
  });

  test("omits available list when no names are provided", () => {
    assert.equal(
      unknownToolErrorMessage("missing", [], { availableLabel: "direct tools" }),
      "Unknown tool: missing",
    );
  });

  test("throwUnknownToolError forwards options", () => {
    assert.throws(
      () => throwUnknownToolError("missing", ["execute"], { availableLabel: "direct tools" }),
      /^Error: Unknown tool: missing\. Available direct tools: execute$/u,
    );
  });
});
