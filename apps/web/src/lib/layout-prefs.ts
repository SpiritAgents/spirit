import { THREAD_SIDEBAR_MIN_WIDTH_PX, computeThreadSidebarMaxWidthPx } from "@/lib/desktop-chrome";
import { flushDesktopRendererStorage } from "@/lib/desktop-renderer-storage";
import { readStorageItem, writeStorageItem } from "@/lib/safe-storage";

const THREAD_SIDEBAR_WIDTH_STORAGE_KEY = "spirit-desktop-session-sidebar-width-px";

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readStoredPositiveInt(key: string, fallback: number, min: number, max: number): number {
  const raw = readStorageItem(key);
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) ? clampInt(parsed, min, max) : fallback;
}

function writeStoredPositiveInt(key: string, value: number): void {
  writeStorageItem(key, String(Math.round(value)));
}

export function readThreadSidebarWidthPx(): number {
  const max = computeThreadSidebarMaxWidthPx();
  return readStoredPositiveInt(
    THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
    THREAD_SIDEBAR_MIN_WIDTH_PX,
    THREAD_SIDEBAR_MIN_WIDTH_PX,
    max,
  );
}

export function writeThreadSidebarWidthPx(widthPx: number): void {
  const max = computeThreadSidebarMaxWidthPx();
  writeStoredPositiveInt(
    THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
    clampInt(widthPx, THREAD_SIDEBAR_MIN_WIDTH_PX, max),
  );
}

const WORKSPACE_TOOLS_WIDTH_RATIO_STORAGE_KEY = "spirit-desktop-workspace-tools-width-ratio";

export const WORKSPACE_TOOLS_MIN_WIDTH_PX = 240;
export const WORKSPACE_TOOLS_DEFAULT_WIDTH_PX = 420;
/** Width occupied by the left drag separator in the flex layout (a visible 1px line; the hit area extends left via ::before). */
export const WORKSPACE_TOOLS_RESIZE_SEPARATOR_PX = 1;
export const WORKSPACE_TOOLS_VIEWPORT_MAX_WIDTH_RATIO = 0.62;
export const WORKSPACE_TOOLS_DEFAULT_WIDTH_RATIO = WORKSPACE_TOOLS_DEFAULT_WIDTH_PX / 1200;
export const WORKSPACE_TOOLS_WIDTH_CSS_PROPERTY = "--spirit-workspace-tools-width";

export const COMPACT_VIEWPORT_BREAKPOINT_PX = 768;
export const CONVERSATION_MIN_WIDTH_PX = 320;

export function isCompactViewportWidth(
  viewportWidthPx = typeof window !== "undefined" ? window.innerWidth : 1200,
): boolean {
  return viewportWidthPx > 0 && viewportWidthPx < COMPACT_VIEWPORT_BREAKPOINT_PX;
}

export function computeDockedThreadSidebarMaxWidthPx(
  viewportWidthPx = typeof window !== "undefined" ? window.innerWidth : 1200,
  workspaceToolsOpen = false,
): number {
  const baseMax = computeThreadSidebarMaxWidthPx();
  const reservedToolsPx = workspaceToolsOpen
    ? WORKSPACE_TOOLS_MIN_WIDTH_PX + WORKSPACE_TOOLS_RESIZE_SEPARATOR_PX
    : 0;
  const conversationBudgetMax = viewportWidthPx - CONVERSATION_MIN_WIDTH_PX - reservedToolsPx;
  return Math.max(THREAD_SIDEBAR_MIN_WIDTH_PX, Math.min(baseMax, conversationBudgetMax));
}

export function computeWorkspaceToolsMaxWidthPx(
  viewportWidthPx = typeof window !== "undefined" ? window.innerWidth : 1200,
  reservedSidebarWidthPx = 0,
): number {
  const ratioMax = Math.round(viewportWidthPx * WORKSPACE_TOOLS_VIEWPORT_MAX_WIDTH_RATIO);
  const conversationBudgetMax =
    viewportWidthPx -
    reservedSidebarWidthPx -
    CONVERSATION_MIN_WIDTH_PX -
    WORKSPACE_TOOLS_RESIZE_SEPARATOR_PX;
  return Math.max(WORKSPACE_TOOLS_MIN_WIDTH_PX, Math.min(ratioMax, conversationBudgetMax));
}

function clampWorkspaceToolsWidthRatio(ratio: number, viewportWidthPx: number): number {
  const min =
    viewportWidthPx > 0
      ? WORKSPACE_TOOLS_MIN_WIDTH_PX / viewportWidthPx
      : WORKSPACE_TOOLS_MIN_WIDTH_PX / 1200;
  return Math.min(WORKSPACE_TOOLS_VIEWPORT_MAX_WIDTH_RATIO, Math.max(min, ratio));
}

