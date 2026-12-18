import type { DragEvent } from "react";

import { desktopShellPlatform } from "@/lib/desktop-shell";
import { DESKTOP_INSET_SURFACE } from "@spiritagent/ui/chrome";
import { cn } from "@spiritagent/ui/cn";

export const WORKSPACE_ENTRY_DRAG_MIME = "application/spirit-workspace-entry";

export const EXPLORER_ROW_TRIGGER_CLASS = cn(
  DESKTOP_INSET_SURFACE,
  "flex w-full min-w-0 items-center gap-1 rounded px-1 py-[3px] text-start outline-none",
  "text-foreground/90 hover:before:bg-canvas-hover",
  "focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
);

export const EXPLORER_ROW_ICON_CLASS = "shrink-0";
export const EXPLORER_DIR_CHEVRON_CLASS = "size-3.5 shrink-0 opacity-70";

export const EXPLORER_ROOT_CREATE_BUTTON_CLASS = cn(
  "inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground",
  "hover:bg-canvas-hover hover:text-chrome-emphasis",
);

export function explorerRowPaddingLeft(depth: number): number {
  return depth * 12 + 4;
}

export function workspacePlatformKey(base: string): string {
  const platform = desktopShellPlatform();
  if (platform === "darwin" || platform === "win32" || platform === "linux") {
    return `${base}.${platform}`;
  }
  return `${base}.linux`;
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function fileBasename(abs: string): string {
  const n = abs.replace(/\\/g, "/");
  const i = n.lastIndexOf("/");
  return i >= 0 ? n.slice(i + 1) || abs : abs;
}

export function parentWorkspaceRelativePath(relativePath: string): string {
  const posix = relativePath.replace(/\\/g, "/");
  const index = posix.lastIndexOf("/");
  return index >= 0 ? posix.slice(0, index) : "";
}

export function workspaceRelFromSelectedEntryKey(
  selectedEntryKey: string | null | undefined,
): string | null {
  if (!selectedEntryKey?.startsWith("workspace:")) {
    return null;
  }
  return selectedEntryKey.slice("workspace:".length);
}

export function collectAncestorDirectories(relativePath: string): string[] {
  const directories = [""];
  const segments = relativePath.split("/").filter((segment) => segment.length > 0);
  let current = "";
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    directories.push(current);
  }
  return directories;
}

export function focusRenameInput(input: HTMLInputElement, filename: string): void {
  input.focus({ preventScroll: true });
  const lastDot = filename.lastIndexOf(".");
  if (lastDot <= 0) {
    input.select();
    return;
  }
  input.setSelectionRange(0, lastDot);
}

export function isDragLeaveForCurrentTarget(event: DragEvent<HTMLElement>): boolean {
  const related = event.relatedTarget;
  if (!(related instanceof Node)) {
    return true;
  }
  return !event.currentTarget.contains(related);
}

export function isExplorerFolderDropTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return target.closest("[data-explorer-folder-drop]") !== null;
}

/** UL/LI gaps must not switch the parent-directory highlight; they only keep drop usable. */
export function isExplorerListChromeDragTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "UL" || tag === "LI";
}

/** Blank area of the file tree (container / list gaps), used to clear directory lingering. */
export function isExplorerTreeBlankTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  if (target.getAttribute("role") === "tree") {
    return true;
  }
  return isExplorerListChromeDragTarget(target);
}
