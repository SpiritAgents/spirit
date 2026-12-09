import * as dataPaths from "@spiritagent/config/data-paths";

import { assertSessionId } from "../session-id.js";

export { sessionsDatabasePath } from "@spiritagent/config/data-paths";

/** Agent-readable files of one session: transcripts, task output, and tool output archives. */
export function sessionFilesDir(spiritDataDir: string, sessionId: string): string {
  return dataPaths.sessionFilesDir(spiritDataDir, assertSessionId(sessionId));
}

export function sessionTaskOutputsDir(spiritDataDir: string, sessionId: string): string {
  return dataPaths.sessionTaskOutputsDir(spiritDataDir, assertSessionId(sessionId));
}

/** Host-only payloads too large for a database row; never agent-readable. */
export function sessionBlobsDir(spiritDataDir: string, sessionId: string): string {
  return dataPaths.sessionBlobsDir(spiritDataDir, assertSessionId(sessionId));
}
