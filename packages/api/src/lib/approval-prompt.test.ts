import { describe, expect, it } from "vitest";
import type { ToolApprovalPrompt } from "@spiritagent/agent-core";

import { buildApprovalPromptView, type ApprovalPromptTranslate } from "./approval-prompt.js";

const mockT: ApprovalPromptTranslate = (key, options) => {
  if (!options) return key;
  const serialized = Object.entries(options)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(",");
  return `${key}(${serialized})`;
};

describe("buildApprovalPromptView", () => {
  it("formats MCP lazy_tool_call with advertised titles and pretty JSON arguments", () => {
    const prompt: ToolApprovalPrompt = {
      kind: "tool",
      request: {
        kind: "lazy_tool_call",
        provider: "mcp",
        server: "docs",
        tool: "search_pages",
        serverTitle: "Docs Hub",
        toolTitle: "Search Pages",
        arguments: { query: "routing", limit: 5 },
      },
    };

    const view = buildApprovalPromptView(prompt, "tool_call", mockT);
    expect(view.title).toBe("Docs Hub Search Pages");
    expect(view.body).toBe(JSON.stringify({ query: "routing", limit: 5 }, null, 2));
  });

  it("formats MCP lazy_tool_call with empty body when arguments are omitted", () => {
    const prompt: ToolApprovalPrompt = {
      kind: "tool",
      request: {
        kind: "lazy_tool_call",
        provider: "mcp",
        server: "local",
        tool: "ping",
      },
    };

    const view = buildApprovalPromptView(prompt, "tool_call", mockT);
    expect(view.title).toBe("Local Ping");
    expect(view.body).toBe("");
  });

  it("formats non-MCP lazy_tool_call with generic title and provider/server/tool/arguments lines", () => {
    const withArgs: ToolApprovalPrompt = {
      kind: "tool",
      request: {
        kind: "lazy_tool_call",
        provider: "built_in",
        server: "desktop",
        tool: "custom_action",
        arguments: { enabled: true },
      },
    };
    const withArgsView = buildApprovalPromptView(withArgs, "tool_call", mockT);
    expect(withArgsView.title).toBe("approval.title.lazyToolCall");
    expect(withArgsView.body).toBe(
      [
        "approval.field.provider(provider=built_in)",
        "approval.field.server(server=desktop)",
        "approval.field.tool(tool=custom_action)",
        `approval.field.arguments(arguments=${JSON.stringify({ enabled: true }, null, 2)})`,
      ].join("\n"),
    );

    const withoutArgs: ToolApprovalPrompt = {
      kind: "tool",
      request: {
        kind: "lazy_tool_call",
        provider: "custom",
        server: "runner",
        tool: "noop",
      },
    };
    const withoutArgsView = buildApprovalPromptView(withoutArgs, "tool_call", mockT);
    expect(withoutArgsView.body).toContain(
      "approval.field.arguments(arguments=approval.field.noArguments)",
    );
  });

  it("formats hook approvals with and without a structured request", () => {
    const withRequest = buildApprovalPromptView(
      {
        kind: "hook",
        message: "Policy requires confirmation.",
        request: {
          kind: "shell",
          command: "rm -rf build",
          reason: "Clean build output",
          terminal: "zsh",
        },
      },
      "shell",
      mockT,
    );
    expect(withRequest).toEqual({
      title: "Clean build output",
      body: "rm -rf build",
      hookMessage: "Policy requires confirmation.",
    });

    const withoutReason = buildApprovalPromptView(
      {
        kind: "tool",
        request: {
          kind: "shell",
          command: "pnpm test",
          reason: "",
          terminal: "zsh",
        },
      },
      "shell",
      mockT,
    );
    expect(withoutReason).toEqual({
      title: "approval.title.runCommand",
      body: "pnpm test",
    });

    const withoutRequest = buildApprovalPromptView(
      { kind: "hook", message: undefined },
      "custom_tool",
      mockT,
    );
    expect(withoutRequest).toEqual({
      title: "custom_tool",
      body: "",
      hookMessage: "approval.hookFallback(tool=custom_tool)",
    });
  });

  it("keeps the MCP preview and requested approval level when a hook has no explanation", () => {
    const request = {
      kind: "mcp_access",
      server: "tasks",
      title: "Schedule a daily review?",
      body: "Summarize recent changes.",
      requestedApprovalLevel: "bypass-approval",
    } as const;
    const direct = buildApprovalPromptView({ kind: "tool", request }, "schedule", mockT);
    const hook = buildApprovalPromptView(
      { kind: "hook", message: "  ", request },
      "schedule",
      mockT,
    );
    expect(hook).toEqual({
      ...direct,
      hookMessage: "approval.hookFallback(tool=schedule)",
    });
    expect(hook.requestedApprovalLevel).toBe("bypass-approval");
    expect(hook.body).toBe(request.body);
  });

  it("distinguishes workspace access and describes destructive and scheduled actions", () => {
    const readInternal = buildApprovalPromptView(
      {
        kind: "tool",
        request: {
          kind: "read_path",
          operation: "read_file",
          path: "src/index.ts",
          workspaceExternal: false,
        },
      },
      "read_file",
      mockT,
    );
    expect(readInternal).toEqual({
      title: "approval.title.readFile",
      body: "approval.field.path(path=src/index.ts)",
    });

    const readExternal = buildApprovalPromptView(
      {
        kind: "tool",
        request: {
          kind: "read_path",
          operation: "read_file",
          path: "/etc/hosts",
          workspaceExternal: true,
        },
      },
      "read_file",
      mockT,
    );
    expect(readExternal.title).toBe("approval.title.readFileOutsideWorkspace");

    const patchDelete = buildApprovalPromptView(
      {
        kind: "tool",
        request: {
          kind: "apply_patch",
          operation: "delete_file",
          path: "old.ts",
          diffLines: 12,
        },
      },
      "apply_patch",
      mockT,
    );
    expect(patchDelete).toEqual({
      title: "approval.title.deleteFile",
      body: "approval.field.path(path=old.ts)\napproval.field.diffLines(lines=12)",
    });

    const mcpAccessTitleOnly = buildApprovalPromptView(
      {
        kind: "tool",
        request: {
          kind: "mcp_access",
          server: "browser",
          title: "Allow Spirit to use https://example.com?",
          serverTitle: "Browser",
        },
      },
      "tool_call",
      mockT,
    );
    expect(mcpAccessTitleOnly).toEqual({
      title: "Allow Spirit to use https://example.com?",
      body: "",
    });

    const mcpAccessWithBody = buildApprovalPromptView(
      {
        kind: "tool",
        request: {
          kind: "mcp_access",
          server: "spirit",
          title: "Allow Spirit to move this session?",
          body: "/workspace/sample-project",
        },
      },
      "tool_call",
      mockT,
    );
    expect(mcpAccessWithBody).toEqual({
      title: "Allow Spirit to move this session?",
      body: "/workspace/sample-project",
    });
  });
});
