import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, type FileHandle } from "node:fs/promises";
import path from "node:path";

import {
  isBackgroundTaskTerminal,
  type BackgroundTaskCreateInput,
  type BackgroundTaskRecord,
  type BackgroundTaskStore,
} from "@spiritagent/agent-core";
import { serializeByPath } from "@spiritagent/config/atomic-file";

import { BACKGROUND_TASK_ID_PATTERN } from "../background-task-path.js";
import { sessionTaskOutputsDir } from "./paths.js";
import { openSessionStore, type SessionStore } from "./session-store.js";

const MAX_OPEN_APPEND_HANDLES = 8;
const IDLE_APPEND_HANDLE_CLOSE_MS = 250;

const taskStatuses = new Set([
  "starting",
  "running",
  "blocked",
  "waiting-for-background",
  "completed",
  "failed",
  "stopped",
  "interrupted",
]);

function isTaskRecord(value: unknown): value is BackgroundTaskRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const strings = [
    "id",
    "ownerSessionId",
    "runtimeId",
    "toolCallId",
    "input",
    "argumentsJson",
    "outputPath",
  ];
  const numbers = ["startedAtUnixMs", "updatedAtUnixMs", "elapsedMs"];
  if (
    record.version !== 1 ||
    !strings.every((key) => typeof record[key] === "string") ||
    !numbers.every(
      (key) => typeof record[key] === "number" && Number.isFinite(record[key]) && record[key] >= 0,
    ) ||
    !BACKGROUND_TASK_ID_PATTERN.test(String(record.id)) ||
    record.kind !== "execute" ||
    typeof record.background !== "boolean" ||
    typeof record.status !== "string" ||
    !taskStatuses.has(record.status)
  )
    return false;
  if (typeof record.owner !== "object" || record.owner === null || Array.isArray(record.owner))
    return false;
  const owner = record.owner as Record<string, unknown>;
  if (
    typeof owner.id !== "string" ||
    !owner.id ||
    typeof owner.pid !== "number" ||
    !Number.isInteger(owner.pid) ||
    owner.pid <= 0
  )
    return false;
  for (const key of [
    "parentTaskId",
    "error",
    "sessionId",
    "sessionTranscript",
    "worktreePath",
    "worktreeBranch",
    "terminalEventId",
  ]) {
    if (record[key] !== undefined && typeof record[key] !== "string") return false;
  }
  for (const key of ["endedAtUnixMs", "exitCode"]) {
    if (
      record[key] !== undefined &&
      (typeof record[key] !== "number" || !Number.isFinite(record[key]))
    )
      return false;
  }
  for (const key of ["elapsedApproximate", "notificationDelivered"]) {
    if (record[key] !== undefined && typeof record[key] !== "boolean") return false;
  }
  return true;
}

/**
 * Returns the last `maxCodePoints` Unicode code points of `text` by scanning backward over
 * UTF-16 code units, keeping surrogate pairs intact without allocating an intermediate array.
 */
function sliceLastCodePoints(text: string, maxCodePoints: number): string {
  if (text.length <= maxCodePoints) {
    return text;
  }
  let index = text.length;
  let remaining = maxCodePoints;
  while (index > 0 && remaining > 0) {
    index -= 1;
    const code = text.charCodeAt(index);
    if (code >= 0xdc00 && code <= 0xdfff && index > 0) {
      const prev = text.charCodeAt(index - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) {
        index -= 1;
      }
    }
    remaining -= 1;
  }
  return index === 0 ? text : text.slice(index);
}

/** Writes all UTF-8 bytes using `write(2)` (position=null) so `O_APPEND` is honored on all OSes. */
async function writeAllUtf8(handle: FileHandle, text: string): Promise<void> {
  if (text.length === 0) {
    return;
  }
  const buffer = Buffer.from(text, "utf8");
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, null);
    if (bytesWritten <= 0) {
      throw new Error("Short write to background task output log.");
    }
    offset += bytesWritten;
  }
}