function readStoredWorkspaceToolsWidthRatio(): number | null {
  const raw = readStorageItem(WORKSPACE_TOOLS_WIDTH_RATIO_STORAGE_KEY);
  const parsed = raw ? Number.parseFloat(raw) : Number.NaN;
  if (Number.isFinite(parsed)) {
    return Math.min(WORKSPACE_TOOLS_VIEWPORT_MAX_WIDTH_RATIO, Math.max(0, parsed));
  }
  return null;
}

export function readWorkspaceToolsWidthRatio(): number {
  return readStoredWorkspaceToolsWidthRatio() ?? WORKSPACE_TOOLS_DEFAULT_WIDTH_RATIO;
}

export function writeWorkspaceToolsWidthRatio(
  ratio: number,
  viewportWidthPx = typeof window !== "undefined" ? window.innerWidth : 1200,
): void {
  writeStorageItem(
    WORKSPACE_TOOLS_WIDTH_RATIO_STORAGE_KEY,
    String(clampWorkspaceToolsWidthRatio(ratio, viewportWidthPx)),
  );
}

export function workspaceToolsWidthExpression(
  widthRatio: number,
  minWidthPx = WORKSPACE_TOOLS_MIN_WIDTH_PX,
  maxWidthPx?: number,
): string {
  const maxWidth =
    maxWidthPx === undefined
      ? `min(round(nearest, ${WORKSPACE_TOOLS_VIEWPORT_MAX_WIDTH_RATIO * 100}vw, 1px), max(${minWidthPx}px, calc(100vw - var(--spirit-thread-sidebar-shell-width, 0px) - ${CONVERSATION_MIN_WIDTH_PX + WORKSPACE_TOOLS_RESIZE_SEPARATOR_PX}px)))`
      : `${maxWidthPx}px`;
  return `min(${maxWidth}, max(${minWidthPx}px, round(nearest, ${widthRatio * 100}vw, 1px)))`;
}

export function workspaceToolsShellWidthExpression(width: number | string): string {
  const innerWidth = typeof width === "number" ? `${width}px` : width;
  return `calc(${WORKSPACE_TOOLS_RESIZE_SEPARATOR_PX}px + ${innerWidth})`;
}

export function workspaceToolsShellWidthWhenOpen(open: boolean, width: number | string): string {
  return open ? workspaceToolsShellWidthExpression(width) : "0px";
}

const WORKSPACE_TOOLS_FULLSCREEN_STORAGE_KEY = "spirit-desktop-workspace-tools-fullscreen";
const WORKSPACE_TOOLS_FULLSCREEN_RESTORE_OPEN_STORAGE_KEY =
  "spirit-desktop-workspace-tools-fullscreen-restore-open";

export function readWorkspaceToolsFullScreen(): boolean {
  return readStoredBoolean(WORKSPACE_TOOLS_FULLSCREEN_STORAGE_KEY, false);
}

export function writeWorkspaceToolsFullScreen(fullScreen: boolean): void {
  writeStoredBoolean(WORKSPACE_TOOLS_FULLSCREEN_STORAGE_KEY, fullScreen);
  flushDesktopRendererStorage();
}

/** Restore snapshot of `open` taken when entering full screen; only meaningful while full screen. */
export function readWorkspaceToolsFullScreenRestoreOpen(): boolean {
  return readStoredBoolean(WORKSPACE_TOOLS_FULLSCREEN_RESTORE_OPEN_STORAGE_KEY, true);
}

export function writeWorkspaceToolsFullScreenRestoreOpen(open: boolean): void {
  writeStoredBoolean(WORKSPACE_TOOLS_FULLSCREEN_RESTORE_OPEN_STORAGE_KEY, open);
  flushDesktopRendererStorage();
}

const WORKSPACE_FILES_TREE_WIDTH_STORAGE_KEY = "spirit-desktop-workspace-files-tree-width-px";

export const WORKSPACE_FILES_TREE_MIN_WIDTH_PX = 120;
export const WORKSPACE_FILES_TREE_DEFAULT_WIDTH_PX = 208;
const WORKSPACE_FILES_TREE_MAX_WIDTH_RATIO = 0.45;

export function computeWorkspaceFilesTreeMaxWidthPx(containerWidthPx: number): number {
  return Math.round(containerWidthPx * WORKSPACE_FILES_TREE_MAX_WIDTH_RATIO);
}

