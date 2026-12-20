import type { SidebarSessionDragPayload } from "@/contexts/conversation-split-context";

const SIDEBAR_SESSION_DRAG_MIME = "application/x-spirit-sidebar-session";

export function setSidebarSessionDragData(
  dataTransfer: DataTransfer,
  payload: SidebarSessionDragPayload,
): void {
  dataTransfer.setData(SIDEBAR_SESSION_DRAG_MIME, JSON.stringify(payload));
  dataTransfer.effectAllowed = "copy";
}

export function hasSidebarSessionDragData(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes(SIDEBAR_SESSION_DRAG_MIME);
}

export function isSidebarSessionDragBlockedTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(target.closest('input, textarea, select, [role="menuitem"], [data-no-session-drag]'))
  );
}
