/**
 * Hand a restart to a process that outlives the preview.
 *
 * A command started from Spirit is a descendant of the Desktop or daemon that it wants to replace,
 * and dies with it. The handoff leaves that process tree, waits until no thread would lose work and
 * replaces the preview. The new Desktop then resumes the threads that asked for it.
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { writeJsonAtomic } from "@spiritagent/config/atomic-file";

const restartFile = (profile) => path.join(profile.root, "restart.json");

export function readRestart(profile) {
  try {
    return JSON.parse(readFileSync(restartFile(profile), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

export const writeRestart = (profile, request) =>
  writeJsonAtomic(restartFile(profile), request, { mode: 0o600 });

export const clearRestart = (profile) => rmSync(restartFile(profile), { force: true });

export function ancestorPids(pid = process.pid) {
  const { stdout, status, error } = spawnSync("/bin/ps", ["-axo", "pid=,ppid="], {
    encoding: "utf8",
  });
  if (error) throw error;
  if (status !== 0) throw new Error("Cannot inspect the process tree");
  const parents = new Map(
    stdout
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number)),
  );
  const ancestors = new Set();
  for (let next = parents.get(pid); next > 1 && !ancestors.has(next); next = parents.get(next)) {
    ancestors.add(next);
  }
  return ancestors;
}

/** Start the handoff in its own session, and return only after it has loaded all of its code. */
export async function spawnHandoff(profile, script, id, cwd) {
  mkdirSync(profile.root, { recursive: true, mode: 0o700 });
  const log = openSync(path.join(profile.root, "restart.log"), "a", 0o600);
  const child = spawn(process.execPath, [script, "handoff", id], {
    cwd,
    detached: true,
    stdio: ["ignore", log, log, "ipc"],
  });
  closeSync(log);
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("message", resolve);
    child.once("exit", (code) => reject(new Error(`Restart handoff exited with code ${code}`)));
  });
  child.removeAllListeners("exit");
  child.disconnect();
  child.unref();
}

/**
 * Wait for two idle samples in a row, so a queued prompt can start between turns.
 * Returns false when the request was replaced or cancelled, or the preview was closed.
 */
export async function waitForIdle({ isCurrent, activeThreads, intervalMs = 1000 }) {
  let idle = 0;
  for (;;) {
    if (!isCurrent()) return false;
    const active = await activeThreads();
    if (active === undefined) return false;
    idle = active === 0 ? idle + 1 : 0;
    if (idle === 2) return isCurrent();
    await delay(intervalMs);
  }
}