interface CachedTaskMeta {
  outputPath: string;
  terminal: boolean;
}

interface PooledAppendHandle {
  outputPath: string;
  handle: FileHandle;
  dev: bigint;
  ino: bigint;
  timer?: ReturnType<typeof setTimeout>;
}

export interface SessionBackgroundTaskStoreOptions {
  spiritDataDir: string;
  ownerSessionId: string;
  owner: BackgroundTaskRecord["owner"];
}

/**
 * Background task records of one session in the session database. Task output stays in
 * append-only files the agent can read.
 */
export class SessionBackgroundTaskStore implements BackgroundTaskStore {
  /** Directory of the session's task output files. */
  readonly directory: string;
  private readonly store: SessionStore;
  private readonly taskMetaCache = new Map<string, CachedTaskMeta>();
  private lastTaskVersion = -1;
  private lastDataVersion = -1;
  private readonly openHandles = new Map<string, PooledAppendHandle>();
  private readonly pendingCloses = new Set<Promise<void>>();
  private unregisterDeleteHook: (() => void) | undefined;

  constructor(private readonly options: SessionBackgroundTaskStoreOptions) {
    if (!options.ownerSessionId.trim()) throw new Error("Background tasks require a session ID.");
    this.store = openSessionStore(options.spiritDataDir);
    this.directory = sessionTaskOutputsDir(options.spiritDataDir, options.ownerSessionId);
  }

  private outputPath(record: Pick<BackgroundTaskRecord, "id" | "kind">): string {
    if (!BACKGROUND_TASK_ID_PATTERN.test(record.id)) {
      throw new Error(`Invalid task ID: ${record.id}`);
    }
    return path.join(this.directory, `${record.kind}-${record.id}.log`);
  }

  private validateRecord(value: unknown, expectedId: string): BackgroundTaskRecord {
    if (!isTaskRecord(value)) throw new Error(`Invalid background task record: ${expectedId}`);
    if (
      value.id !== expectedId ||
      value.ownerSessionId !== this.options.ownerSessionId ||
      value.outputPath !== this.outputPath(value)
    )
      throw new Error(`Background task identity or path mismatch: ${expectedId}`);
    return value;
  }

  private readRecord(id: string): BackgroundTaskRecord {
    if (!BACKGROUND_TASK_ID_PATTERN.test(id)) throw new Error(`Invalid task ID: ${id}`);
    const record = this.store.getBackgroundTask(this.options.ownerSessionId, id);
    if (!record) throw new Error(`Unknown background task: ${id}`);
    return this.validateRecord(record, id);
  }

  private syncTaskMetaCacheVersion(): void {
    const taskVersion = this.store.getBackgroundTaskVersion();
    const dataVersion = this.store.getDataVersion();
    if (this.lastTaskVersion !== taskVersion || this.lastDataVersion !== dataVersion) {
      this.taskMetaCache.clear();
      this.lastTaskVersion = taskVersion;
      this.lastDataVersion = dataVersion;
    }
  }

  private resolveTaskMeta(taskId: string): CachedTaskMeta {
    if (!BACKGROUND_TASK_ID_PATTERN.test(taskId)) {
      throw new Error(`Invalid task ID: ${taskId}`);
    }
    this.syncTaskMetaCacheVersion();
    const cached = this.taskMetaCache.get(taskId);
    if (cached) {
      return cached;
    }
    const record = this.readRecord(taskId);
    const meta: CachedTaskMeta = {
      outputPath: record.outputPath,
      terminal: isBackgroundTaskTerminal(record.status),
    };
    this.taskMetaCache.set(taskId, meta);
    return meta;
  }

  private syncDeleteHook(): void {
    const hasActiveResources = this.openHandles.size > 0 || this.pendingCloses.size > 0;
    if (hasActiveResources && !this.unregisterDeleteHook) {
      this.unregisterDeleteHook = this.store.registerBeforeDeleteHook(
        this.options.ownerSessionId,
        () => this.close(),
      );
    } else if (!hasActiveResources && this.unregisterDeleteHook) {
      this.unregisterDeleteHook();
      this.unregisterDeleteHook = undefined;
    }
  }

