import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import type { AcpCommand } from "@spiritagent/acp-client";

export async function resolveCommand(config: Record<string, unknown> = {}): Promise<AcpCommand> {
  const home = homedir();
  const search = [
    ...(process.env.PATH ?? "").split(path.delimiter),
    path.join(home, ".local", "bin"),
    ...(process.platform === "win32"
      ? [path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "agy", "bin")]
      : ["/opt/homebrew/bin", "/usr/local/bin"]),
  ];
  const configured = typeof config.executable === "string" ? config.executable.trim() : "";
  if (configured && !path.isAbsolute(configured)) throw new Error("The CLI path must be absolute.");
  for (const dir of new Set(configured ? [path.dirname(configured)] : search)) {
    // Never search relative to an untrusted workspace.
    if (!path.isAbsolute(dir)) continue;
    const executable =
      configured || path.join(dir, process.platform === "win32" ? "agy.exe" : "agy");
    try {
      await access(executable, constants.X_OK);
      if (!(await stat(executable)).isFile()) continue;
    } catch {
      continue;
    }
    return {
      executable,
      args: [
        "acp",
        "--include-default-customizations=false",
        ...(config.sandbox === true ? ["--sandbox"] : []),
        ...(config.disableTelemetry === true ? ["--disable-telemetry"] : []),
      ],
      env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    };
  }
  if (configured) throw new Error("The configured CLI path is not executable.");
  throw new Error("Install Antigravity CLI and make agy available on PATH.");
}

/** Only the CLI checks the OS keychain. A failed process launch is not a sign-in prompt. */
export function signedIn(command: AcpCommand, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(command.executable, ["login", "--status"], {
      env: command.env,
      cwd: path.dirname(command.executable),
      stdio: "ignore",
      windowsHide: true,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0 || code === 1) resolve(code === 0);
      else reject(new Error("Unable to check Antigravity CLI sign-in."));
    });
  });
}
