import { existsSync } from "node:fs";
import path from "node:path";

/** Appended to every shell `command` parameter description. */
export const SHELL_COMMAND_HIGH_RISK_CONFIRM_HINT =
  "Confirm with the user before running high-risk commands.";

export function withShellCommandHighRiskConfirmHint(description: string): string {
  return `${description.trim()} ${SHELL_COMMAND_HIGH_RISK_CONFIRM_HINT}`;
}

function firstExistingFile(candidates: string[]): string | undefined {
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (trimmed && existsSync(trimmed)) {
      return trimmed;
    }
  }
  return undefined;
}

/** POSIX / interactive login-capable shells that accept `-l` on macOS GUI launches. */
const MACOS_LOGIN_SHELL_NAMES = new Set([
  "ash",
  "bash",
  "csh",
  "dash",
  "fish",
  "ksh",
  "mksh",
  "sh",
  "tcsh",
  "zsh",
]);

export function defaultInteractiveShellArgs(
  shellFile: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform !== "darwin") {
    return [];
  }
  const base = path.basename(shellFile).toLowerCase();
  // Packaged macOS GUI launches inherit launchd's minimal PATH; starting an interactive
  // login shell ensures ~/.zprofile, /etc/zprofile, ~/.bash_profile, etc. are sourced.
  return MACOS_LOGIN_SHELL_NAMES.has(base) ? ["-l"] : [];
}

/**
 * Host default shell (shared by the integrated terminal, system terminal, and shell tool).
 * Windows: prefer pwsh (PowerShell 7+), then Windows PowerShell, finally cmd.
 * macOS: spawn interactive POSIX/fish shells as login shells (`-l`) so user PATH profiles load.
 * The SPIRIT_TERMINAL_SHELL environment variable can specify a full executable path.
 */
export function defaultShellForPty(): { file: string; args: string[] } {
  const override = process.env.SPIRIT_TERMINAL_SHELL?.trim();
  if (override) {
    if (!existsSync(override)) {
      throw new Error(`SPIRIT_TERMINAL_SHELL does not exist: ${override}`);
    }
    return { file: override, args: defaultInteractiveShellArgs(override) };
  }

  if (process.platform === "win32") {
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    const systemRoot = process.env.SystemRoot || "C:\\Windows";
    const pwsh =
      firstExistingFile([
        process.env.PWSH_PATH || "",
        path.join(programFiles, "PowerShell", "7", "pwsh.exe"),
        path.join(programFiles, "PowerShell", "7-preview", "pwsh.exe"),
        path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WindowsApps", "pwsh.exe"),
      ]) ||
      firstExistingFile([
        path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ]);
    if (pwsh) {
      return { file: pwsh, args: [] };
    }
    const comspec = process.env.ComSpec || path.join(systemRoot, "System32", "cmd.exe");
    return { file: comspec, args: [] };
  }

  const shellPath = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  return { file: shellPath, args: defaultInteractiveShellArgs(shellPath) };
}

export function shellDisplayNameForResolvedShell(file: string): string {
  const base = path.basename(file).toLowerCase();
  if (base === "pwsh.exe") {
    return "PowerShell 7 (pwsh)";
  }
  if (base === "powershell.exe") {
    return "Windows PowerShell";
  }
  if (base === "cmd.exe") {
    return "Command Prompt (cmd.exe)";
  }
  return path.basename(file);
}

export function isWindowsPowerShellExecutable(file: string): boolean {
  const base = path.basename(file).toLowerCase();
  return base === "pwsh.exe" || base === "powershell.exe";
}

export function isWindowsCmdExecutable(file: string): boolean {
  return path.basename(file).toLowerCase() === "cmd.exe";
}

/** Run-command prefix args for a shell executable: the command line itself is appended as one trailing arg. */
export function shellRunCommandArgs(shellFile: string): string[] {
  if (isWindowsPowerShellExecutable(shellFile)) {
    return ["-NoProfile", "-NonInteractive", "-Command"];
  }
  if (isWindowsCmdExecutable(shellFile)) {
    return ["/d", "/s", "/c"];
  }
  return ["-c"];
}

/**
 * Non-interactive subprocesses (shell tool) do not go through ConPTY on Windows by default, so UTF-8 output must be aligned explicitly.
 * PowerShell: set OutputEncoding; cmd: keep the chcp 65001 prefix.
 */
export function prepareShellForHostExecution(shellFile: string, command: string): string {
  if (process.platform !== "win32") {
    return command;
  }
  if (isWindowsPowerShellExecutable(shellFile)) {
    return `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`;
  }
  if (isWindowsCmdExecutable(shellFile)) {
    return `chcp 65001 >nul & ${command}`;
  }
  return command;
}

export function commandParameterDescriptionForResolvedShell(file: string): string {
  const base = path.basename(file).toLowerCase();
  if (base === "pwsh.exe" || base === "powershell.exe") {
    return withShellCommandHighRiskConfirmHint(
      "The command to execute in Windows PowerShell. Prefer PowerShell syntax such as Get-ChildItem, Select-String, Get-Content, Set-Location, and Test-Path.",
    );
  }
  if (base === "cmd.exe") {
    return withShellCommandHighRiskConfirmHint(
      "The command to execute in Command Prompt (cmd.exe). Prefer cmd.exe syntax such as dir, type, where, findstr, and cd.",
    );
  }
  const name = path.basename(file);
  return withShellCommandHighRiskConfirmHint(
    `The command to execute in ${name}. Prefer syntax native to that shell.`,
  );
}
