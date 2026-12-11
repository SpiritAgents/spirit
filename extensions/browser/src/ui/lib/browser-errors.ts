export function formatBrowserError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  return String(error);
}

export function warnBrowserError(operation: string, error: unknown): string {
  const message = formatBrowserError(error);
  console.warn(`[browser] ${operation} failed:`, error);
  return message;
}
