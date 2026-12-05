import { execFile as execFileCallback } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { EvalScenario } from "../types.js";

export const execFile = promisify(execFileCallback);

const scenariosDir = path.dirname(fileURLToPath(import.meta.url));
const mockMcpScript = path.resolve(scenariosDir, "..", "mock-mcp-server.js");

export interface NodeTestResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export async function runNodeTest(cwd: string, files?: string[]): Promise<NodeTestResult> {
  try {
    const args = ["--test", ...(files ?? [])];
    const { stdout, stderr } = await execFile(process.execPath, args, {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
    });
    return { ok: true, stdout, stderr };
  } catch (error) {
    const err = error as { stdout?: unknown; stderr?: unknown; message?: string };
    return {
      ok: false,
      stdout: String(err.stdout ?? ""),
      stderr: String(err.stderr ?? err.message ?? ""),
    };
  }
}

export async function initGit(workspaceDir: string, branch?: string): Promise<void> {
  await execFile("git", ["init", "--quiet"], { cwd: workspaceDir });
  if (branch) {
    await execFile("git", ["checkout", "--quiet", "-b", branch], { cwd: workspaceDir });
  }
  await execFile("git", ["config", "user.name", "Developer"], { cwd: workspaceDir });
  await execFile("git", ["config", "user.email", "dev@example.com"], { cwd: workspaceDir });
  await execFile("git", ["add", "."], { cwd: workspaceDir });
  await execFile("git", ["commit", "--quiet", "-m", "initial commit"], { cwd: workspaceDir });
}

export function buildMcpConfigForScenario(
  scenario: Pick<EvalScenario, "mcpNamespaces">,
  mcpStatePath: string,
): {
  servers: Record<
    string,
    {
      transport: {
        type: "stdio";
        command: string;
        args: string[];
      };
    }
  >;
} {
  const servers: Record<
    string,
    {
      transport: {
        type: "stdio";
        command: string;
        args: string[];
      };
    }
  > = {};
  for (const ns of scenario.mcpNamespaces) {
    servers[ns] = {
      transport: {
        type: "stdio",
        command: process.execPath,
        args: [mockMcpScript, "--namespace", ns, "--state", mcpStatePath],
      },
    };
  }
  return { servers };
}
