import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type { WebContents } from "electron";

import {
  defaultShellForPty,
  shellDisplayNameForResolvedShell,
} from "@spiritagent/process/default-terminal-shell";

const require = createRequire(import.meta.url);

const PTY_OUTPUT_FLUSH_INTERVAL_MS = 12;
const PTY_OUTPUT_FLUSH_MAX_CHARS = 64 * 1024;
const PTY_BACKPRESSURE_HIGH_WATERMARK_CHARS = 256 * 1024;
const PTY_PROCESS_TITLE_MIN_INTERVAL_MS = 2_000;
const PTY_PROCESS_TITLE_ACTIVITY_DEBOUNCE_MS = 250;
export const DEFAULT_PTY_COLS = 80;
export const DEFAULT_PTY_ROWS = 24;

export function clampPtyCols(raw: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_PTY_COLS;
  }
  return Math.max(2, Math.min(512, Math.floor(raw)));
}

export function clampPtyRows(raw: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_PTY_ROWS;
  }
  return Math.max(1, Math.min(256, Math.floor(raw)));
}

type PtySpawner = Pick<typeof import("node-pty"), "spawn">;

type PtySession = {
  webContentsId: number;
  kill: () => void;
  resize: (cols: number, rows: number) => void;
  write: (data: string) => void;
};

function formatPtyProcessTitle(raw: string): string {
  const base = path.basename(raw.trim());
  if (!base) {
    return raw.trim();
  }
  if (process.platform === "win32" && base.toLowerCase().endsWith(".exe")) {
    return base.slice(0, -4);
  }
  return base;
}

function resolveValidatedCwd(raw: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) {
    throw new Error("cwd is not a valid directory");
  }
  const resolved = path.resolve(trimmed);
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(resolved);
  } catch {
    throw new Error("cwd is not a valid directory");
  }
  if (!stat.isDirectory()) {
    throw new Error("cwd is not a valid directory");
  }
  return resolved;
}

function buildPtyEnv(extra?: Record<string, string>): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      merged[key] = value;
    }
  }
  if (!merged.COLORTERM) {
    merged.COLORTERM = "truecolor";
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (typeof value === "string") {
        merged[key] = value;
      }
    }
  }
  return merged;
}

function loadPtyModule(): typeof import("node-pty") {
  return require("node-pty") as typeof import("node-pty");
}

export class WorkspacePtyManager {
  private readonly sessions = new Map<string, PtySession>();
  private readonly loadPty: () => PtySpawner;

  constructor(options?: { loadPty?: () => PtySpawner }) {
    this.loadPty = options?.loadPty ?? loadPtyModule;
  }