  private trackPendingClose(operation: Promise<void>): Promise<void> {
    this.pendingCloses.add(operation);
    this.syncDeleteHook();
    const remove = () => {
      this.pendingCloses.delete(operation);
      this.syncDeleteHook();
    };
    void operation.then(remove, remove);
    return operation;
  }

  /**
   * Acquires or reuses a pooled append handle. Must be called inside `serializeByPath(outputPath)`.
   */
  private async acquireAppendHandle(taskId: string, outputPath: string): Promise<FileHandle> {
    const existing = this.openHandles.get(taskId);
    if (existing) {
      let matchesCurrentFile = false;
      try {
        const info = await lstat(outputPath, { bigint: true });
        matchesCurrentFile =
          !info.isSymbolicLink() &&
          info.dev === existing.dev &&
          (existing.ino === 0n || info.ino === existing.ino);
      } catch (error) {
        await this.closePooledHandle(taskId).catch(() => {});
        throw error;
      }
      if (matchesCurrentFile) {
        if (existing.timer) {
          clearTimeout(existing.timer);
          existing.timer = undefined;
        }
        // Refresh LRU recency.
        this.openHandles.delete(taskId);
        this.openHandles.set(taskId, existing);
        return existing.handle;
      }
      await this.closePooledHandle(taskId).catch(() => {});
    }

    if (this.openHandles.size >= MAX_OPEN_APPEND_HANDLES) {
      const oldest = this.openHandles.entries().next().value;
      if (oldest) {
        const [evictTaskId, evictEntry] = oldest;
        this.openHandles.delete(evictTaskId);
        if (evictEntry.timer) {
          clearTimeout(evictEntry.timer);
          evictEntry.timer = undefined;
        }
        // Serialize eviction close against any in-flight write on the evicted task's path.
        const closePromise = serializeByPath(evictEntry.outputPath, async () => {
          await evictEntry.handle.close().catch(() => {});
        });
        this.trackPendingClose(closePromise);
      }
    }

    const handle = await open(
      outputPath,
      constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0),
    );
    let dev = 0n;
    let ino = 0n;
    try {
      const info = await handle.stat({ bigint: true });
      dev = info.dev;
      ino = info.ino;
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
    this.openHandles.set(taskId, { outputPath, handle, dev, ino });
    this.syncDeleteHook();
    return handle;
  }

  /**
   * Arms an unref'd auto-close timer for an idle pooled handle.
   * Must be called inside `serializeByPath(outputPath)` after a write completes.
   */
  private scheduleIdleClose(taskId: string): void {
    const entry = this.openHandles.get(taskId);
    if (!entry) {
      return;
    }
    if (entry.timer) {
      clearTimeout(entry.timer);
    }
    const timer = setTimeout(() => {
      const closePromise = serializeByPath(entry.outputPath, async () => {
        const live = this.openHandles.get(taskId);
        if (live === entry && live.timer === timer) {
          this.openHandles.delete(taskId);
          live.timer = undefined;
          await live.handle.close().catch(() => {});
        }
      });
      this.trackPendingClose(closePromise);
    }, IDLE_APPEND_HANDLE_CLOSE_MS);
    timer.unref();
    entry.timer = timer;
  }

  /**
   * Removes and closes a pooled append handle, optionally syncing it first.
   * Must be called inside `serializeByPath(outputPath)`.
   */
  private async closePooledHandle(
    taskId: string,
    options: { sync?: boolean } = {},
  ): Promise<boolean> {
    const entry = this.openHandles.get(taskId);
    if (!entry) {
      return false;
    }
    this.openHandles.delete(taskId);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    const closeOp = (async () => {
      try {
        if (options.sync) {
          await entry.handle.sync();
        }
      } finally {
        await entry.handle.close();
      }
    })();
    await this.trackPendingClose(closeOp);
    return true;
  }