function clampWorkspaceFilesTreeWidthPx(widthPx: number, containerWidthPx?: number): number {
  const max =
    containerWidthPx && containerWidthPx > 0
      ? computeWorkspaceFilesTreeMaxWidthPx(containerWidthPx)
      : computeWorkspaceFilesTreeMaxWidthPx(1200);
  return clampInt(widthPx, WORKSPACE_FILES_TREE_MIN_WIDTH_PX, max);
}

export function readWorkspaceFilesTreeWidthPx(containerWidthPx?: number): number {
  const max =
    containerWidthPx && containerWidthPx > 0
      ? computeWorkspaceFilesTreeMaxWidthPx(containerWidthPx)
      : computeWorkspaceFilesTreeMaxWidthPx(1200);
  return readStoredPositiveInt(
    WORKSPACE_FILES_TREE_WIDTH_STORAGE_KEY,
    WORKSPACE_FILES_TREE_DEFAULT_WIDTH_PX,
    WORKSPACE_FILES_TREE_MIN_WIDTH_PX,
    max,
  );
}

export function writeWorkspaceFilesTreeWidthPx(widthPx: number, containerWidthPx?: number): void {
  writeStoredPositiveInt(
    WORKSPACE_FILES_TREE_WIDTH_STORAGE_KEY,
    clampWorkspaceFilesTreeWidthPx(widthPx, containerWidthPx),
  );
}

const GIT_CHANGES_PANE_RATIO_STORAGE_KEY = "spirit-desktop-git-changes-pane-ratio";

export const GIT_CHANGES_DEFAULT_RATIO = 0.45;
const GIT_CHANGES_RATIO_LOOSE_MIN = 0.15;
const GIT_CHANGES_RATIO_LOOSE_MAX = 0.85;

export const GIT_CHANGES_MIN_PX = 88;
export const GIT_HISTORY_MIN_PX = 120;
/** Rendered height of the Git history section header (`DESKTOP_SHELL_SECTION_HEADER_MIN_HEIGHT_CLASS = 40px`) used for split clamping. */
export const GIT_HISTORY_HEADER_PX = 40;
export const GIT_SPLITTER_PX = 4;

function clampRatio(ratio: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, ratio));
}

export function computeGitChangesPaneRatioBounds(containerHeightPx: number): {
  min: number;
  max: number;
} {
  const min = GIT_CHANGES_MIN_PX / containerHeightPx;
  const max =
    (containerHeightPx - GIT_HISTORY_MIN_PX - GIT_HISTORY_HEADER_PX - GIT_SPLITTER_PX) /
    containerHeightPx;
  return { min, max };
}

export function clampGitChangesPaneRatio(ratio: number, containerHeightPx?: number): number {
  if (containerHeightPx && containerHeightPx > 0) {
    const { min, max } = computeGitChangesPaneRatioBounds(containerHeightPx);
    if (min <= max) {
      return clampRatio(ratio, min, max);
    }
  }
  return clampRatio(ratio, GIT_CHANGES_RATIO_LOOSE_MIN, GIT_CHANGES_RATIO_LOOSE_MAX);
}

function readStoredRatio(key: string, fallback: number, containerHeightPx?: number): number {
  const raw = readStorageItem(key);
  const parsed = raw ? Number.parseFloat(raw) : Number.NaN;
  return Number.isFinite(parsed) ? clampGitChangesPaneRatio(parsed, containerHeightPx) : fallback;
}

function writeStoredRatio(key: string, ratio: number, containerHeightPx?: number): void {
  writeStorageItem(key, String(clampGitChangesPaneRatio(ratio, containerHeightPx)));
}

export function readGitChangesPaneRatio(containerHeightPx?: number): number {
  return readStoredRatio(
    GIT_CHANGES_PANE_RATIO_STORAGE_KEY,
    GIT_CHANGES_DEFAULT_RATIO,
    containerHeightPx,
  );
}

export function writeGitChangesPaneRatio(ratio: number, containerHeightPx?: number): void {
  writeStoredRatio(GIT_CHANGES_PANE_RATIO_STORAGE_KEY, ratio, containerHeightPx);
}

const WORKSPACE_SIDEBAR_EXPANDED_STORAGE_KEY = "spirit-desktop-workspace-sidebar-expanded-by-id";

const WORKSPACE_SIDEBAR_EXPANDED_MAX_ENTRIES = 200;

/** `false` = collapsed; missing or `true` = expanded (consistent with ThreadSidebar AnimatedCollapse). */
export type WorkspaceSidebarExpandedById = Record<string, boolean>;

