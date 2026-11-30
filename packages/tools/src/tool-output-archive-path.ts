/**
 * Pure path check for tool output archives (no Node built-in dependencies; safe to import from the Desktop renderer).
 */

function normalizePath(filePath: string): string {
  return filePath.trim().replace(/\\/g, "/");
}

/** Archives live at `<data dir>/sessions/<session ID>/tool-outputs/<tool call ID>.txt`. */
export function isToolOutputArchivePath(filePath: string): boolean {
  return /(?:^|\/)sessions\/[^/]+\/tool-outputs\/[^/]+$/u.test(normalizePath(filePath));
}
