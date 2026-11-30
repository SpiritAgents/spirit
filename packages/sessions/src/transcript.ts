import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, truncate } from "node:fs/promises";
import path from "node:path";

import {
  serializeSessionTranscriptMessage,
  transcriptAppendStart,
  type SessionTranscriptMessage,
} from "@spiritagent/agent-core";
import {
  sessionFilesDir,
  sessionSubagentTranscriptsDir,
  sessionTranscriptPath,
} from "@spiritagent/config/data-paths";

import { sanitizeSessionIdForFilename } from "@spiritagent/tools/spirit-filename-sanitize";
import { assertSessionId } from "./session-id.js";

/** Directory of a session's agent-readable files, transcript included. */
export function resolveTranscriptSessionDir(spiritDataDir: string, sessionId: string): string {
  return sessionFilesDir(spiritDataDir, assertSessionId(sessionId));
}

export function resolveSessionTranscriptFilePath(spiritDataDir: string, sessionId: string): string {
  return sessionTranscriptPath(spiritDataDir, assertSessionId(sessionId));
}

export function resolveSubagentTranscriptFilePath(
  spiritDataDir: string,
  sessionId: string,
  subagentSessionId: string,
): string {
  return path.join(
    sessionSubagentTranscriptsDir(spiritDataDir, assertSessionId(sessionId)),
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
    sessionId: string;
  }): Promise<string>;
  /** Appends unseen messages to `{session}/subagents/{subagentSessionId}.jsonl`. */
  appendSubagent(input: {
    messages: readonly SessionTranscriptMessage[];
    sessionId: string;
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
    async appendSession({ messages, sessionId }) {
      const filePath = resolveSessionTranscriptFilePath(spiritDataDir, sessionId);
      await logFor(filePath).append(messages);
      return path.dirname(filePath);
    },
    async appendSubagent({ messages, sessionId, subagentSessionId }) {
      const filePath = resolveSubagentTranscriptFilePath(
        spiritDataDir,
        sessionId,
        subagentSessionId,
      );
      await logFor(filePath).append(messages);
      return filePath;
    },
  };
}
