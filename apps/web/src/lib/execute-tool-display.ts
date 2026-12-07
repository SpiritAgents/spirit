import { EXECUTE_TOOL_NAME } from "@/lib/execute-tool-group";
import type { ToolBlockSnapshot } from "@/types";

function extractCodeFromJson(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as { code?: unknown };
    if (typeof parsed.code === "string" && parsed.code.trim()) {
      return parsed.code;
    }
  } catch {
    // Partial streaming JSON fallback: extract decoded prefix of `"code":"..."`.
    const match = /"code"\s*:\s*"((?:\\.|[^"\\])*)/u.exec(trimmed);
    if (match?.[1]) {
      try {
        const decoded = JSON.parse(`"${match[1]}"`) as string;
        if (decoded.trim()) return decoded;
      } catch {
        return match[1];
      }
    }
  }
  return undefined;
}

export function parseExecuteToolCode(tool: ToolBlockSnapshot): string | undefined {
  return (
    extractCodeFromJson(tool.argsExcerpt) ??
    (tool.backgroundTask?.kind === EXECUTE_TOOL_NAME && tool.backgroundTask.input.trim()
      ? tool.backgroundTask.input
      : undefined)
  );
}

export function formatExecuteToolSingleLinePreview(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const flattened = code
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  return flattened || undefined;
}
