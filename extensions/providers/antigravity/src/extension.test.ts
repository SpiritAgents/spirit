import { describe, expect, it } from "vitest";
import { models, requireSystemPrompt } from "./catalog.js";
import { bindMcp, describeTool, normalizeEvent } from "./tools.js";
import { signInLink } from "./authorization.js";
import path from "node:path";

describe("Antigravity", () => {
  it("requires an explicit system append capability before connecting", () => {
    expect(() => requireSystemPrompt({})).toThrow(/Antigravity CLI/);
    expect(() =>
      requireSystemPrompt({ _meta: { antigravity: { systemPrompt: { append: false } } } }),
    ).toThrow();
    requireSystemPrompt({ _meta: { antigravity: { systemPrompt: { append: true } } } });
  });

  it("only forwards calls to this turn's private gateway", () => {
    const endpoint = { name: "workspace", url: "http://127.0.0.1:1234", headers: {} };
    const a = bindMcp([endpoint]),
      b = bindMcp([endpoint]);
    function tool(server: string, extra = {}) {
      const input = { ServerName: server, ToolName: "inspect", Arguments: {}, ...extra };
      return {
        id: "id",
        input,
        ...a.describe({ toolCallId: "id", kind: "execute", rawInput: input }, "."),
      };
    }
    const current = tool(a.mcpServers[0]!.name);
    expect(current.operation).toMatchObject({ mcp: { server: "workspace", tool: "inspect" } });
    expect(a.forwarded(current)).toBe(true);
    expect(b.forwarded(current)).toBe(false);
    expect(a.forwarded(tool("workspace"))).toBe(false);
    expect(a.forwarded(tool(a.mcpServers[0]!.name, { CommandLine: "other" }))).toBe(false);
  });

  it("distinguishes MCP from shell, uses the structured command and preserves a sandbox bypass", () => {
    const call = { toolCallId: "tool", kind: "execute" as const, title: "safe text" };
    expect(
      describeTool(
        { ...call, rawInput: { ToolName: "shell", ServerName: "one", CommandLine: "other" } },
        ".",
      ).operation,
    ).toMatchObject({ kind: "external", mcp: { server: "one", tool: "shell" } });
    expect(describeTool(call, ".").operation.kind).toBe("external");
    expect(
      describeTool(
        {
          ...call,
          rawInput: {
            CommandLine: "actual",
            BypassSandbox: true,
            toolSummary: "Run verification",
          },
        },
        ".",
      ).operation,
    ).toMatchObject({
      kind: "shell",
      command: "actual",
      reason: "Run verification",
      unsandboxed: true,
    });
  });
  it("uses the ACP diff and verifies the edited target", () => {
    const file = path.resolve("sample");
    const call = {
      toolCallId: "tool",
      kind: "edit" as const,
      rawInput: { Path: file },
      content: [{ type: "diff" as const, path: file, oldText: "before", newText: "after" }],
    };
    expect(describeTool(call, ".").operation).toEqual({
      kind: "edit_file",
      path: file,
      original: "before",
      modified: "after",
    });
    expect(describeTool({ ...call, locations: [{ path: "other" }] }, ".").operation.kind).toBe(
      "external",
    );
  });
  it("maps single-file multi-hunk edit_file calls consistently across start, permission, and completion", () => {
    const file = path.resolve("multi.ts");
    const rawInput = {
      Path: file,
      Edits: [
        { Target: "alpha", Replacement: "ALPHA" },
        { Target: "delta", Replacement: "DELTA" },
      ],
    };
    const startOp = describeTool(
      { toolCallId: "multi", kind: "edit", locations: [{ path: file }], rawInput },
      ".",
    ).operation;
    const permOp = describeTool(
      {
        toolCallId: "multi",
        kind: "edit",
        locations: [{ path: file }],
        rawInput,
        content: [
          { type: "diff", path: file, oldText: "alpha", newText: "ALPHA" },
          { type: "diff", path: file, oldText: "delta", newText: "DELTA" },
        ],
      },
      ".",
    ).operation;
    expect(startOp).toEqual({
      kind: "edit_file",
      path: file,
      edits: [
        { original: "alpha", modified: "ALPHA" },
        { original: "delta", modified: "DELTA" },
      ],
    });
    expect(permOp).toEqual(startOp);
    expect(
      describeTool(
        {
          toolCallId: "multi",
          kind: "edit",
          locations: [{ path: file }],
          rawInput,
          content: [{ type: "diff", path: file, oldText: "alpha\ndelta", newText: "ALPHA\nDELTA" }],
        },
        ".",
      ).operation,
    ).toEqual({
      kind: "edit_file",
      path: file,
      original: "alpha\ndelta",
      modified: "ALPHA\nDELTA",
    });
    // Malformed Edits entries must not produce a partial hunk preview.
    expect(
      describeTool(
        {
          toolCallId: "partial-edits",
          kind: "edit",
          rawInput: {
            Path: file,
            Edits: [{ Target: "alpha", Replacement: "ALPHA" }, { Target: 42 }],
          },
        },
        ".",
      ).operation,
    ).toEqual({ kind: "edit_file", path: file });
    // Diffs touching different files must stay external.
    expect(
      describeTool(
        {
          toolCallId: "multi-file",
          kind: "edit",
          rawInput,
          content: [
            { type: "diff", path: file, oldText: "alpha", newText: "ALPHA" },
            { type: "diff", path: path.resolve("other.ts"), oldText: "x", newText: "y" },
          ],
        },
        ".",
      ).operation.kind,
    ).toBe("external");
  });
  it("keeps directory searches outside ordinary path grants", () => {
    const call = { toolCallId: "tool", rawInput: { DirectoryPath: ".", Query: "text" } };
    expect(describeTool({ ...call, kind: "search" }, ".").operation.kind).toBe("external");
    expect(describeTool({ ...call, kind: "read" }, ".").operation.kind).toBe("ls");
  });
  it("maps inclusive line bounds on read_file to offset and limit", () => {
    const file = path.resolve("sample.ts");
    expect(
      describeTool(
        {
          toolCallId: "read-1",
          kind: "read",
          rawInput: { Path: file, StartLine: 10, EndLine: 25 },
        },
        ".",
      ).operation,
    ).toEqual({ kind: "read_file", path: file, offset: 10, limit: 16 });
    expect(
      describeTool(
        {
          toolCallId: "read-2",
          kind: "read",
          rawInput: { Path: file, StartLine: 5 },
        },
        ".",
      ).operation,
    ).toEqual({ kind: "read_file", path: file, offset: 5 });
  });
  it("distinguishes new files from empty files and preserves both sides of a deletion", () => {
    const file = path.resolve("sample");
    const diff = { type: "diff" as const, path: file, newText: "created" };
    const call = { toolCallId: "tool", kind: "edit" as const, content: [diff] };
    expect(describeTool(call, ".").operation).toEqual({
      kind: "create_file",
      path: file,
      original: "",
      modified: "created",
    });
    expect(describeTool({ ...call, content: [{ ...diff, oldText: "" }] }, ".").operation.kind).toBe(
      "edit_file",
    );
    expect(
      describeTool(
        { ...call, kind: "delete", content: [{ ...diff, oldText: "removed", newText: "" }] },
        ".",
      ).operation,
    ).toEqual({ kind: "delete_file", path: file, original: "removed", modified: "" });
  });
  it("derives distinct effort choices without treating a different model with a shared prefix as an effort", () => {
    const session = {
      sessionId: "session",
      resumed: false,
      capabilities: {},
      configOptions: [
        {
          type: "select" as const,
          category: "model",
          name: "Model",
          id: "model",
          currentValue: "base",
          options: ["base", "base-plus", "single"].map((value) => ({ value, name: value })),
        },
      ],
      models: {
        availableModels: [
          { modelId: "base-plus-high" },
          { modelId: "base-plus-next-low" },
          { modelId: "single" },
        ],
      },
    };
    expect(models(session).map((m) => m.effort?.values)).toEqual([undefined, ["high"], undefined]);
  });
  it("never opens a sign-in URL from an arbitrary origin or credentials-bearing authority", () => {
    const query = "/auth?client_id=test&redirect_uri=test";
    expect(signInLink("https://accounts.google.com.example.org" + query)).toBeUndefined();
    expect(signInLink("https://foo@accounts.google.com" + query)).toBeUndefined();
    expect(signInLink("link: https://accounts.google.com" + query)).toBe(
      "https://accounts.google.com" + query,
    );
  });
});

it("reports a failed native command even when the transport completed successfully", () => {
  const tool = {
    id: "one",
    name: "shell",
    operation: { kind: "shell" as const, command: "node check.mjs", cwd: "." },
  };
  expect(
    normalizeEvent({
      type: "tool",
      phase: "done",
      tool,
      output: { exit_code: 2, output: "details" },
    }),
  ).toMatchObject({ phase: "error", output: { exitCode: 2, output: "details" } });
});
