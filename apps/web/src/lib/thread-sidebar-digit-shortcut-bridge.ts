export type ThreadSidebarDigitShortcutBridge = {
  resolveVisibleSessions(): ReadonlyArray<{ sessionId: string }>;
};

let bridge: ThreadSidebarDigitShortcutBridge | null = null;

export function registerThreadSidebarDigitShortcut(
  registration: ThreadSidebarDigitShortcutBridge,
): void {
  bridge = registration;
}

export function unregisterThreadSidebarDigitShortcut(): void {
  bridge = null;
}

export function resolveVisibleSidebarSessionsForDigitShortcut(): ReadonlyArray<{
  sessionId: string;
}> {
  return bridge?.resolveVisibleSessions() ?? [];
}

export function resetThreadSidebarDigitShortcutBridgeForTests(): void {
  bridge = null;
}
