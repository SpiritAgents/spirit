import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  sanitizeSessionIdForFilename,
  sanitizeToolCallIdForFilename,
} from "./spirit-filename-sanitize.js";
import { sessionToolOutputsDir } from "@spiritagent/config/data-paths";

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

const ensuredArchiveDirs = new Set<string>();
const MAX_ENSURED_ARCHIVE_DIRS = 256;

function rememberEnsuredArchiveDir(dir: string): void {
  if (ensuredArchiveDirs.size >= MAX_ENSURED_ARCHIVE_DIRS) {
    ensuredArchiveDirs.clear();
  }
  ensuredArchiveDirs.add(dir);
}

export async function persistToolOutputArchive(
  spiritDataDir: string,
  input: PersistToolOutputArchiveInput,
): Promise<string> {
  const archivesDir = sessionToolOutputsDir(
    spiritDataDir,
    sanitizeSessionIdForFilename(input.sessionId),
  );
  const fileName = buildToolOutputArchiveFileName(input.toolCallId, input.messageIndex);
  const filePath = path.join(archivesDir, fileName);
  const body = buildToolOutputArchiveBody(input, Date.now());

  if (!ensuredArchiveDirs.has(archivesDir)) {
    await mkdir(archivesDir, { recursive: true });
    rememberEnsuredArchiveDir(archivesDir);
  }

  try {
    await writeFile(filePath, body, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw error;
    }
    ensuredArchiveDirs.delete(archivesDir);
    await mkdir(archivesDir, { recursive: true });
    rememberEnsuredArchiveDir(archivesDir);
    await writeFile(filePath, body, "utf8");
  }
  return filePath;
}
