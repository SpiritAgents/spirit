import { spawn } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { terminateProcessTree } from "@spiritagent/process/process-tree";
import { findCommand } from "./cli.js";

function installer() {
  if (process.platform === "win32") {
    return {
      file: path.join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference = 'Stop'; Invoke-RestMethod 'https://antigravity.google/cli/install.ps1' | Invoke-Expression; if (!$?) { exit 1 }",
      ],
    };
  }
  // Finish the download before executing any part of the script. Keep the installer's
  // default user directory and shell configuration, even if the daemon's PATH is stale.
  return {
    file: "/bin/bash",
    args: [
      "-o",
      "pipefail",
      "-c",
      'script=$(curl -qfsSL --proto "=https" https://antigravity.google/cli/install.sh) && test -n "$script" && printf "%s\\n" "$script" | /bin/bash',
    ],
  };
}

async function run(file: string, args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const child = spawn(file, args, {
    cwd: homedir(),
    env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  let output = "";
  const capture = (chunk: string) => {
    output = (output + chunk).slice(-4096);
  };
  child.stdout.setEncoding("utf8").on("data", capture);
  child.stderr.setEncoding("utf8").on("data", capture);
  let stopping: Promise<void> | undefined;
  const stop = () => {
    stopping = terminateProcessTree(child);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const status = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    signal.throwIfAborted();
    // Do not forward installer output (terminal escapes, environment details) to remote clients.
    if (status !== 0) {
      if (/permission denied|access is denied/i.test(output)) {
        throw new Error("Permission denied. Check access to the installation directory.");
      }
      if (/curl:|download failed|could not resolve|unable to connect/i.test(output)) {
        throw new Error("Download failed. Check your connection and try again.");
      }
      throw new Error(
        status === null
          ? "The process stopped unexpectedly."
          : `The process exited with code ${status}.`,
      );
    }
    return output.trim();
  } finally {
    signal.removeEventListener("abort", stop);
    await stopping;
  }
}

async function verify(executable: string, signal: AbortSignal) {
  const output = await run(
    executable,
    ["--version"],
    AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  );
  if (!/\d+\.\d+/.test(output))
    throw new Error("Unable to verify the installed Antigravity CLI version.");
}

let installing = false;

export async function installCli(signal: AbortSignal, retry = false) {
  signal.throwIfAborted();
  if (installing) throw new Error("Another Antigravity CLI installation is in progress.");
  installing = true;
  try {
    // Another session or a manual installation may have finished during confirmation.
    const existing = await findCommand();
    if (existing) {
      try {
        await verify(existing.executable, signal);
        return existing;
      } catch (error) {
        // Only an explicit reinstall can replace a partially installed binary.
        signal.throwIfAborted();
        if (!retry) throw error;
      }
    }
    const { file, args } = installer();
    await run(file, args, AbortSignal.any([signal, AbortSignal.timeout(300_000)]));
    const command = await findCommand();
    if (!command)
      throw new Error("The installer finished but Spirit could not find Antigravity CLI.");
    await verify(command.executable, signal);
    return command;
  } finally {
    installing = false;
  }
}
