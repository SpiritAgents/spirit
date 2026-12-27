import { buildShellToolResult, serializeShellToolResult } from "@spiritagent/agent-core";
import type { HostToolExecutionOutput } from "@spiritagent/api/tools";
import { runShell } from "@spiritagent/process/shell-execution";

import { createHostToolTextOutput, type ToolServiceContext } from "./tool-service-context.js";

export interface ExecuteShellOptions {
  onOutputChunk?: (chunk: string) => void | Promise<void>;
  toolCallId?: string;
  signal?: AbortSignal;
}

export class ShellToolController {
  private readonly activeShellKills = new Map<string, () => void>();

  constructor(
    private readonly ctx: Pick<
      ToolServiceContext,
      "workspaceRoot" | "threadId" | "toolDefinitionEnvironment"
    >,
  ) {}

  async executeShell(
    command: string,
    options: ExecuteShellOptions = {},
  ): Promise<HostToolExecutionOutput> {
    const shell = this.ctx.toolDefinitionEnvironment();
    const handle = runShell({
      workspaceRoot: this.ctx.workspaceRoot,
      command,
      ...(this.ctx.threadId ? { threadId: this.ctx.threadId } : {}),
      ...(options.onOutputChunk ? { onOutputChunk: options.onOutputChunk } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const toolCallId = options.toolCallId?.trim();
    if (toolCallId) {
      this.activeShellKills.set(toolCallId, handle.kill);
    }
    let result;
    try {
      result = await handle.result;
    } finally {
      if (toolCallId) {
        this.activeShellKills.delete(toolCallId);
      }
    }

    const summaryText = serializeShellToolResult({
      ...buildShellToolResult({
        terminal: shell.shellDisplayName,
        workspace: this.ctx.workspaceRoot,
        command,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
      }),
      ...(result.truncated ? { truncated: true } : {}),
    });
    return {
      ...createHostToolTextOutput(summaryText),
      execution: {
        failed: result.exitCode !== 0,
        ...(result.exitCode !== null ? { exitCode: result.exitCode } : {}),
      },
    };
  }

  abortRunningShell(): void {
    for (const kill of this.activeShellKills.values()) {
      kill();
    }
    this.activeShellKills.clear();
  }

  abortShell(toolCallId: string): boolean {
    const trimmed = toolCallId.trim();
    if (!trimmed) {
      return false;
    }
    const kill = this.activeShellKills.get(trimmed);
    if (!kill) {
      return false;
    }
    kill();
    this.activeShellKills.delete(trimmed);
    return true;
  }
}
