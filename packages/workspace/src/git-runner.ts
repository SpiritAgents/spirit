import { execFile } from "node:child_process";
import { promisify } from "node:util";

import i18n from "@spiritagent/i18n/host";

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 4 * 1024 * 1024;

export interface RunGitResult {
  stdout: string;
  stderr: string;
}

export class GitCommandError extends Error {
  readonly command: string;
  readonly detail: string;

  constructor(command: string, detail: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GitCommandError";
    this.command = command;
    this.detail = detail;
  }
}

export function renderGitError(error: unknown): string {
  if (error instanceof GitCommandError) {
    return error.detail;
  }
  if (typeof error !== "object" || error === null) {
    return String(error);
  }

  const stdout =
    typeof (error as { stdout?: unknown }).stdout === "string"
      ? (error as { stdout: string }).stdout.trim()
      : "";
  const stderr =
    typeof (error as { stderr?: unknown }).stderr === "string"
      ? (error as { stderr: string }).stderr.trim()
      : "";
  const message = error instanceof Error ? error.message.trim() : String(error);
  return stderr || stdout || message;
}

export async function runGit(
  workspaceRoot: string,
  args: readonly string[],
): Promise<RunGitResult> {
  try {
    const result = await execFileAsync("git", [...args], {
      cwd: workspaceRoot,
      windowsHide: true,
      maxBuffer: GIT_MAX_BUFFER,
    });
    return {
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } catch (error) {
    const command = args.join(" ");
    const detail = renderGitError(error);
    const formatted = i18n.t("error.gitCommandFailed", { command, message: detail });
    throw new GitCommandError(command, detail, formatted, { cause: error });
  }
}
