import { renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app, BrowserWindow } from "electron";

import { applyPreviewPaths } from "@spiritagent/process/shell-environment";

// Only the unpackaged launcher opts in. Environment variables alone can leak
// into another checkout launched from a preview's integrated terminal.
export function resolvePreview(
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
  isPackaged: boolean = app.isPackaged,
) {
  if (isPackaged) return;
  const prefix = "--spirit-preview=";
  const root = argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
  if (!root) return;
  const id = path.basename(root);
  if (!path.isAbsolute(root) || !/^[a-f0-9]{16}$/.test(id)) {
    throw new Error("Invalid Desktop preview directory");
  }
  const name = env.SPIRIT_PREVIEW_NAME;
  if (!name) throw new Error("Missing Desktop preview name");
  const workspaceRoot = env.SPIRIT_PREVIEW_WORKSPACE_ROOT;
  if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) {
    throw new Error("Invalid Desktop preview workspace root");
  }
  const primary = env.SPIRIT_PREVIEW_PRIMARY;
  if (!primary || !path.isAbsolute(primary)) throw new Error("Missing primary checkout");
  const source = env.SPIRIT_PREVIEW_SOURCE;
  if (!source || !path.isAbsolute(source)) throw new Error("Missing daily data directory");
  // Threads that asked for this restart, and the message that continues them.
  const resume = JSON.parse(env.SPIRIT_PREVIEW_RESUME ?? '{"threads":[]}') as {
    threads: string[];
    text: string;
  };
  if (workspaceRoot === primary || env.SPIRIT_PREVIEW_DAILY === "1") {
    env.SPIRIT_DATA_DIR = source;
    // The launcher still tracks the window, but storage and Keychain stay on the daily profile.
    for (const key of Object.keys(env)) {
      if (key.startsWith("SPIRIT_PREVIEW_")) delete env[key];
    }
    return { name, root, local: true, resume };
  }
  const dataDir = path.join(root, "data");
  applyPreviewPaths(env, {
    SPIRIT_DATA_DIR: dataDir,
    SPIRIT_SERVER_DATA_DIR: dataDir,
    SPIRIT_WORKSPACE_ROOT: workspaceRoot,
  });
  env.SPIRIT_PREVIEW_ID = id;
  return { name, root, local: false, resume };
}

export const preview = resolvePreview();

export function publishPreviewStatus(window?: BrowserWindow): void {
  if (!preview) return;
  const file = path.join(preview.root, "desktop.json");
  writeFileSync(
    file + ".tmp",
    JSON.stringify({
      name: preview.name,
      local: preview.local,
      pid: process.pid,
      rendererPid: window?.webContents.getOSProcessId(),
    }),
    { mode: 0o600 },
  );
  renameSync(file + ".tmp", file);
}

/** Open each waiting thread like a user would, so its model, permissions and approvals apply. */
export async function resumePreviewThreads(
  invoke: (command: "openSession" | "submitUserTurn", payload: object) => Promise<unknown>,
): Promise<void> {
  if (!preview) return;
  const { threads, text } = preview.resume;
  // The renderer bootstraps again on reload.
  preview.resume = { threads: [], text };
  for (const [index, sessionId] of threads.entries()) {
    try {
      await invoke("openSession", { sessionId, activate: index === 0 });
      await invoke("submitUserTurn", { sessionId, text });
    } catch (error) {
      console.error(`[spirit-desktop] failed to resume thread ${sessionId}`, error);
    }
  }
  if (!threads.length) return;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send("desktop:notify-refresh");
  }
}
