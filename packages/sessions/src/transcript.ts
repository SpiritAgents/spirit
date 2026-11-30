import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, rm, truncate } from "node:fs/promises";
import path from "node:path";

import {
  serializeSessionTranscriptMessage,
  transcriptAppendStart,
  type SessionTranscriptMessage,
} from "@spiritagent/agent-core";
import { resolveTranscriptsDir } from "@spiritagent/config/data-paths";

import { sanitizeSessionIdForFilename } from "@spiritagent/tools/spirit-filename-sanitize";
import {
  deleteSessionStorageReferences,
  readSessionStorageKey,
  sessionStorageDirectoryName,
} from "./session-storage-identity.js";

export const TRANSCRIPTS_DIR_NAME = "transcripts";
export const SESSION_TRANSCRIPT_FILE_NAME = "transcript.jsonl";
export const SUBAGENT_TRANSCRIPTS_DIR_NAME = "subagents";
export { resolveTranscriptsDir } from "@spiritagent/config/data-paths";

/** Internal IDs name the directory directly; unregistered lookup keys retain their bounded hash. */
export function transcriptSessionDirName(sessionKey: string | undefined): string {
  const trimmed = sessionKey?.trim();
  if (!trimmed) {
    return "unknown";
  }
  return sessionStorageDirectoryName(trimmed);
}

export function resolveTranscriptSessionDir(
  spiritDataDir: string,
  sessionKey: string | undefined,
): string {
  const trimmed = sessionKey?.trim();
  const directory = trimmed
    ? sessionStorageDirectoryName(readSessionStorageKey(spiritDataDir, trimmed) ?? trimmed)
    : "unknown";
  return path.join(resolveTranscriptsDir(spiritDataDir), directory);
}

export function resolveSessionTranscriptFilePath(
  spiritDataDir: string,
  sessionKey: string | undefined,
): string {
  return path.join(
    resolveTranscriptSessionDir(spiritDataDir, sessionKey),
    SESSION_TRANSCRIPT_FILE_NAME,
  );
}

export function resolveSubagentTranscriptFilePath(
  spiritDataDir: string,
  sessionKey: string | undefined,
  subagentSessionId: string,
): string {
  return path.join(
    resolveTranscriptSessionDir(spiritDataDir, sessionKey),
    SUBAGENT_TRANSCRIPTS_DIR_NAME,
    `${sanitizeSessionIdForFilename(subagentSessionId)}.jsonl`,
  );
}

function transcriptLineKey(line: string): string {
  return createHash("sha256").update(line, "utf8").digest("hex").slice(0, 24);
}

/**
 * Line keys of an existing transcript file. A crash can leave a partial last line behind; it
 * is cut off here so the next append starts on a line boundary.
 */
async function readTranscriptLineKeys(filePath: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const complete = text.slice(0, text.lastIndexOf("\n") + 1);
  if (complete.length !== text.length) {
    await truncate(filePath, Buffer.byteLength(complete, "utf8"));
  }
  return complete
    .split("\n")
    .filter((line) => line.length > 0)
    .map(transcriptLineKey);
}

/** Append-only JSONL transcript file. Appends are serialized and write only unseen lines. */
class TranscriptLog {
  private lineKeys: string[] | undefined;
  private appends: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  append(messages: readonly SessionTranscriptMessage[]): Promise<void> {
    const run = (): Promise<void> => this.appendUnseen(messages);
    const result = this.appends.then(run, run);
    this.appends = result.catch(() => {});
    return result;
  }

  private async appendUnseen(messages: readonly SessionTranscriptMessage[]): Promise<void> {
    const lineKeys = (this.lineKeys ??= await readTranscriptLineKeys(this.filePath));
    const lines = messages.map(serializeSessionTranscriptMessage);
    const liveKeys = lines.map(transcriptLineKey);
    const start = transcriptAppendStart(lineKeys, liveKeys);
    if (start >= lines.length) {
      return;
    }
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(
      this.filePath,
      lines
        .slice(start)
        .map((line) => `${line}\n`)
        .join(""),
      "utf8",
    );
    lineKeys.push(...liveKeys.slice(start));
  }
}

export interface SessionTranscriptWriter {
  /** Appends unseen main-session messages and returns the transcript **directory** path. */
  appendSession(input: {
    messages: readonly SessionTranscriptMessage[];
    sessionKey?: string;
  }): Promise<string>;
  /** Appends unseen messages to `{session}/subagents/{subagentSessionId}.jsonl`. */
  appendSubagent(input: {
    messages: readonly SessionTranscriptMessage[];
    sessionKey?: string;
    subagentSessionId: string;
  }): Promise<string>;
}

/**
 * Transcript writer for one runtime. A transcript file only grows: after a compaction shrinks
 * the live history, only the messages the file does not hold yet are appended.
 */
export function createSessionTranscriptWriter(spiritDataDir: string): SessionTranscriptWriter {
  const logs = new Map<string, TranscriptLog>();
  const logFor = (filePath: string): TranscriptLog => {
    let log = logs.get(filePath);
    if (!log) {
      log = new TranscriptLog(filePath);
      logs.set(filePath, log);
    }
    return log;
  };
  return {
    async appendSession({ messages, sessionKey }) {
      const filePath = resolveSessionTranscriptFilePath(spiritDataDir, sessionKey);
      await logFor(filePath).append(messages);
      return path.dirname(filePath);
    },
    async appendSubagent({ messages, sessionKey, subagentSessionId }) {
      const filePath = resolveSubagentTranscriptFilePath(
        spiritDataDir,
        sessionKey,
        subagentSessionId,
      );
      await logFor(filePath).append(messages);
      return filePath;
    },
  };
}

export async function ensureTranscriptSessionDir(
  spiritDataDir: string,
  sessionKey: string | undefined,
): Promise<string> {
  const sessionDir = resolveTranscriptSessionDir(spiritDataDir, sessionKey);
  await mkdir(sessionDir, { recursive: true });
  return sessionDir;
}

export async function deleteTranscriptSessionDir(
  spiritDataDir: string,
  sessionKey: string | undefined,
): Promise<void> {
  const sessionDir = resolveTranscriptSessionDir(spiritDataDir, sessionKey);
  const storageKey = sessionKey ? readSessionStorageKey(spiritDataDir, sessionKey) : undefined;
  await rm(sessionDir, { recursive: true, force: true });
  if (storageKey) await deleteSessionStorageReferences(spiritDataDir, storageKey);
}
