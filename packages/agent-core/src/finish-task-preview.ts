export function finishTaskNoticeFromSummary(summary: string): string {
  const normalized = summary.trim();
  if (!normalized) {
    return "Task completed.";
  }
  return `Task completed: ${normalized}.`;
}
