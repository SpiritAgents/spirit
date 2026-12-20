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
const PTY_PROCESS_TITLE_MAX_DEFER_MS = PTY_PROCESS_TITLE_MIN_INTERVAL_MS * 2;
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

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

/**
 * O(1)-amortized chunk queue with a `(headIndex, headOffset)` cursor so bounded PTY IPC
 * flushes avoid O(N^2) full-queue `join("")` + tail re-slicing under multi-megabyte bursts.
 */
export class PtyOutputChunkQueue {
  private chunks: string[] = [];
  private headIndex = 0;
  private headOffset = 0;
  private totalChars = 0;

  get length(): number {
    return this.totalChars;
  }

  push(chunk: string): void {
    if (!chunk) {
      return;
    }
    this.chunks.push(chunk);
    this.totalChars += chunk.length;
  }

  clear(): void {
    this.chunks = [];
    this.headIndex = 0;
    this.headOffset = 0;
    this.totalChars = 0;
  }

  drainAll(): string {
    if (this.totalChars === 0) {
      return "";
    }
    if (this.headIndex === this.chunks.length - 1) {
      const chunk = this.chunks[this.headIndex]!;
      const out = this.headOffset === 0 ? chunk : chunk.slice(this.headOffset);
      this.clear();
      return out;
    }
    const parts: string[] = [];
    for (let i = this.headIndex; i < this.chunks.length; i += 1) {
      const chunk = this.chunks[i]!;
      parts.push(
        i === this.headIndex && this.headOffset > 0 ? chunk.slice(this.headOffset) : chunk,
      );
    }
    this.clear();
    return parts.join("");
  }

  take(maxChars: number): string {
    if (this.totalChars === 0 || maxChars <= 0) {
      return "";
    }
    if (this.totalChars <= maxChars) {
      return this.drainAll();
    }

    const headChunk = this.chunks[this.headIndex]!;
    const headAvail = headChunk.length - this.headOffset;
    if (headAvail >= maxChars) {
      let takeLen = maxChars;
      if (takeLen > 1 && isHighSurrogate(headChunk.charCodeAt(this.headOffset + takeLen - 1))) {
        takeLen -= 1;
      }
      const out = headChunk.slice(this.headOffset, this.headOffset + takeLen);
      this.headOffset += takeLen;
      this.totalChars -= takeLen;
      if (this.headOffset >= headChunk.length) {
        this.chunks[this.headIndex] = "";
        this.headIndex += 1;
        this.headOffset = 0;
        this.compactIfNeeded();
      }
      return out;
    }

    const parts: string[] = [];
    let remaining = maxChars;
    let emittedChars = 0;

    while (remaining > 0 && this.headIndex < this.chunks.length) {
      const chunk = this.chunks[this.headIndex]!;
      const avail = chunk.length - this.headOffset;
      if (avail < remaining) {
        parts.push(this.headOffset === 0 ? chunk : chunk.slice(this.headOffset));
        this.chunks[this.headIndex] = "";
        this.headIndex += 1;
        this.headOffset = 0;
        remaining -= avail;
        emittedChars += avail;
        this.totalChars -= avail;
        continue;
      }

      let takeLen = remaining;
      if (
        isHighSurrogate(chunk.charCodeAt(this.headOffset + takeLen - 1)) &&
        emittedChars + takeLen > 1
      ) {
        takeLen -= 1;
      }
      if (takeLen === 0) {
        break;
      }
      const slice =
        this.headOffset === 0 && takeLen === chunk.length
          ? chunk
          : chunk.slice(this.headOffset, this.headOffset + takeLen);
      parts.push(slice);
      this.headOffset += takeLen;
      this.totalChars -= takeLen;
      if (this.headOffset >= chunk.length) {
        this.chunks[this.headIndex] = "";
        this.headIndex += 1;
        this.headOffset = 0;
      }
      break;
    }

    this.compactIfNeeded();
    return parts.length === 1 ? parts[0]! : parts.join("");
  }

  private compactIfNeeded(): void {
    if (this.headIndex >= this.chunks.length) {
      this.chunks = [];
      this.headIndex = 0;
      this.headOffset = 0;
      return;
    }
    if (this.headIndex >= 64 && this.headIndex * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.headIndex);
      this.headIndex = 0;
    }
  }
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

    const outputQueue = new PtyOutputChunkQueue();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let flushImmediate = false;
    let paused = false;
    let disposed = false;
    let processTitleDeferred = false;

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
      if (outputQueue.length === 0) {
        resumeIfPaused();
        return;
      }
      const merged = outputQueue.drainAll();
      if (!webContents.isDestroyed() && merged.length > 0) {
        webContents.send("desktop:pty-data", { id, data: merged });
      }
      resumeIfPaused();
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
      const now = Date.now();
      if (
        (paused || outputQueue.length >= PTY_OUTPUT_FLUSH_MAX_CHARS) &&
        now - lastProcessTitleCheckAt < PTY_PROCESS_TITLE_MAX_DEFER_MS
      ) {
        processTitleDeferred = true;
        return;
      }
      lastProcessTitleCheckAt = now;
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

    const flushOutputTick = (): void => {
      flushTimer = null;
      flushImmediate = false;
      if (disposed || outputQueue.length === 0 || webContents.isDestroyed()) {
        outputQueue.clear();
        resumeIfPaused();
        return;
      }

      const frame = outputQueue.take(PTY_OUTPUT_FLUSH_MAX_CHARS);
      webContents.send("desktop:pty-data", { id, data: frame });
      if (outputQueue.length === 0) {
        resumeIfPaused();
        if (processTitleDeferred) {
          processTitleDeferred = false;
          if (Date.now() - lastProcessTitleCheckAt >= PTY_PROCESS_TITLE_MIN_INTERVAL_MS) {
            clearProcessTitleTimer();
            emitProcessTitle();
          } else {
            scheduleProcessTitleCheck();
          }
        }
        return;
      }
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

    const forward = (data: string): void => {
      if (disposed || !data || webContents.isDestroyed()) {
        return;
      }
      outputQueue.push(data);
      if (!paused && outputQueue.length >= PTY_BACKPRESSURE_HIGH_WATERMARK_CHARS) {
        paused = true;
        try {
          pty.pause();
        } catch {
          /* ignore */
        }
      }
      const isBurst = outputQueue.length >= PTY_OUTPUT_FLUSH_MAX_CHARS;
      scheduleFlush(isBurst);
      if (paused || isBurst) {
        processTitleDeferred = true;
        if (Date.now() - lastProcessTitleCheckAt >= PTY_PROCESS_TITLE_MAX_DEFER_MS) {
          scheduleProcessTitleCheck();
        }
      } else {
        scheduleProcessTitleCheck();
      }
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
          outputQueue.clear();
          paused = false;
          processTitleDeferred = false;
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
