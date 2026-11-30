import path from "node:path";

import { sanitizeSessionIdForFilename } from "@spiritagent/tools/spirit-filename-sanitize";

export const SESSIONS_DATABASE_FILE_NAME = "sessions.db";
export const SESSION_FILES_DIR_NAME = "sessions";
export const SESSION_BLOBS_DIR_NAME = "blobs";
export const SESSION_TRANSCRIPT_FILE_NAME = "transcript.jsonl";
export const SESSION_SUBAGENT_TRANSCRIPTS_DIR_NAME = "subagents";
export const SESSION_TASK_OUTPUTS_DIR_NAME = "tasks";
export const SESSION_TOOL_OUTPUTS_DIR_NAME = "tool-outputs";

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function isSessionId(value: string): boolean {
  return SESSION_ID_PATTERN.test(value);
}

/** Session IDs name directories, so anything that is not a canonical UUID is rejected. */
export function assertSessionId(value: string): string {
  if (!isSessionId(value)) {
    throw new Error(`Invalid session ID: ${value}`);
  }
  return value;
}

export function sessionsDatabasePath(spiritDataDir: string): string {
  return path.join(spiritDataDir, SESSIONS_DATABASE_FILE_NAME);
}

export function sessionFilesRoot(spiritDataDir: string): string {
  return path.join(spiritDataDir, SESSION_FILES_DIR_NAME);
}

/** Agent-readable files of one session: transcripts, task output, and tool output archives. */
export function sessionFilesDir(spiritDataDir: string, sessionId: string): string {
  return path.join(sessionFilesRoot(spiritDataDir), assertSessionId(sessionId));
}

export function sessionTranscriptPath(spiritDataDir: string, sessionId: string): string {
  return path.join(sessionFilesDir(spiritDataDir, sessionId), SESSION_TRANSCRIPT_FILE_NAME);
}

export function sessionSubagentTranscriptPath(
  spiritDataDir: string,
  sessionId: string,
  subagentSessionId: string,
): string {
  return path.join(
    sessionFilesDir(spiritDataDir, sessionId),
    SESSION_SUBAGENT_TRANSCRIPTS_DIR_NAME,
    `${sanitizeSessionIdForFilename(subagentSessionId)}.jsonl`,
  );
}

export function sessionTaskOutputsDir(spiritDataDir: string, sessionId: string): string {
  return path.join(sessionFilesDir(spiritDataDir, sessionId), SESSION_TASK_OUTPUTS_DIR_NAME);
}

export function sessionToolOutputsDir(spiritDataDir: string, sessionId: string): string {
  return path.join(sessionFilesDir(spiritDataDir, sessionId), SESSION_TOOL_OUTPUTS_DIR_NAME);
}

/** Host-only payloads too large for a database row; never agent-readable. */
export function sessionBlobsDir(spiritDataDir: string, sessionId: string): string {
  return path.join(spiritDataDir, SESSION_BLOBS_DIR_NAME, assertSessionId(sessionId));
}
