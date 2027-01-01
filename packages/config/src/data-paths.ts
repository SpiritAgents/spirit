import { homedir } from "node:os";
import path from "node:path";

import { product } from "@spiritagent/product";

export interface DataDirectoryEnvironment {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDirectory?: () => string;
}

function resolveProductHome(options: DataDirectoryEnvironment): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeVariable = platform === "win32" ? env.USERPROFILE : env.HOME;
  const home = homeVariable?.trim() || (options.homeDirectory ?? homedir)().trim();
  if (!home) throw new Error("Cannot resolve the user home directory for product storage.");
  return home;
}

export function resolveDefaultSpiritDataDir(options: DataDirectoryEnvironment = {}): string {
  const paths = (options.platform ?? process.platform) === "win32" ? path.win32 : path.posix;
  return paths.join(resolveProductHome(options), product.userDataFolderName);
}

export function resolveSpiritDataDir(options: DataDirectoryEnvironment = {}): string {
  return (
    (options.env ?? process.env).SPIRIT_DATA_DIR?.trim() || resolveDefaultSpiritDataDir(options)
  );
}

export function resolveWorkspaceDataDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, product.workspaceDataFolderName);
}

export const SPIRIT_CONFIG_FILE_NAME = "config.json";

export function configFilePath(spiritDataDir: string): string {
  return path.join(spiritDataDir, SPIRIT_CONFIG_FILE_NAME);
}

export const SESSIONS_DATABASE_FILE_NAME = "sessions.db";
export const SESSION_FILES_DIR_NAME = "sessions";
export const SESSION_BLOBS_DIR_NAME = "blobs";
export const SESSION_TRANSCRIPT_FILE_NAME = "transcript.jsonl";
export const SESSION_TASK_OUTPUTS_DIR_NAME = "tasks";
export const SESSION_TOOL_OUTPUTS_DIR_NAME = "tool-outputs";

export function sessionsDatabasePath(spiritDataDir: string): string {
  return path.join(spiritDataDir, SESSIONS_DATABASE_FILE_NAME);
}

/** Parent of every session's agent-readable files. */
export function sessionFilesRoot(spiritDataDir: string): string {
  return path.join(spiritDataDir, SESSION_FILES_DIR_NAME);
}

/** Agent-readable files of one session: transcripts, task output, and tool output archives. */
export function sessionFilesDir(spiritDataDir: string, sessionId: string): string {
  return path.join(sessionFilesRoot(spiritDataDir), sessionId);
}

export function sessionTranscriptPath(spiritDataDir: string, sessionId: string): string {
  // Windows may add a ".\" prefix when normalizing a relative root with a colon.
  // Keep staged joins there and preserve the reported argument index for invalid inputs.
  if (
    typeof spiritDataDir !== "string" ||
    typeof sessionId !== "string" ||
    (path.sep === "\\" && !path.isAbsolute(spiritDataDir))
  ) {
    return path.join(sessionFilesDir(spiritDataDir, sessionId), SESSION_TRANSCRIPT_FILE_NAME);
  }
  return path.join(spiritDataDir, SESSION_FILES_DIR_NAME, sessionId, SESSION_TRANSCRIPT_FILE_NAME);
}

export function sessionTaskOutputsDir(spiritDataDir: string, sessionId: string): string {
  return path.join(sessionFilesDir(spiritDataDir, sessionId), SESSION_TASK_OUTPUTS_DIR_NAME);
}

export function sessionToolOutputsDir(spiritDataDir: string, sessionId: string): string {
  return path.join(sessionFilesDir(spiritDataDir, sessionId), SESSION_TOOL_OUTPUTS_DIR_NAME);
}

export const WEB_VIEW_DOWNLOADS_DIR_NAME = "web-view-downloads";

/**
 * Downloads saved while Spirit drives a Desktop web view. Agent-readable, like session files, so
 * a downloaded file can be inspected without leaving Spirit-managed storage.
 */
export function webViewDownloadsRoot(spiritDataDir: string): string {
  return path.join(spiritDataDir, WEB_VIEW_DOWNLOADS_DIR_NAME);
}

/** Parent of every session's host-only payloads; never agent-readable. */
export function sessionBlobsRoot(spiritDataDir: string): string {
  return path.join(spiritDataDir, SESSION_BLOBS_DIR_NAME);
}

export function sessionBlobsDir(spiritDataDir: string, sessionId: string): string {
  return path.join(sessionBlobsRoot(spiritDataDir), sessionId);
}

export function mcpUserConfigPath(dataDir: string): string {
  return path.join(dataDir, "mcp.json");
}

export function mcpWorkspaceConfigPath(workspaceRoot: string): string {
  return path.join(resolveWorkspaceDataDir(workspaceRoot), "mcp.json");
}

export function hooksUserConfigPath(dataDir: string): string {
  return path.join(dataDir, "hooks.json");
}

export function hooksWorkspaceConfigPath(workspaceRoot: string): string {
  return path.join(resolveWorkspaceDataDir(workspaceRoot), "hooks.json");
}
