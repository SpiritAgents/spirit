import { createHash, randomUUID } from "node:crypto";
import { realpathSync, renameSync, unlinkSync } from "node:fs";
import { mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import type { SessionDatabase } from "./database.js";

const DIRECTORY = "history-media";
const NAME = /^([a-f0-9]{64})\.[a-z0-9]{1,12}$/u;

function mediaRoot(dataDir: string): string {
  // Ownership is keyed by path, even when callers open the same database through aliases.
  const root = path.join(realpathSync(dataDir), DIRECTORY);
  if (realpathSync(root) !== root) {
    throw new Error("Invalid history media directory.");
  }
  return root;
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Publish complete files only. Registration and removal serialize on the session DB writer. */
export async function saveHistoryMedia(
  db: SessionDatabase,
  dataDir: string,
  sessionId: string,
  bytes: Uint8Array,
  extension: string,
): Promise<string> {
  const name = digest(bytes) + extension.toLowerCase();
  if (!NAME.test(name)) throw new Error("Invalid history media extension.");
  await mkdir(path.resolve(dataDir, DIRECTORY), { recursive: true, mode: 0o700 });
  const root = mediaRoot(dataDir);
  const file = path.join(root, name);
  const staging = path.join(root, randomUUID());
  try {
    await writeFile(staging, bytes, { mode: 0o600, flag: "wx" });
    db.transaction(() => {
      db.run(
        "INSERT OR IGNORE INTO session_media (session_id, path) VALUES (?, ?)",
        sessionId,
        file,
      );
      // Replacing identical bytes also heals an earlier damaged snapshot.
      renameSync(staging, file);
    });
    return file;
  } catch (error) {
    await unlink(staging).catch(() => {});
    throw error;
  }
}

/** Legacy paths remain readable. A damaged snapshot must never silently change an observation. */
export async function readHistoryMedia(
  dataDir: string,
  file: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const directory = path.dirname(file);
  if (path.basename(directory) !== DIRECTORY) return readFile(file, { signal });
  const root = await realpath(dataDir);
  const parent = path.dirname(directory);
  if (parent !== root && (await realpath(parent)) !== root) return readFile(file, { signal });
  if ((await realpath(directory)) !== path.join(root, DIRECTORY)) {
    throw new Error("Invalid history media directory.");
  }
  const bytes = await readFile(file, { signal });
  const match = NAME.exec(path.basename(file));
  if (!match || match[1] !== digest(bytes)) throw new Error("Invalid history media snapshot.");
  return bytes;
}

/** Called after the session deletion commits. A concurrent fork or capture may own the file now. */
export function releaseHistoryMedia(db: SessionDatabase, dataDir: string, files: string[]): void {
  if (!files.length) return;
  db.transaction(() => {
    for (const file of files) {
      if (db.get("SELECT 1 FROM session_media WHERE path = ?", file)) continue;
      try {
        if (NAME.test(path.basename(file)) && path.dirname(file) === mediaRoot(dataDir)) {
          unlinkSync(file);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  });
}
