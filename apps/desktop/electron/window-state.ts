import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export const DEFAULT_WINDOW_WIDTH = 1440;
export const DEFAULT_WINDOW_HEIGHT = 920;
/** Phone-class minimum (the standard 360x640 handset viewport), so small-screen layouts stay testable. */
export const MIN_WINDOW_WIDTH = 360;
export const MIN_WINDOW_HEIGHT = 640;
export const WINDOW_STATE_FILENAME = "window-state.json";
export const WINDOW_STATE_SAVE_DEBOUNCE_MS = 250;

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PersistedWindowState {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface ResolvedWindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface WindowStateTarget {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  isVisible(): boolean;
  getBounds(): DisplayWorkArea;
  getNormalBounds?(): DisplayWorkArea;
  maximize(): void;
  on(event: string, listener: () => void): unknown;
  once(event: string, listener: () => void): unknown;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidRect(value: unknown): value is DisplayWorkArea {
  if (!value || typeof value !== "object") {
    return false;
  }
  const rect = value as Partial<DisplayWorkArea>;
  return (
    isFiniteNumber(rect.x) &&
    isFiniteNumber(rect.y) &&
    isFiniteNumber(rect.width) &&
    isFiniteNumber(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function intersectionArea(a: DisplayWorkArea, b: DisplayWorkArea): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) {
    return 0;
  }
  return (right - left) * (bottom - top);
}

function clampSizeToWorkArea(
  width: number,
  height: number,
  workArea?: DisplayWorkArea,
): { width: number; height: number } {
  const minWidth = workArea ? Math.min(MIN_WINDOW_WIDTH, workArea.width) : MIN_WINDOW_WIDTH;
  const minHeight = workArea ? Math.min(MIN_WINDOW_HEIGHT, workArea.height) : MIN_WINDOW_HEIGHT;
  const clampedWidth = workArea
    ? Math.min(Math.max(width, minWidth), workArea.width)
    : Math.max(width, minWidth);
  const clampedHeight = workArea
    ? Math.min(Math.max(height, minHeight), workArea.height)
    : Math.max(height, minHeight);
  return {
    width: Math.max(1, Math.round(clampedWidth)),
    height: Math.max(1, Math.round(clampedHeight)),
  };
}

function clampPositionToWorkArea(
  x: number,
  y: number,
  width: number,
  height: number,
  workArea: DisplayWorkArea,
): { x: number; y: number } {
  const maxX = workArea.x + Math.max(0, workArea.width - width);
  const maxY = workArea.y + Math.max(0, workArea.height - height);
  return {
    x: Math.round(Math.min(Math.max(x, workArea.x), maxX)),
    y: Math.round(Math.min(Math.max(y, workArea.y), maxY)),
  };
}

export function readWindowStateFromFile(filePath: string): PersistedWindowState | undefined {
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!isValidRect(raw)) {
      return undefined;
    }
    const maximized = (raw as { maximized?: unknown }).maximized === true;
    return {
      x: Math.round(raw.x),
      y: Math.round(raw.y),
      width: Math.round(raw.width),
      height: Math.round(raw.height),
      maximized,
    };
  } catch {
    return undefined;
  }
}

let nextTempFileSequence = 0;

function createTempWindowStatePath(filePath: string): string {
  nextTempFileSequence += 1;
  return `${filePath}.${process.pid}.${Date.now()}.${nextTempFileSequence}.tmp`;
}

export function writeWindowStateToFile(filePath: string, state: PersistedWindowState): void {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tempPath = createTempWindowStatePath(filePath);
  try {
    writeFileSync(tempPath, `${JSON.stringify(state)}\n`, "utf8");
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

async function writeWindowStateAtomicAsync(
  filePath: string,
  state: PersistedWindowState,
  shouldCommit?: () => boolean,
  onTempPathChange?: (tempPath: string | undefined) => void,
): Promise<boolean> {
  if (shouldCommit && !shouldCommit()) {
    return false;
  }
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  if (shouldCommit && !shouldCommit()) {
    return false;
  }
  const tempPath = createTempWindowStatePath(filePath);
  onTempPathChange?.(tempPath);
  try {
    await writeFile(tempPath, `${JSON.stringify(state)}\n`, "utf8");
    if (shouldCommit && !shouldCommit()) {
      await unlink(tempPath).catch(() => {});
      return false;
    }
    await rename(tempPath, filePath);
    return true;
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  } finally {
    onTempPathChange?.(undefined);
  }
}

export async function writeWindowStateToFileAsync(
  filePath: string,
  state: PersistedWindowState,
): Promise<void> {
  await writeWindowStateAtomicAsync(filePath, state);
}

export function resolveInitialWindowBounds(
  saved: PersistedWindowState | undefined,
  displays: readonly DisplayWorkArea[],
  primaryWorkArea?: DisplayWorkArea,
): ResolvedWindowBounds {
  const validDisplays = displays.filter(isValidRect);
  const fallbackWorkArea = isValidRect(primaryWorkArea) ? primaryWorkArea : validDisplays[0];

  if (!saved) {
    const { width, height } = clampSizeToWorkArea(
      DEFAULT_WINDOW_WIDTH,
      DEFAULT_WINDOW_HEIGHT,
      fallbackWorkArea,
    );
    return { width, height, maximized: false };
  }

  const candidateDisplays =
    validDisplays.length > 0 ? validDisplays : fallbackWorkArea ? [fallbackWorkArea] : [];

  if (candidateDisplays.length === 0) {
    const { width, height } = clampSizeToWorkArea(saved.width, saved.height);
    return {
      x: Math.round(saved.x),
      y: Math.round(saved.y),
      width,
      height,
      maximized: saved.maximized,
    };
  }

  let bestDisplay: DisplayWorkArea | undefined;
  let bestArea = 0;
  for (const display of candidateDisplays) {
    const area = intersectionArea(saved, display);
    if (area > bestArea) {
      bestArea = area;
      bestDisplay = display;
    }
  }

  if (bestDisplay) {
    const { width, height } = clampSizeToWorkArea(saved.width, saved.height, bestDisplay);
    const { x, y } = clampPositionToWorkArea(saved.x, saved.y, width, height, bestDisplay);
    return { x, y, width, height, maximized: saved.maximized };
  }

  // Saved position lies entirely off-screen (e.g., an external display was disconnected):
  // clamp into the primary display work area and center it there.
  const targetDisplay = fallbackWorkArea ?? candidateDisplays[0]!;
  const { width, height } = clampSizeToWorkArea(saved.width, saved.height, targetDisplay);
  return {
    x: Math.round(targetDisplay.x + (targetDisplay.width - width) / 2),
    y: Math.round(targetDisplay.y + (targetDisplay.height - height) / 2),
    width,
    height,
    maximized: saved.maximized,
  };
}

function readNormalWindowRect(window: WindowStateTarget): DisplayWorkArea | undefined {
  try {
    const rect =
      typeof window.getNormalBounds === "function" ? window.getNormalBounds() : window.getBounds();
    if (!isValidRect(rect)) {
      return undefined;
    }
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  } catch {
    return undefined;
  }
}

export interface WindowStatePersistenceOptions {
  filePath: string;
  initialBounds: ResolvedWindowBounds;
  debounceMs?: number;
  writeState?: (filePath: string, state: PersistedWindowState) => void;
  writeStateAsync?: (filePath: string, state: PersistedWindowState) => Promise<void>;
}

export function registerWindowStatePersistence(
  window: WindowStateTarget,
  options: WindowStatePersistenceOptions,
): void {
  const debounceMs = options.debounceMs ?? WINDOW_STATE_SAVE_DEBOUNCE_MS;
  const writeStateSync = options.writeState ?? writeWindowStateToFile;
  const useAsyncDebouncedWrites =
    options.writeStateAsync !== undefined || options.writeState === undefined;

  let saveTimer: NodeJS.Timeout | undefined;
  let hasBeenShown = window.isVisible();
  let pendingInitialMaximize = options.initialBounds.maximized && !hasBeenShown;
  let maximized = options.initialBounds.maximized;
  let normalBounds: DisplayWorkArea | undefined =
    options.initialBounds.x !== undefined && options.initialBounds.y !== undefined
      ? {
          x: options.initialBounds.x,
          y: options.initialBounds.y,
          width: options.initialBounds.width,
          height: options.initialBounds.height,
        }
      : readNormalWindowRect(window);

  let persistGeneration = 0;
  let isClosed = false;
  let pendingAsyncState: PersistedWindowState | undefined;
  let inFlightWrite: Promise<void> | undefined;
  let activeAsyncTempPath: string | undefined;
  let lastCloseSnapshot:
    | { generation: number; state: PersistedWindowState; succeeded: boolean }
    | undefined;

  const writeSyncSafe = (state: PersistedWindowState): boolean => {
    try {
      writeStateSync(options.filePath, state);
      return true;
    } catch (error) {
      console.error("[spirit-desktop] failed to persist window state", error);
      return false;
    }
  };

  const drainAsyncWrites = (): void => {
    if (inFlightWrite !== undefined) {
      return;
    }
    inFlightWrite = (async () => {
      try {
        while (pendingAsyncState !== undefined) {
          if (isClosed) {
            pendingAsyncState = undefined;
            break;
          }
          const stateToWrite = pendingAsyncState;
          pendingAsyncState = undefined;
          const writeGeneration = persistGeneration;
          let committed = false;
          try {
            if (options.writeStateAsync) {
              await options.writeStateAsync(options.filePath, stateToWrite);
              committed = true;
            } else {
              committed = await writeWindowStateAtomicAsync(
                options.filePath,
                stateToWrite,
                () => !isClosed && persistGeneration === writeGeneration,
                (tempPath) => {
                  activeAsyncTempPath = tempPath;
                },
              );
            }
          } catch (error) {
            const superseded = isClosed || persistGeneration !== writeGeneration;
            const code = (error as NodeJS.ErrnoException | undefined)?.code;
            if (!(superseded && code === "ENOENT")) {
              console.error("[spirit-desktop] failed to persist window state", error);
            }
          }

          if (
            lastCloseSnapshot !== undefined &&
            lastCloseSnapshot.generation > writeGeneration &&
            lastCloseSnapshot.generation === persistGeneration &&
            (committed || !lastCloseSnapshot.succeeded)
          ) {
            // Re-apply the authoritative close state synchronously if an in-flight async
            // write may have raced past close or caused a transient sync close write failure.
            lastCloseSnapshot.succeeded = writeSyncSafe(lastCloseSnapshot.state);
          }
        }
      } finally {
        inFlightWrite = undefined;
        if (pendingAsyncState !== undefined && !isClosed) {
          drainAsyncWrites();
        }
      }
    })();
  };

  const persistDebounced = (): void => {
    if (!normalBounds || isClosed) {
      return;
    }
    const snapshot: PersistedWindowState = {
      ...normalBounds,
      maximized,
    };
    if (!useAsyncDebouncedWrites) {
      writeSyncSafe(snapshot);
      return;
    }
    pendingAsyncState = snapshot;
    drainAsyncWrites();
  };

  const schedulePersist = (): void => {
    if (isClosed) {
      return;
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
    }
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      persistDebounced();
    }, debounceMs);
  };

  const captureNormalBounds = (): void => {
    if (
      window.isDestroyed() ||
      pendingInitialMaximize ||
      window.isMinimized() ||
      window.isMaximized() ||
      window.isFullScreen()
    ) {
      return;
    }
    const next = readNormalWindowRect(window);
    if (next) {
      normalBounds = next;
    }
  };

  const applyPendingMaximize = (): void => {
    if (!pendingInitialMaximize) {
      return;
    }
    try {
      if (!window.isDestroyed() && !window.isFullScreen() && !window.isMaximized()) {
        window.maximize();
      }
    } finally {
      pendingInitialMaximize = false;
    }
  };

  if (options.initialBounds.maximized && hasBeenShown) {
    if (!window.isDestroyed() && !window.isFullScreen() && !window.isMaximized()) {
      window.maximize();
    }
  } else {
    window.once("show", () => {
      hasBeenShown = true;
      applyPendingMaximize();
    });
  }

  window.on("resize", () => {
    if (
      window.isDestroyed() ||
      pendingInitialMaximize ||
      window.isMinimized() ||
      window.isMaximized() ||
      window.isFullScreen()
    ) {
      return;
    }
    captureNormalBounds();
    schedulePersist();
  });

  window.on("move", () => {
    if (
      window.isDestroyed() ||
      pendingInitialMaximize ||
      window.isMinimized() ||
      window.isMaximized() ||
      window.isFullScreen()
    ) {
      return;
    }
    captureNormalBounds();
    schedulePersist();
  });

  window.on("maximize", () => {
    if (window.isDestroyed() || window.isFullScreen()) {
      return;
    }
    pendingInitialMaximize = false;
    maximized = true;
    schedulePersist();
  });

  window.on("unmaximize", () => {
    if (window.isDestroyed() || window.isFullScreen()) {
      return;
    }
    pendingInitialMaximize = false;
    maximized = false;
    captureNormalBounds();
    schedulePersist();
  });

  window.on("close", () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    persistGeneration += 1;
    pendingAsyncState = undefined;
    if (activeAsyncTempPath !== undefined) {
      const staleTempPath = activeAsyncTempPath;
      activeAsyncTempPath = undefined;
      try {
        // Directory-entry serialization ensures either this unlink cancels a libuv-queued
        // rename with ENOENT before it runs, or that rename already finished before our sync rename.
        unlinkSync(staleTempPath);
      } catch {
        // Ignore ENOENT if the temp file was not yet created or already renamed.
      }
    }
    if (!window.isDestroyed() && hasBeenShown && !window.isMinimized() && !window.isFullScreen()) {
      maximized = window.isMaximized();
      if (!maximized) {
        const next = readNormalWindowRect(window);
        if (next) {
          normalBounds = next;
        }
      }
    }
    if (normalBounds) {
      const snapshot: PersistedWindowState = {
        ...normalBounds,
        maximized,
      };
      const succeeded = writeSyncSafe(snapshot);
      lastCloseSnapshot = { generation: persistGeneration, state: snapshot, succeeded };
    }
  });

  window.once("closed", () => {
    isClosed = true;
    pendingAsyncState = undefined;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
  });
}
