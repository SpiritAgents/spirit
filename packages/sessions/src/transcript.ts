import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, truncate } from "node:fs/promises";
import path from "node:path";

import {
  serializeSessionTranscriptMessage,
  transcriptAppendStart,
  type SessionTranscriptMessage,
} from "@spiritagent/agent-core";
import { sessionFilesDir, sessionTranscriptPath } from "@spiritagent/config/data-paths";

import {
  captureIdentitySnapshot,
  matchesIdentitySnapshot,
  type IdentitySnapshotNode,
} from "./identity-snapshot.js";
import { assertSessionId } from "./session-id.js";

const MAX_MESSAGE_SNAPSHOT_NODES = 65_536;
const DEFAULT_MAX_CACHED_LOGS = 256;

interface CachedTranscriptMessage {
  line: string;
  key: string;
  snapshot: IdentitySnapshotNode;
}

const serializedMessageCache = new WeakMap<SessionTranscriptMessage, CachedTranscriptMessage>();

/** Directory of a session's agent-readable files, transcript included. */
export function resolveTranscriptSessionDir(spiritDataDir: string, sessionId: string): string {
  return sessionFilesDir(spiritDataDir, assertSessionId(sessionId));
}

export function resolveSessionTranscriptFilePath(spiritDataDir: string, sessionId: string): string {
  return sessionTranscriptPath(spiritDataDir, assertSessionId(sessionId));
}

function transcriptLineKey(line: string): string {
  return createHash("sha256").update(line, "utf8").digest("hex").slice(0, 24);
}

function serializeAndKeyMessage(message: SessionTranscriptMessage): { line: string; key: string } {
  const cached = serializedMessageCache.get(message);
  if (cached && matchesIdentitySnapshot(message, cached.snapshot)) {
    return cached;
  }
  const line = serializeSessionTranscriptMessage(message);
  const key = transcriptLineKey(line);
  const snapshot = captureIdentitySnapshot(message, { remaining: MAX_MESSAGE_SNAPSHOT_NODES });
  if (snapshot) {
    serializedMessageCache.set(message, { line, key, snapshot });
  } else {
    serializedMessageCache.delete(message);
  }
  return { line, key };
}

/**
 * Line keys of an existing transcript file. A crash can leave a partial last line behind; it
 * is cut off here so the next append starts on a line boundary.
 */
async function readTranscriptLineKeys(filePath: string): Promise<{
  keys: string[];
  exists: boolean;
}> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { keys: [], exists: false };
    }
    throw error;
  }
  const complete = text.slice(0, text.lastIndexOf("\n") + 1);
  if (complete.length !== text.length) {
    await truncate(filePath, Buffer.byteLength(complete, "utf8"));
  }
  const keys: string[] = [];
  if (complete.length > 0) {
    for (const line of complete.split("\n")) {
      if (line.length > 0) {
        keys.push(transcriptLineKey(line));
      }
    }
  }
  return { keys, exists: true };
}

/** Append-only JSONL transcript file. Appends are serialized and write only unseen lines. */
class TranscriptLog {
  private lineKeys: string[] | undefined;
  private dirEnsured = false;
  private appends: Promise<void> = Promise.resolve();
  private activeAppends = 0;
  evictWhenIdle = false;

  constructor(
    private readonly filePath: string,
    private readonly onIdleEvict: () => void,
  ) {}

  get isActive(): boolean {
    return this.activeAppends > 0;
  }

  append(messages: readonly SessionTranscriptMessage[]): Promise<void> {
    this.activeAppends += 1;
    const run = (): Promise<void> => this.appendUnseen(messages);
    const result = this.appends.then(run, run);
    this.appends = result.catch(() => {});
    return result.finally(() => {
      this.activeAppends -= 1;
      if (this.activeAppends === 0 && this.evictWhenIdle) {
        this.onIdleEvict();
      }
    });
  }

