import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";

export interface WriteFileAtomicOptions {
  /**
   * Permission bits for the written file. When omitted, an existing target keeps its
   * current mode and a new file gets the default creation mode.
   */
  mode?: number;
}

export interface WriteJsonAtomicOptions extends WriteFileAtomicOptions {
  /** Two-space indentation; defaults to true. */
  pretty?: boolean;
}

/**
 * Replaces `filePath` with `data` through a uniquely named temporary file in the same
 * directory, so readers and crashes only ever observe the previous or the complete new
 * content. Writes go through an existing symlink to the file it points at.
 */
export async function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
  options: WriteFileAtomicOptions = {},
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const existing = await resolveExistingTarget(filePath);
  const target = existing?.path ?? filePath;
  // Windows has no POSIX mode bits to carry over from the replaced file.
  const inheritedMode = process.platform === "win32" ? undefined : existing?.mode;
  const temporary = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(temporary, "wx", options.mode ?? inheritedMode ?? 0o666);
  try {
    try {
      await handle.writeFile(data);
      // The creation mode is filtered by the umask, which could drop bits the replaced
      // file had.
      if (options.mode === undefined && inheritedMode !== undefined) {
        await handle.chmod(inheritedMode);
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function writeJsonAtomic(
  filePath: string,
  value: unknown,
  options: WriteJsonAtomicOptions = {},
): Promise<void> {
  const { pretty = true, ...fileOptions } = options;
  const text = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  await writeFileAtomic(filePath, `${text}\n`, fileOptions);
}

async function resolveExistingTarget(
  filePath: string,
): Promise<{ path: string; mode: number } | undefined> {
  try {
    const info = await lstat(filePath);
    if (!info.isSymbolicLink()) {
      return { path: filePath, mode: info.mode & 0o777 };
    }
    const resolved = await realpath(filePath);
    return { path: resolved, mode: (await stat(resolved)).mode & 0o777 };
  } catch (error) {
    // Covers a missing file and a dangling symlink; the latter is replaced by a regular file.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

const serializedTails = new Map<string, Promise<void>>();

/**
 * Runs `work` after every earlier call for the same file in this process has settled, so
 * read-modify-write sequences on one file cannot interleave. Not reentrant: calling it
 * again for the same file from inside `work` never resolves. Other processes are not
 * excluded.
 */
export function serializeByPath<T>(filePath: string, work: () => Promise<T>): Promise<T> {
  const key = path.resolve(filePath);
  const run = (serializedTails.get(key) ?? Promise.resolve()).then(work);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  serializedTails.set(key, tail);
  void tail.then(() => {
    if (serializedTails.get(key) === tail) serializedTails.delete(key);
  });
  return run;
}
