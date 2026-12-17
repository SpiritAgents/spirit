import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import {
  isToolWithLineDelta,
  toolLineDeltaFromArgumentsJson,
  type EditFileLineDelta,
} from "@spiritagent/sessions/lib/edit-file-line-delta";

export {
  lineChangeCounts,
  toolLineDeltaFromArgumentsJson,
  toolLineDeltaFromRequest,
  tryExtractPartialJsonStringValue,
  type EditFileLineDelta,
} from "@spiritagent/sessions/lib/edit-file-line-delta";

function resolveToolLineDelta(tool: ToolBlockSnapshot): EditFileLineDelta | undefined {
  if (!isToolWithLineDelta(tool.toolName)) {
    return undefined;
  }
  if (tool.editLineDelta) {
    return tool.editLineDelta;
  }
  if (tool.argsExcerpt?.trim()) {
    return toolLineDeltaFromArgumentsJson(tool.toolName, tool.argsExcerpt);
  }
  return undefined;
}

export function resolveToolLineDeltaForDisplay(
  tool: ToolBlockSnapshot,
): EditFileLineDelta | undefined {
  if (tool.phase === "failed") {
    return undefined;
  }
  return resolveToolLineDelta(tool);
}