  createSession(
    webContents: WebContents,
    request: {
      cwd: string;
      cols: number;
      rows: number;
      file?: string;
      args?: string[];
      env?: Record<string, string>;
    },
  ): { ok: true; id: string; shellDisplayName: string } | { ok: false; error: string } {
    const cols = clampPtyCols(request.cols);
    const rows = clampPtyRows(request.rows);
    let pty: import("node-pty").IPty;
    let shellFile = "";
    try {
      const cwd = resolveValidatedCwd(request.cwd);
      const mod = this.loadPty();
      let file: string;
      let args: string[];
      if (request.file !== undefined) {
        file = request.file.trim();
        if (!file) {
          return { ok: false, error: "file must be a non-empty string" };
        }
        args = Array.isArray(request.args)
          ? request.args.filter((arg): arg is string => typeof arg === "string")
          : [];
      } else {
        const defaultShell = defaultShellForPty();
        file = defaultShell.file;
        args = defaultShell.args;
      }
      shellFile = file;
      const spawnOptions = {
        name: "xterm-256color",
        cols,
        rows,
        cwd,
        env: buildPtyEnv(request.env),
      };
      const preferConpty =
        process.platform === "win32" && process.env.SPIRIT_PTY_USE_WINPTY !== "1";
      try {
        pty = mod.spawn(file, args, {
          ...spawnOptions,
          // ConPTY resize/reflow is clearly better than WinPTY on Windows; fall back to WinPTY on failure.
          useConpty: preferConpty,
        });
      } catch (firstErr) {
        if (!preferConpty) {
          throw firstErr;
        }
        pty = mod.spawn(file, args, {
          ...spawnOptions,
          useConpty: false,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }

    const id = randomUUID();
    const wcId = webContents.id;

    let pendingChunks: string[] = [];
    let pendingChars = 0;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let flushImmediate = false;
    let paused = false;
    let disposed = false;

    const clearFlushTimer = (): void => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
        flushImmediate = false;
      }
    };

    const resumeIfPaused = (): void => {
      if (!paused || disposed) {
        return;
      }
      paused = false;
      try {
        pty.resume();
      } catch {
        /* ignore */
      }
    };

    const drainAllOutputSync = (): void => {
      clearFlushTimer();
      if (pendingChars === 0) {
        resumeIfPaused();
        return;
      }
      const merged = pendingChunks.length === 1 ? pendingChunks[0]! : pendingChunks.join("");
      pendingChunks = [];
      pendingChars = 0;
      if (!webContents.isDestroyed() && merged.length > 0) {
        webContents.send("desktop:pty-data", { id, data: merged });
      }
      resumeIfPaused();
    };

    const flushOutputTick = (): void => {
      flushTimer = null;
      flushImmediate = false;
      if (disposed || pendingChars === 0 || webContents.isDestroyed()) {
        pendingChunks = [];
        pendingChars = 0;
        resumeIfPaused();
        return;
      }

      const merged = pendingChunks.length === 1 ? pendingChunks[0]! : pendingChunks.join("");
      if (merged.length <= PTY_OUTPUT_FLUSH_MAX_CHARS) {
        pendingChunks = [];
        pendingChars = 0;
        webContents.send("desktop:pty-data", { id, data: merged });
        resumeIfPaused();
        return;
      }

      let splitAt = PTY_OUTPUT_FLUSH_MAX_CHARS;
      const lastCode = merged.charCodeAt(splitAt - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        splitAt -= 1;
      }
      const head = merged.slice(0, splitAt);
      const tail = merged.slice(splitAt);
      pendingChunks = [tail];
      pendingChars = tail.length;
      webContents.send("desktop:pty-data", { id, data: head });
      flushImmediate = true;
      flushTimer = setTimeout(flushOutputTick, 0);
    };

    const scheduleFlush = (immediate: boolean): void => {
      if (disposed) {
        return;
      }
      if (immediate) {
        if (flushTimer !== null && flushImmediate) {
          return;
        }
        clearFlushTimer();
        flushImmediate = true;
        flushTimer = setTimeout(flushOutputTick, 0);
        return;
      }
      if (flushTimer !== null) {
        return;
      }
      flushImmediate = false;
      flushTimer = setTimeout(flushOutputTick, PTY_OUTPUT_FLUSH_INTERVAL_MS);
    };

    let lastProcessTitle = "";
    try {
      lastProcessTitle = formatPtyProcessTitle(pty.process);
    } catch {
      /* ignore */
    }
    let lastProcessTitleCheckAt = Date.now();
    let processTitleTimer: ReturnType<typeof setTimeout> | null = null;

    const clearProcessTitleTimer = (): void => {
      if (processTitleTimer !== null) {
        clearTimeout(processTitleTimer);
        processTitleTimer = null;
      }
    };

    const emitProcessTitle = (): void => {
      processTitleTimer = null;
      if (disposed || webContents.isDestroyed()) {
        return;
      }
      lastProcessTitleCheckAt = Date.now();
      let raw = "";
      try {
        raw = pty.process;
      } catch {
        return;
      }
      const title = formatPtyProcessTitle(raw);
      if (!title || title === lastProcessTitle) {
        return;
      }
      lastProcessTitle = title;
      webContents.send("desktop:pty-process-title", { id, title });
    };

    const scheduleProcessTitleCheck = (): void => {
      if (disposed || processTitleTimer !== null || webContents.isDestroyed()) {
        return;
      }
      const elapsed = Date.now() - lastProcessTitleCheckAt;
      const delay = Math.max(
        PTY_PROCESS_TITLE_ACTIVITY_DEBOUNCE_MS,
        PTY_PROCESS_TITLE_MIN_INTERVAL_MS - elapsed,
      );
      processTitleTimer = setTimeout(emitProcessTitle, delay);
    };

    const forward = (data: string): void => {
      if (disposed || !data || webContents.isDestroyed()) {
        return;
      }
      pendingChunks.push(data);
      pendingChars += data.length;
      if (!paused && pendingChars >= PTY_BACKPRESSURE_HIGH_WATERMARK_CHARS) {
        paused = true;
        try {
          pty.pause();
        } catch {
          /* ignore */
        }
      }
      scheduleFlush(pendingChars >= PTY_OUTPUT_FLUSH_MAX_CHARS);
      scheduleProcessTitleCheck();
    };

    pty.onData(forward);

    pty.onExit(({ exitCode, signal }) => {
      drainAllOutputSync();
      disposed = true;
      clearFlushTimer();
      clearProcessTitleTimer();
      this.sessions.delete(id);
      if (!webContents.isDestroyed()) {
        webContents.send("desktop:pty-exit", { id, exitCode, signal });
      }
    });

    if (!disposed) {
      this.sessions.set(id, {
        webContentsId: wcId,
        kill: () => {
          drainAllOutputSync();
          disposed = true;
          clearFlushTimer();
          clearProcessTitleTimer();
          pendingChunks = [];
          pendingChars = 0;
          paused = false;
          try {
            pty.kill();
          } catch {
            /* ignore */
          }
        },
        resize: (c: number, r: number) => {
          if (
            typeof c !== "number" ||
            !Number.isFinite(c) ||
            typeof r !== "number" ||
            !Number.isFinite(r)
          ) {
            return;
          }
          try {
            pty.resize(clampPtyCols(c), clampPtyRows(r));
          } catch {
            /* ignore */
          }
        },
        write: (data: string) => {
          try {
            pty.write(data);
            scheduleProcessTitleCheck();
          } catch {
            /* ignore */
          }
        },
      });
    }

    return { ok: true, id, shellDisplayName: shellDisplayNameForResolvedShell(shellFile) };
  }

  assertOwner(webContents: WebContents, id: string): PtySession | null {
    const s = this.sessions.get(id);
    if (!s || s.webContentsId !== webContents.id) {
      return null;
    }
    return s;
  }

  write(webContents: WebContents, id: string, data: string): void {
    this.assertOwner(webContents, id)?.write(data);
  }

  resize(webContents: WebContents, id: string, cols: number, rows: number): void {
    this.assertOwner(webContents, id)?.resize(cols, rows);
  }

  kill(webContents: WebContents, id: string): void {
    const s = this.assertOwner(webContents, id);
    if (s) {
      s.kill();
      this.sessions.delete(id);
    }
  }

  disposeAllForWebContents(webContentsId: number): void {
    for (const [id, s] of this.sessions) {
      if (s.webContentsId === webContentsId) {
        s.kill();
        this.sessions.delete(id);
      }
    }
  }
}
