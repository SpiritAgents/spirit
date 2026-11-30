import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  sanitizeSessionIdForFilename,
  sanitizeToolCallIdForFilename,
} from "./spirit-filename-sanitize.js";
import { sessionToolOutputsDir } from "@spiritagent/config/data-paths";

export { isToolOutputArchivePath } from "./tool-output-archive-path.js";

export interface PersistToolOutputArchiveInput {
  content: string;
  sessionId?: string;
  toolCallId?: string;
  messageIndex?: number;
}

export function buildToolOutputArchiveFileName(
  toolCallId: string | undefined,
  messageIndex?: number,
): string {
  return `${sanitizeToolCallIdForFilename(toolCallId, messageIndex)}.txt`;
}

function buildToolOutputArchiveBody(
  input: PersistToolOutputArchiveInput,
  archivedAtUnixMs: number,
): string {
  const toolCallId =
    input.toolCallId?.trim() || sanitizeToolCallIdForFilename(undefined, input.messageIndex);
  return [
    "# spirit-tool-output-archive",
    `# tool_call_id: ${toolCallId}`,
    `# archived_at_unix_ms: ${archivedAtUnixMs}`,
    "---",
    input.content,
  ].join("\n");
}

export async function persistToolOutputArchive(
  spiritDataDir: string,
  input: PersistToolOutputArchiveInput,
): Promise<string> {
  const archivesDir = sessionToolOutputsDir(
    spiritDataDir,
    sanitizeSessionIdForFilename(input.sessionId),
  );
  await mkdir(archivesDir, { recursive: true });

  const fileName = buildToolOutputArchiveFileName(input.toolCallId, input.messageIndex);
  const filePath = path.join(archivesDir, fileName);
  const archivedAtUnixMs = Date.now();
  await writeFile(filePath, buildToolOutputArchiveBody(input, archivedAtUnixMs), "utf8");
  return filePath;
}