  /** Flushes and closes all pooled append handles held by this store. */
  async close(): Promise<void> {
    this.taskMetaCache.clear();
    this.lastTaskVersion = -1;
    this.lastDataVersion = -1;
    const entries = [...this.openHandles.entries()];
    await Promise.all(
      entries.map(([taskId, entry]) =>
        serializeByPath(entry.outputPath, async () => {
          const live = this.openHandles.get(taskId);
          if (live === entry) {
            await this.closePooledHandle(taskId);
          }
        }).catch(() => {}),
      ),
    );
    while (this.pendingCloses.size > 0) {
      await Promise.allSettled(this.pendingCloses);
    }
    this.syncDeleteHook();
  }

  /** Removes a task record and closes any pooled append handle for it. */
  async delete(taskId: string): Promise<void> {
    if (!BACKGROUND_TASK_ID_PATTERN.test(taskId)) {
      throw new Error(`Invalid task ID: ${taskId}`);
    }
    const cached = this.taskMetaCache.get(taskId);
    const openEntry = this.openHandles.get(taskId);
    const outputPath = openEntry?.outputPath ?? cached?.outputPath;
    if (outputPath) {
      await serializeByPath(outputPath, async () => {
        await this.closePooledHandle(taskId).catch(() => {});
        this.taskMetaCache.delete(taskId);
        this.store.deleteBackgroundTask(this.options.ownerSessionId, taskId);
      });
      return;
    }
    this.taskMetaCache.delete(taskId);
    this.store.deleteBackgroundTask(this.options.ownerSessionId, taskId);
  }

  async create(input: BackgroundTaskCreateInput): Promise<BackgroundTaskRecord> {
    if (input.ownerSessionId !== this.options.ownerSessionId)
      throw new Error("Task session mismatch.");
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (;;) {
      const id = `task_${randomBytes(6).toString("hex")}`;
      const now = Date.now();
      const record: BackgroundTaskRecord = {
        ...input,
        version: 1,
        id,
        owner: { ...this.options.owner },
        status: "starting",
        background: false,
        outputPath: this.outputPath({ id, kind: input.kind }),
        startedAtUnixMs: now,
        updatedAtUnixMs: now,
        elapsedMs: 0,
      };
      // The row reserves the ID; the output file is created only for the winner.
      if (!this.store.insertBackgroundTask(this.options.ownerSessionId, record)) continue;
      try {
        const output = await open(record.outputPath, "wx", 0o600);
        await output.close();
      } catch (error) {
        this.store.deleteBackgroundTask(this.options.ownerSessionId, id);
        throw error;
      }
      this.syncTaskMetaCacheVersion();
      this.taskMetaCache.set(record.id, { outputPath: record.outputPath, terminal: false });
      return record;
    }
  }

