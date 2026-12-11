import { describe, expect, it } from "vitest";

import {
  formatChipWireBlock,
  formatLineRange,
  resolveDesktopAgentMode,
  scanChipWireBlocks,
  scanSessionReferenceWireBlocks,
  sessionReferenceContextText,
  splitInfoPayloadAndLineRange,
} from "./composer.js";

describe("resolveDesktopAgentMode", () => {
  it("accepts all supported agent modes", () => {
    expect(resolveDesktopAgentMode({ agentMode: "agent" })).toBe("agent");
    expect(resolveDesktopAgentMode({ agentMode: "plan" })).toBe("plan");
    expect(resolveDesktopAgentMode({ agentMode: "ask" })).toBe("ask");
    expect(resolveDesktopAgentMode({ agentMode: "debug" })).toBe("debug");
  });

  it("defaults to agent for missing or unknown values", () => {
    expect(resolveDesktopAgentMode()).toBe("agent");
    expect(resolveDesktopAgentMode({})).toBe("agent");
    expect(resolveDesktopAgentMode({ agentMode: undefined })).toBe("agent");
    expect(resolveDesktopAgentMode({ agentMode: "" })).toBe("agent");
    expect(resolveDesktopAgentMode({ agentMode: "legacy" })).toBe("agent");
  });
});

describe("chip wire block helpers", () => {
  it("formats and scans basic and empty wire blocks", () => {
    const first = formatChipWireBlock("file:src/index.ts:10-20", "const a = 1;");
    const second = formatChipWireBlock("skill:review");
    const combined = `Before\n${first}\nMiddle\n${second}\nAfter`;

    const blocks = scanChipWireBlocks(combined);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      infoLine: "file:src/index.ts:10-20",
      body: "const a = 1;",
    });
    expect(blocks[1]).toMatchObject({
      infoLine: "skill:review",
      body: "",
    });
  });

  it("escalates opener and closer fence length when body contains triple backticks", () => {
    const body = "```ts\nconst x = 42;\n```";
    const wire = formatChipWireBlock("file:docs/example.md", body);
    expect(wire.startsWith("````file:docs/example.md\n")).toBe(true);
    expect(wire.endsWith("\n````")).toBe(true);

    const blocks = scanChipWireBlocks(wire);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.infoLine).toBe("file:docs/example.md");
    expect(blocks[0]?.body).toBe(body);
  });

  it("ignores blocks with empty info lines or missing closing fences", () => {
    const content = [
      "```",
      "plain code fence",
      "```",
      "```file:closed.ts",
      "ok",
      "```",
      "```file:unclosed.ts",
      "line 1",
    ].join("\n");

    const blocks = scanChipWireBlocks(content);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.infoLine).toBe("file:closed.ts");
    expect(blocks[0]?.body).toBe("ok");
  });

  it("formats and splits line ranges from payloads", () => {
    expect(formatLineRange(0, 0)).toBe("");
    expect(formatLineRange(5, 0)).toBe("");
    expect(formatLineRange(7, 7)).toBe(":7");
    expect(formatLineRange(7, 15)).toBe(":7-15");

    expect(splitInfoPayloadAndLineRange("src/app.ts")).toEqual({
      payload: "src/app.ts",
      lineStart: 0,
      lineEnd: 0,
    });
    expect(splitInfoPayloadAndLineRange("C:/repo/src/app.ts:12")).toEqual({
      payload: "C:/repo/src/app.ts",
      lineStart: 12,
      lineEnd: 12,
    });
    expect(splitInfoPayloadAndLineRange("C:/repo/src/app.ts:12-34")).toEqual({
      payload: "C:/repo/src/app.ts",
      lineStart: 12,
      lineEnd: 34,
    });
    expect(splitInfoPayloadAndLineRange(":12-34")).toBeNull();
  });
});

describe("session reference wire blocks", () => {
  it("round-trips path, title, content, and optional sessionId", () => {
    const wire = sessionReferenceContextText(
      "sessions\\2026\\abc.json",
      "Refactor host layers",
      "Summary:\n```md\nnotes\n```",
      "sess-123",
    );

    const blocks = scanSessionReferenceWireBlocks(wire);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      path: "sessions/2026/abc.json",
      title: "Refactor host layers",
      content: "Summary:\n```md\nnotes\n```",
      sessionId: "sess-123",
    });
  });

  it("handles missing title/sessionId and ignores non-session or empty-path blocks", () => {
    const text = [
      formatChipWireBlock("file:src/a.ts", "code"),
      formatChipWireBlock("session:\tMissing path", "ignored"),
      sessionReferenceContextText("sessions/s1.json", "", "transcript"),
    ].join("\n");

    const blocks = scanSessionReferenceWireBlocks(text);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      index: text.lastIndexOf("```session:"),
      length: blocks[0]!.length,
      path: "sessions/s1.json",
      title: "",
      content: "transcript",
    });
  });
});
