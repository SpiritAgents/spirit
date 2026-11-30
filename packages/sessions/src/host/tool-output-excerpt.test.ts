import assert from "node:assert/strict";
import { describe, it } from "vitest";

import type { ToolBlockSnapshot } from "@spiritagent/api";
import { parseShellToolResult } from "@spiritagent/agent-core/shell-tool-result";

import { normalizeToolBlockSnapshot } from "./message-ordering.js";
import { boundToolOutputExcerpt, MAX_TOOL_OUTPUT_EXCERPT_BYTES } from "./tool-output-excerpt.js";

const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

describe("boundToolOutputExcerpt", () => {
  it("returns output within the bound unchanged", () => {
    const text = `${"line\n".repeat(2_000)}TAIL`;
    assert.equal(boundToolOutputExcerpt(text), text);
  });

  it("keeps the head and tail of a multi-megabyte output and reports the omitted size", () => {
    const text = `HEAD_MARKER\n${"match\n".repeat(1_000_000)}TAIL_MARKER`;
    const bounded = boundToolOutputExcerpt(text);

    assert.ok(bytes(bounded) <= MAX_TOOL_OUTPUT_EXCERPT_BYTES);
    assert.ok(bounded.startsWith("HEAD_MARKER\n"));
    assert.ok(bounded.endsWith("TAIL_MARKER"));
    const omitted = /\[… (\d+) bytes omitted …\]/u.exec(bounded);
    assert.ok(omitted);
    assert.ok(Number(omitted[1]) > bytes(text) - MAX_TOOL_OUTPUT_EXCERPT_BYTES);
  });

  it("is idempotent", () => {
    const bounded = boundToolOutputExcerpt("x".repeat(500_000));
    assert.equal(boundToolOutputExcerpt(bounded), bounded);
  });

  it("does not split multi-byte characters", () => {
    const bounded = boundToolOutputExcerpt("汉字".repeat(100_000));
    assert.ok(bytes(bounded) <= MAX_TOOL_OUTPUT_EXCERPT_BYTES);
    assert.equal(bounded.includes("\uFFFD"), false);
  });

  it("keeps a single marker while streamed output keeps growing", () => {
    let excerpt = "";
    for (let index = 0; index < 400; index += 1) {
      excerpt = boundToolOutputExcerpt(`${excerpt}${`chunk-${index}\n`.repeat(100)}`);
    }

    assert.ok(bytes(excerpt) <= MAX_TOOL_OUTPUT_EXCERPT_BYTES);
    assert.equal(excerpt.match(/bytes omitted/gu)?.length, 1);
    assert.ok(excerpt.startsWith("chunk-0\n"));
    assert.ok(excerpt.endsWith("chunk-399\n"));
  });

  it("keeps an oversized shell result parseable and marks it truncated", () => {
    const shell = JSON.stringify({
      terminal: "POSIX shell (zsh)",
      workspace: "/workspace",
      command: "build",
      exitCode: 1,
      output: `first line\n${'"quoted"\n'.repeat(200_000)}last line`,
    });
    const bounded = boundToolOutputExcerpt(shell);

    assert.ok(bytes(bounded) <= MAX_TOOL_OUTPUT_EXCERPT_BYTES);
    const parsed = parseShellToolResult(bounded);
    assert.ok(parsed);
    assert.equal(parsed.exitCode, 1);
    assert.equal(parsed.command, "build");
    assert.equal(parsed.truncated, true);
    assert.ok(parsed.output.startsWith("first line\n"));
    assert.ok(parsed.output.endsWith("last line"));
  });
});

describe("normalizeToolBlockSnapshot output bound", () => {
  it("bounds an oversized outputExcerpt", () => {
    const tool: ToolBlockSnapshot = {
      toolCallId: "call_grep",
      toolName: "grep",
      phase: "succeeded",
      headline: "Searched",
      detailLines: [],
      outputExcerpt: "match\n".repeat(1_000_000),
    };
    const normalized = normalizeToolBlockSnapshot(tool);
    assert.ok(normalized?.outputExcerpt);
    assert.ok(bytes(normalized.outputExcerpt) <= MAX_TOOL_OUTPUT_EXCERPT_BYTES);
  });
});
