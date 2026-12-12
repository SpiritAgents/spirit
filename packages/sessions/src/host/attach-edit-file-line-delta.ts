import type { ToolBlockSnapshot } from "@spiritagent/api/types";

import {
  isToolWithLineDelta,
  lineChangeCounts,
  toolLineDeltaFromArgumentsJson,
  toolLineDeltaFromRequest,
  tryExtractPartialJsonStringValue,
  type EditFileLineDelta,
} from "../lib/edit-file-line-delta.js";

/** apply_patch delete_file: the doomed path lives under operation.path (parsed or in-flight). */
function extractApplyPatchDeleteFilePath(
  request?: unknown,
  argumentsJson?: string,
): string | undefined {
  const extract = (record: Record<string, unknown>): string | undefined => {
    const operation = record.operation;
    if (!operation || typeof operation !== "object" || Array.isArray(operation)) {
      return undefined;
    }
    const op = operation as Record<string, unknown>;
    if (op.type !== "delete_file") {
      return undefined;
    }
    const pathValue = op.path;
    return typeof pathValue === "string" && pathValue.trim() ? pathValue.trim() : undefined;
  };

  if (request && typeof request === "object") {
    const fromRequest = extract(request as Record<string, unknown>);
    if (fromRequest) {
      return fromRequest;
    }
  }

  const trimmed = argumentsJson?.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object") {
      return extract(parsed as Record<string, unknown>);
    }
    return undefined;
  } catch {
    if (tryExtractPartialJsonStringValue(trimmed, "type") !== "delete_file") {
      return undefined;
    }
    const partial = tryExtractPartialJsonStringValue(trimmed, "path");
    return partial?.trim() ? partial.trim() : undefined;
  }
}

function extractDeleteFilePath(
  toolName: string,
  request?: unknown,
  argumentsJson?: string,
): string | undefined {
  if (toolName !== "delete_file") {
    return undefined;
  }

  if (request && typeof request === "object") {
    const pathValue = (request as Record<string, unknown>).path;
    if (typeof pathValue === "string" && pathValue.trim()) {
      return pathValue.trim();
    }
  }

  const trimmed = argumentsJson?.trim();
  if (!trimmed) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object") {
      const pathValue = (parsed as Record<string, unknown>).path;
      if (typeof pathValue === "string" && pathValue.trim()) {
        return pathValue.trim();
      }
    }
  } catch {
    const partial = tryExtractPartialJsonStringValue(trimmed, "path");
    if (partial?.trim()) {
      return partial.trim();
    }
  }

  return undefined;
}

export type AttachEditFileLineDeltaSource = {
  request?: unknown;
  argumentsJson?: string;
  /** Streaming-argument preview phase: large edits skip the LCS; it is computed on completion. */
  preview?: boolean;
  resolveDeleteFileLines?: (inputPath: string) => EditFileLineDelta | undefined;
  resolveDeleteFileBaseline?: (inputPath: string) => string | undefined;
};

export function attachEditFileLineDelta(
  tool: ToolBlockSnapshot,
  source: AttachEditFileLineDeltaSource,
): ToolBlockSnapshot {
  if (!isToolWithLineDelta(tool.toolName)) {
    return tool;
  }

  const phaseOptions = source.preview === true ? { preview: true } : undefined;
  let delta: EditFileLineDelta | undefined;
  if (tool.toolName === "apply_patch" && tool.fileChangeDiff) {
    // Post-execution: the executor's exact pair gives a git-style line stat (same as edit_file).
    const pairDelta = lineChangeCounts(tool.fileChangeDiff.before, tool.fileChangeDiff.after);
    delta = pairDelta.added > 0 || pairDelta.removed > 0 ? pairDelta : undefined;
  } else {
    delta =
      source.argumentsJson !== undefined
        ? toolLineDeltaFromArgumentsJson(tool.toolName, source.argumentsJson, phaseOptions)
        : toolLineDeltaFromRequest(tool.toolName, source.request, phaseOptions);
  }

  const deleteInputPath =
    tool.toolName === "delete_file"
      ? extractDeleteFilePath(tool.toolName, source.request, source.argumentsJson)
      : tool.toolName === "apply_patch"
        ? extractApplyPatchDeleteFilePath(source.request, source.argumentsJson)
        : undefined;

  if (!delta && deleteInputPath && source.resolveDeleteFileLines) {
    delta = source.resolveDeleteFileLines(deleteInputPath);
  }

  let deleteFileBaselineText = tool.deleteFileBaselineText;
  if (deleteInputPath && source.resolveDeleteFileBaseline && deleteFileBaselineText === undefined) {
    const baseline = source.resolveDeleteFileBaseline(deleteInputPath);
    if (baseline !== undefined) {
      deleteFileBaselineText = baseline;
    }
  }

  if (!delta && deleteFileBaselineText === undefined) {
    const { editLineDelta: _removed, deleteFileBaselineText: _baseline, ...rest } = tool;
    return rest;
  }

  return {
    ...tool,
    ...(delta ? { editLineDelta: delta } : {}),
    ...(deleteFileBaselineText !== undefined ? { deleteFileBaselineText } : {}),
  };
}

/** After delete_file completes the file no longer exists, so the line counts computed before execution must be preserved. */
export function preserveDeleteFileLineDelta(
  toolName: string,
  attached: ToolBlockSnapshot,
  priorDelta?: EditFileLineDelta,
): ToolBlockSnapshot {
  if (toolName !== "delete_file" || attached.editLineDelta || !priorDelta) {
    return attached;
  }
  return { ...attached, editLineDelta: priorDelta };
}

/** After delete_file completes, the full-text baseline frozen before execution must be preserved. */
export function preserveDeleteFileBaseline(
  toolName: string,
  attached: ToolBlockSnapshot,
  priorBaseline?: string,
): ToolBlockSnapshot {
  if (toolName !== "delete_file" || attached.deleteFileBaselineText || !priorBaseline) {
    return attached;
  }
  return { ...attached, deleteFileBaselineText: priorBaseline };
}
