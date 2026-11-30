import path from "node:path";

import * as dataPaths from "@spiritagent/config/data-paths";
import { sanitizeSessionIdForFilename } from "@spiritagent/tools/spirit-filename-sanitize";

import { assertSessionId } from "../session-id.js";

export { sessionsDatabasePath } from "@spiritagent/config/data-paths";
export { assertSessionId, isSessionId } from "../session-id.js";

/** Agent-readable files of one session: transcripts, task output, and tool output archives. */
export function sessionFilesDir(spiritDataDir: string, sessionId: string): string {
  return dataPaths.sessionFilesDir(spiritDataDir, assertSessionId(sessionId));
}

export function sessionTranscriptPath(spiritDataDir: string, sessionId: string): string {
  return dataPaths.sessionTranscriptPath(spiritDataDir, assertSessionId(sessionId));
}

export function sessionSubagentTranscriptPath(
  spiritDataDir: string,
  sessionId: string,
  subagentSessionId: string,
): string {
  return path.join(
    dataPaths.sessionSubagentTranscriptsDir(spiritDataDir, assertSessionId(sessionId)),
    `${sanitizeSessionIdForFilename(subagentSessionId)}.jsonl`,
  );
}

export function sessionTaskOutputsDir(spiritDataDir: string, sessionId: string): string {
  return dataPaths.sessionTaskOutputsDir(spiritDataDir, assertSessionId(sessionId));
}

export function sessionToolOutputsDir(spiritDataDir: string, sessionId: string): string {
  return dataPaths.sessionToolOutputsDir(spiritDataDir, assertSessionId(sessionId));
}

/** Host-only payloads too large for a database row; never agent-readable. */
export function sessionBlobsDir(spiritDataDir: string, sessionId: string): string {
  return dataPaths.sessionBlobsDir(spiritDataDir, assertSessionId(sessionId));
}
