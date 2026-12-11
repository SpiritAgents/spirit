import type { ToolBlockSnapshot } from "@spiritagent/api/types";

export const FILE_DIFF_TOOL_NAMES = new Set([
  "create_file",
  "create_plan",
  "edit_file",
  "delete_file",
  "apply_patch",
]);

/** Upper bound for the full argument JSON of a file tool persisted in the conversation (roughly the sum of the two diff-side text limits). */
export const FILE_TOOL_DIFF_ARGUMENTS_JSON_MAX_BYTES = 8 * 1024 * 1024;

export function serializeFileToolDiffArgumentsJson(request: unknown): string | undefined {
  const json = JSON.stringify(request);
  if (new TextEncoder().encode(json).length > FILE_TOOL_DIFF_ARGUMENTS_JSON_MAX_BYTES) {
    return undefined;
  }
  return json;
}

/** On upsert during the approval/execution phases, keep the existing full JSON, so the diff resolver keeps a raw-request JSON even when the phase block's argsExcerpt is approval-shaped. */
export function preserveFileToolDiffArguments(
  toolName: string,
  attached: ToolBlockSnapshot,
  prior?: ToolBlockSnapshot,
): ToolBlockSnapshot {
  if (!FILE_DIFF_TOOL_NAMES.has(toolName)) {
    return attached;
  }
  if (attached.fileToolDiffArgumentsJson?.trim()) {
    return attached;
  }
  const fromPrior = prior?.fileToolDiffArgumentsJson?.trim();
  if (!fromPrior) {
    return attached;
  }
  return { ...attached, fileToolDiffArgumentsJson: fromPrior };
}
