import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { shell } from "electron";

import { defaultShellForPty } from "@spiritagent/process/default-terminal-shell";

export interface TerminalSpawnCandidate {
  command: string;
  args: string[];
  options?: SpawnOptions;
}

export interface OpenSystemTerminalDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  existsSync?: typeof existsSync;
  statSync?: typeof statSync;
  defaultShell?: () => { file: string; args: string[] };
  spawn?: typeof spawn;
  openPath?: (dir: string) => Promise<string> | void;
}

export function assertExistingDirectory(cwd: string, statFn: typeof statSync = statSync): string {
  if (!cwd || !cwd.trim()) {
    throw new Error("Workspace directory is required");
  }
  const resolved = path.resolve(cwd);
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statFn(resolved);
  } catch {
    throw new Error("Workspace directory does not exist");
  }
  if (!stats.isDirectory()) {
    throw new Error("Workspace path is not a directory");
  }
  return resolved;
}

export function buildSystemTerminalCandidates(
  dir: string,
  options: {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    existsSync: typeof existsSync;
    defaultShell: () => { file: string; args: string[] };
  },
): TerminalSpawnCandidate[] {
  const { platform, env } = options;

  if (platform === "win32") {
    const { file: shellFile } = options.defaultShell();
    const localAppData = env.LOCALAPPDATA || env.LocalAppData || "";
    const programFiles = env.ProgramFiles || "C:\\Program Files";
    const wtCandidates = [
      localAppData ? path.win32.join(localAppData, "Microsoft", "WindowsApps", "wt.exe") : "",
      path.win32.join(programFiles, "Windows Terminal", "wt.exe"),
    ].filter((candidate) => candidate.length > 0);
    const wtFromDisk = wtCandidates.find((candidate) => options.existsSync(candidate));
    const comspec =
      env.ComSpec ||
      env.COMSPEC ||
      path.win32.join(env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");

    return [
      {
        command: wtFromDisk ?? "wt.exe",
        args: ["-d", dir, shellFile],
        options: { windowsHide: true },
      },
      {
        // Pass cwd via CreateProcessW and shellFile via an env var expanded inside quotes so
        // spaces and cmd metacharacters (&, ^, %, parentheses) are never interpreted as syntax.
        command: comspec,
        args: ["/d", "/c", 'start "" "%SPIRIT_SYSTEM_TERMINAL_SHELL%"'],
        options: {
          cwd: dir,
          env: {
            ...env,
            SPIRIT_SYSTEM_TERMINAL_SHELL: shellFile,
          },
          windowsHide: true,
          windowsVerbatimArguments: true,
        },
      },
    ];
  }

  if (platform === "darwin") {
    return [
      {
        command: "open",
        args: ["-a", "Terminal", "."],
        options: { cwd: dir },
      },
    ];
  }

  const rawCandidates: TerminalSpawnCandidate[] = [
    ...(env.TERMINAL?.trim()
      ? [{ command: env.TERMINAL.trim(), args: [], options: { cwd: dir } }]
      : []),
    { command: "x-terminal-emulator", args: [], options: { cwd: dir } },
    {
      command: "ptyxis",
      args: ["--new-window", "--working-directory", dir],
      options: { cwd: dir },
    },
    { command: "kgx", args: ["--working-directory", dir], options: { cwd: dir } },
    { command: "gnome-terminal", args: [`--working-directory=${dir}`], options: { cwd: dir } },
    { command: "konsole", args: ["--workdir", dir], options: { cwd: dir } },
    { command: "xfce4-terminal", args: [`--working-directory=${dir}`], options: { cwd: dir } },
    { command: "kitty", args: ["--directory", dir], options: { cwd: dir } },
    { command: "alacritty", args: ["--working-directory", dir], options: { cwd: dir } },
    { command: "wezterm", args: ["start", "--cwd", dir], options: { cwd: dir } },
    { command: "ghostty", args: [`--working-directory=${dir}`], options: { cwd: dir } },
    { command: "tilix", args: [`--working-directory=${dir}`], options: { cwd: dir } },
    { command: "terminator", args: [`--working-directory=${dir}`], options: { cwd: dir } },
    { command: "xterm", args: [], options: { cwd: dir } },
  ];

  const seen = new Set<string>();
  return rawCandidates.filter((candidate) => {
    if (seen.has(candidate.command)) {
      return false;
    }
    seen.add(candidate.command);
    return true;
  });
}

function trySpawnCandidates(
  candidates: readonly TerminalSpawnCandidate[],
  spawnFn: typeof spawn,
  onAllFailed: () => void,
): void {
  const attempt = (index: number): void => {
    if (index >= candidates.length) {
      onAllFailed();
      return;
    }
    const candidate = candidates[index];
    let child: ChildProcess;
    try {
      child = spawnFn(candidate.command, candidate.args, {
        detached: true,
        stdio: "ignore",
        ...candidate.options,
      });
    } catch {
      attempt(index + 1);
      return;
    }
    child.once("error", () => {
      attempt(index + 1);
    });
    child.unref();
  };

  attempt(0);
}

/**
 * Open a directory in the system terminal (separate window, not embedded).
 * Windows: prefer `wt -d` (WindowsApps / Program Files / PATH), using the same shell as the
 * integrated terminal (pwsh → powershell → cmd); on failure fall back to `cmd /d /c start`
 * with `cwd` and quoted env indirection so spaces and shell metacharacters are preserved.
 * macOS: `Terminal.app`, with the child process working directory set to the workspace.
 * Linux: `$TERMINAL`, `x-terminal-emulator`, or modern/common Linux terminals; if none launch,
 * fall back to opening the folder via `shell.openPath`.
 */
export function openSystemTerminalInDirectory(
  cwd: string,
  deps: OpenSystemTerminalDeps = {},
): void {
  const statFn = deps.statSync ?? statSync;
  const dir = assertExistingDirectory(cwd, statFn);
  const candidates = buildSystemTerminalCandidates(dir, {
    platform: deps.platform ?? process.platform,
    env: deps.env ?? process.env,
    existsSync: deps.existsSync ?? existsSync,
    defaultShell: deps.defaultShell ?? defaultShellForPty,
  });
  const spawnFn = deps.spawn ?? spawn;
  const openPathFn = deps.openPath ?? ((target) => shell.openPath(target));

  trySpawnCandidates(candidates, spawnFn, () => {
    void Promise.resolve(openPathFn(dir)).catch((err) => {
      console.warn("[spirit-desktop] failed to open directory fallback", err);
    });
  });
}
