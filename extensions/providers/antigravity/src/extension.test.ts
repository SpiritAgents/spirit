import { describe, expect, it } from "vitest";
import { models } from "./catalog.js";
import { describeTool, normalizeEvent } from "./tools.js";
import { signInLink } from "./authorization.js";
import path from "node:path";

describe("Antigravity", () => {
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
      describeTool({ ...call, rawInput: { CommandLine: "actual", BypassSandbox: true } }, ".")
        .operation,
    ).toMatchObject({ kind: "shell", command: "actual", unsandboxed: true });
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