  private async ensureDirectory(): Promise<void> {
    if (this.dirEnsured) {
      return;
    }
    await mkdir(path.dirname(this.filePath), { recursive: true });
    this.dirEnsured = true;
  }

  private async appendUnseen(messages: readonly SessionTranscriptMessage[]): Promise<void> {
    if (this.lineKeys === undefined) {
      const loaded = await readTranscriptLineKeys(this.filePath);
      this.lineKeys = loaded.keys;
      if (loaded.exists) {
        this.dirEnsured = true;
      }
    }
    const lineKeys = this.lineKeys;
    const count = messages.length;
    if (count === 0) {
      return;
    }

    const entries: Array<{ line: string; key: string }> = [];
    const liveKeys: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const entry = serializeAndKeyMessage(messages[index]!);
      entries.push(entry);
      liveKeys.push(entry.key);
    }

    const start = transcriptAppendStart(lineKeys, liveKeys);
    if (start >= count) {
      return;
    }

    let chunk = "";
    for (let index = start; index < count; index += 1) {
      chunk += `${entries[index]!.line}\n`;
    }

    await this.ensureDirectory();
    try {
      await appendFile(this.filePath, chunk, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        // The directory was removed externally after `dirEnsured` was set; recreate and retry once.
        this.dirEnsured = false;
        await this.ensureDirectory();
        await appendFile(this.filePath, chunk, "utf8");
      } else {
        throw error;
      }
    }
    for (let index = start; index < count; index += 1) {
      lineKeys.push(liveKeys[index]!);
    }
  }
}

export interface SessionTranscriptWriter {
  /** Appends unseen session messages and returns the transcript **directory** path. */
  appendSession(input: {
    messages: readonly SessionTranscriptMessage[];
    sessionId: string;
  }): Promise<string>;
  /** Evicts cached transcript state for a closed or deleted session. */
  evictSession(sessionId: string): void;
}

export interface SessionTranscriptWriterOptions {
  /** Maximum number of idle session logs retained in memory. Defaults to 256. */
  maxCachedSessions?: number;
}

/**
 * Transcript writer for one runtime. A transcript file only grows: after a compaction shrinks
 * the live history, only the messages the file does not hold yet are appended.
 */
export function createSessionTranscriptWriter(
  spiritDataDir: string,
  options: SessionTranscriptWriterOptions = {},
): SessionTranscriptWriter {
  const maxCachedSessions = Math.max(1, options.maxCachedSessions ?? DEFAULT_MAX_CACHED_LOGS);
  const logs = new Map<string, TranscriptLog>();

  const evictOldestIdle = (): void => {
    if (logs.size < maxCachedSessions) {
      return;
    }
    for (const [key, entry] of logs) {
      if (!entry.isActive) {
        logs.delete(key);
        if (logs.size < maxCachedSessions) {
          return;
        }
      }
    }
  };

  const logFor = (filePath: string): TranscriptLog => {
    const existing = logs.get(filePath);
    if (existing) {
      existing.evictWhenIdle = false;
      // Refresh LRU recency.
      logs.delete(filePath);
      logs.set(filePath, existing);
      return existing;
    }
    evictOldestIdle();
    const log = new TranscriptLog(filePath, () => {
      if (logs.get(filePath) === log) {
        logs.delete(filePath);
      }
    });
    logs.set(filePath, log);
    return log;
  };

  return {
    async appendSession({ messages, sessionId }) {
      const filePath = resolveSessionTranscriptFilePath(spiritDataDir, sessionId);
      await logFor(filePath).append(messages);
      return path.dirname(filePath);
    },
    evictSession(sessionId) {
      const filePath = resolveSessionTranscriptFilePath(spiritDataDir, sessionId);
      const log = logs.get(filePath);
      if (!log) {
        return;
      }
      if (log.isActive) {
        log.evictWhenIdle = true;
      } else {
        logs.delete(filePath);
      }
    },
  };
}