  async save(record: BackgroundTaskRecord): Promise<void> {
    const snapshot = structuredClone(this.validateRecord(record, record.id));
    return serializeByPath(snapshot.outputPath, async () => {
      const terminal = isBackgroundTaskTerminal(snapshot.status);
      if (terminal) {
        const closedPooled = await this.closePooledHandle(snapshot.id, { sync: true });
        if (!closedPooled) {
          const output = await open(
            snapshot.outputPath,
            constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0),
          );
          try {
            await output.sync();
          } finally {
            await output.close();
          }
        }
      } else {
        // Flush/release any pooled handle before persisting state transitions so external readers
        // and Windows file operations never observe a lingering write handle.
        await this.closePooledHandle(snapshot.id);
      }
      try {
        this.store.transaction(() => {
          const previous = this.readRecord(record.id);
          if (
            previous.owner.id !== snapshot.owner.id ||
            previous.toolCallId !== snapshot.toolCallId ||
            previous.kind !== snapshot.kind ||
            previous.runtimeId !== snapshot.runtimeId
          )
            throw new Error(`Cannot change task identity: ${record.id}`);
          if (
            isBackgroundTaskTerminal(previous.status) &&
            (snapshot.status !== previous.status ||
              snapshot.terminalEventId !== previous.terminalEventId)
          )
            throw new Error(`Task ${record.id} is already ${previous.status}.`);
          if (snapshot.elapsedMs < previous.elapsedMs)
            throw new Error("Task elapsed time cannot decrease.");
          if (previous.notificationDelivered && !snapshot.notificationDelivered) {
            throw new Error("A delivered task notification cannot become pending.");
          }
          this.store.updateBackgroundTask(this.options.ownerSessionId, snapshot);
        });
      } catch (error) {
        this.taskMetaCache.delete(record.id);
        throw error;
      }
      this.syncTaskMetaCacheVersion();
      this.taskMetaCache.set(record.id, {
        outputPath: snapshot.outputPath,
        terminal,
      });
    });
  }

  async appendOutput(taskId: string, text: string): Promise<void> {
    const meta = this.resolveTaskMeta(taskId);
    if (meta.terminal) {
      throw new Error(`Task ${taskId} has finished.`);
    }
    return serializeByPath(meta.outputPath, async () => {
      const current = this.resolveTaskMeta(taskId);
      if (current.terminal) {
        throw new Error(`Task ${taskId} has finished.`);
      }
      const handle = await this.acquireAppendHandle(taskId, current.outputPath);
      try {
        await writeAllUtf8(handle, text);
        this.scheduleIdleClose(taskId);
      } catch (error) {
        await this.closePooledHandle(taskId).catch(() => {});
        throw error;
      }
    });
  }

  async readOutputTail(taskId: string, maxChars: number): Promise<string> {
    if (!Number.isSafeInteger(maxChars) || maxChars < 1) {
      throw new Error("Output tail size must be a positive integer.");
    }
    const meta = this.resolveTaskMeta(taskId);
    return serializeByPath(meta.outputPath, async () => {
      // Close any pooled write handle so all appended bytes are visible and no write FD lingers.
      await this.closePooledHandle(taskId);
      const handle = await open(meta.outputPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const { size } = await handle.stat();
        const start = Math.max(0, size - Math.min(maxChars, Number.MAX_SAFE_INTEGER / 4) * 4);
        const buffer = Buffer.alloc(size - start);
        let read = 0;
        while (read < buffer.length) {
          const { bytesRead } = await handle.read(buffer, read, buffer.length - read, start + read);
          if (bytesRead === 0) break;
          read += bytesRead;
        }
        let offset = 0;
        if (start > 0) {
          while (offset < read && (buffer[offset]! & 0xc0) === 0x80) offset += 1;
        }
        return sliceLastCodePoints(buffer.subarray(offset, read).toString("utf8"), maxChars);
      } finally {
        await handle.close();
      }
    });
  }

  async list(): Promise<BackgroundTaskRecord[]> {
    return this.store
      .listBackgroundTasks(this.options.ownerSessionId)
      .map((record) => this.validateRecord(record, record.id));
  }

  async recoverInterrupted(
    isOwnerAlive: (owner: BackgroundTaskRecord["owner"]) => Promise<boolean>,
  ): Promise<BackgroundTaskRecord[]> {
    const recovered: BackgroundTaskRecord[] = [];
    for (const record of await this.list()) {
      if (isBackgroundTaskTerminal(record.status) || (await isOwnerAlive(record.owner))) continue;
      const interrupted: BackgroundTaskRecord = {
        ...record,
        status: "interrupted",
        endedAtUnixMs: record.updatedAtUnixMs,
        elapsedApproximate: true,
        terminalEventId: `${record.id}:interrupted`,
        notificationDelivered: false,
      };
      delete interrupted.exitCode;
      await this.save(interrupted);
      recovered.push(interrupted);
    }
    return recovered;
  }
}