function sanitizeWorkspaceSidebarExpandedById(value: unknown): WorkspaceSidebarExpandedById {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const record: WorkspaceSidebarExpandedById = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof key !== "string" || key.length === 0 || key.length > 512) {
      continue;
    }
    if (typeof entry === "boolean") {
      record[key] = entry;
    }
  }
  const keys = Object.keys(record);
  if (keys.length <= WORKSPACE_SIDEBAR_EXPANDED_MAX_ENTRIES) {
    return record;
  }
  const trimmed: WorkspaceSidebarExpandedById = {};
  for (const key of keys.slice(0, WORKSPACE_SIDEBAR_EXPANDED_MAX_ENTRIES)) {
    trimmed[key] = record[key]!;
  }
  return trimmed;
}

export function readWorkspaceSidebarExpandedById(): WorkspaceSidebarExpandedById {
  const raw = readStorageItem(WORKSPACE_SIDEBAR_EXPANDED_STORAGE_KEY);
  if (!raw) {
    return {};
  }
  try {
    return sanitizeWorkspaceSidebarExpandedById(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function writeWorkspaceSidebarExpandedById(value: WorkspaceSidebarExpandedById): void {
  writeStorageItem(
    WORKSPACE_SIDEBAR_EXPANDED_STORAGE_KEY,
    JSON.stringify(sanitizeWorkspaceSidebarExpandedById(value)),
  );
}

const SIDEBAR_WORKSPACE_SECTION_EXPANDED_KEY = "spirit-desktop-sidebar-workspace-section-expanded";
const SIDEBAR_NO_WORKSPACE_SECTION_EXPANDED_KEY =
  "spirit-desktop-sidebar-no-workspace-section-expanded";
const SIDEBAR_PINNED_SECTION_EXPANDED_KEY = "spirit-desktop-sidebar-pinned-section-expanded";

function readStoredBoolean(key: string, fallback: boolean): boolean {
  const raw = readStorageItem(key);
  if (raw === "false") {
    return false;
  }
  if (raw === "true") {
    return true;
  }
  return fallback;
}

function writeStoredBoolean(key: string, value: boolean): void {
  writeStorageItem(key, value ? "true" : "false");
}

export function readSidebarWorkspaceSectionExpanded(): boolean {
  return readStoredBoolean(SIDEBAR_WORKSPACE_SECTION_EXPANDED_KEY, true);
}

export function writeSidebarWorkspaceSectionExpanded(expanded: boolean): void {
  writeStoredBoolean(SIDEBAR_WORKSPACE_SECTION_EXPANDED_KEY, expanded);
}

export function readSidebarNoWorkspaceSectionExpanded(): boolean {
  return readStoredBoolean(SIDEBAR_NO_WORKSPACE_SECTION_EXPANDED_KEY, true);
}

export function writeSidebarNoWorkspaceSectionExpanded(expanded: boolean): void {
  writeStoredBoolean(SIDEBAR_NO_WORKSPACE_SECTION_EXPANDED_KEY, expanded);
}

export function readSidebarPinnedSectionExpanded(): boolean {
  return readStoredBoolean(SIDEBAR_PINNED_SECTION_EXPANDED_KEY, true);
}

export function writeSidebarPinnedSectionExpanded(expanded: boolean): void {
  writeStoredBoolean(SIDEBAR_PINNED_SECTION_EXPANDED_KEY, expanded);
}

const WORKSPACE_SIDEBAR_GROUP_ORDER_STORAGE_KEY = "spirit-desktop-workspace-sidebar-group-order";

const WORKSPACE_SIDEBAR_GROUP_ORDER_MAX_ENTRIES = 200;

function sanitizeWorkspaceSidebarGroupOrder(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const record: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > 512) {
      continue;
    }
    if (seen.has(entry)) {
      continue;
    }
    seen.add(entry);
    record.push(entry);
    if (record.length >= WORKSPACE_SIDEBAR_GROUP_ORDER_MAX_ENTRIES) {
      break;
    }
  }
  return record;
}

export function readWorkspaceSidebarGroupOrder(): string[] {
  const raw = readStorageItem(WORKSPACE_SIDEBAR_GROUP_ORDER_STORAGE_KEY);
  if (!raw) {
    return [];
  }
  try {
    return sanitizeWorkspaceSidebarGroupOrder(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function writeWorkspaceSidebarGroupOrder(ids: string[]): void {
  writeStorageItem(
    WORKSPACE_SIDEBAR_GROUP_ORDER_STORAGE_KEY,
    JSON.stringify(sanitizeWorkspaceSidebarGroupOrder(ids)),
  );
}
