export const BACKGROUND_TASK_ID_PATTERN = /^task_[a-f0-9]{12}$/u;

/** Display classification only; filesystem authorization is enforced by the host. */
export function backgroundTaskOutputKind(filePath: string): "execute" | undefined {
  const normalized = filePath.trim().replaceAll("\\", "/");
  const match = /(?:^|\/)tasks\/execute-(task_[a-f0-9]{12})\.log$/u.exec(normalized);
  return match ? "execute" : undefined;
}
