import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

import { withFileWriteLock } from "@spiritagent/config/write-lock";

import { isProcessAlive } from "./instance-registry.js";

const DAY = 86_400_000;
const RETENTION = 7 * DAY;
const FILE_LIMIT = 4_000_000;
const DIRECTORY_LIMIT = 100_000_000;
const writers = new Map<string, StreamLog>();

/** One serialized, bounded write queue per daemon data directory. Never await it on the model path. */
export class StreamLog {
  private tail = Promise.resolve();
  private queued = 0;
  private current?: { path: string; size: number; day: number };

  constructor(private readonly directory: string) {}

  append(line: string) {
    const bytes = Buffer.byteLength(line);
    if (bytes > 64_000 || this.queued + bytes > FILE_LIMIT) return;
    this.queued += bytes;
    this.tail = this.tail.then(async () => {
      try {
        const now = Date.now();
        const day = Math.floor(now / DAY);
        let file = this.current;
        if (!file || file.day !== day || file.size + bytes > FILE_LIMIT) {
          file = await this.rotate(now);
          if (!file) return;
          this.current = file;
        }
        const handle = await open(
          file.path,
          constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0),
        );
        try {
          await handle.writeFile(line);
          file.size += bytes;
        } finally {
          await handle.close();
        }
      } catch {
        // A partial write invalidates the size estimate. Retire the file on the next append.
        if (this.current) this.current.size = FILE_LIMIT;
      } finally {
        this.queued -= bytes;
      }
    });
  }

  flush() {
    return this.tail;
  }

  private async rotate(now: number) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    return withFileWriteLock(join(this.directory, ".rotate.lock"), async () => {
      if (this.current) {
        const { path } = this.current;
        try {
          await rename(path, path.replace(/\.jsonl$/, "-closed.jsonl"));
        } catch (error) {
          // An idle daemon can outlive the retention period of its last file.
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        delete this.current;
      }

      // Appends run outside this lock. Reserve the entire growth allowance of
      // every live writer before deciding which inactive files can be retained.
      const names = await readdir(this.directory);
      const inactive = [];
      let reserved = FILE_LIMIT;
      for (const name of names.sort().reverse()) {
        const match = /^stream-(\d{13})-(\d+)(?:-[a-f0-9-]{36})?(-closed)?\.jsonl$/.exec(name);
        if (!match) continue;
        const [, startedAt, pid, closed] = match;
        const path = join(this.directory, name);
        const { size, mtimeMs } = await stat(path);
        if (!closed && now - Number(startedAt) < RETENTION && isProcessAlive(Number(pid))) {
          reserved += Math.max(FILE_LIMIT, size);
        } else if (now - mtimeMs >= RETENTION) {
          await unlink(path);
        } else {
          inactive.push({ path, size });
        }
      }
      if (reserved > DIRECTORY_LIMIT) return;
      for (const { path, size } of inactive) {
        if (reserved + size > DIRECTORY_LIMIT) await unlink(path);
        else reserved += size;
      }

      const path = join(this.directory, `stream-${now}-${process.pid}-${randomUUID()}.jsonl`);
      const handle = await open(path, "wx", 0o600);
      await handle.close();
      return { path, size: 0, day: Math.floor(now / DAY) };
    });
  }
}

export function streamLog(dataDir: string) {
  const directory = join(dataDir, "logs", "stream-diagnostics");
  let writer = writers.get(directory);
  if (!writer) {
    writer = new StreamLog(directory);
    writers.set(directory, writer);
  }
  return writer;
}
