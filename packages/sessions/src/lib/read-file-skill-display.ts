import {
  isSkillMarkdownPath,
  readFileToolDisplayBase,
} from "@spiritagent/instructions/skill-paths";

export { isSkillMarkdownPath } from "@spiritagent/instructions/skill-paths";

export function parseReadFilePathFromRequest(request: unknown): string {
  if (!request || typeof request !== "object") {
    return "";
  }
  const record = request as Record<string, unknown>;
  if (typeof record.path === "string") {
    return record.path;
  }
  if (typeof record.filePath === "string") {
    return record.filePath;
  }
  return "";
}

export function readFileVerbKey(path: string): "tool.use" | "tool.read" {
  return isSkillMarkdownPath(path) ? "tool.use" : "tool.read";
}

export function readFileHeadlineDetailForPath(
  rawPath: string,
  options: {
    emptyFileLabel: string;
    lineRange?: string;
    skillMarkdownContent?: string;
  },
): string {
  const lineRange = options.lineRange ?? "";
  const base = isSkillMarkdownPath(rawPath)
    ? readFileToolDisplayBase(rawPath, options.emptyFileLabel, {
        skillMarkdownContent: options.skillMarkdownContent,
      })
    : readFileToolDisplayBase(rawPath, options.emptyFileLabel);
  return `${base}${lineRange}`.trim();
}

function positiveLineNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

export function lineRangeForReadFile(offset: unknown, limit: unknown): string {
  const off = positiveLineNumber(offset);
  const lim = positiveLineNumber(limit);
  if (off !== undefined && lim !== undefined) {
    return ` ${off} - ${off + lim - 1}`;
  }
  if (off !== undefined) {
    return ` ${off} -`;
  }
  if (lim !== undefined) {
    return ` 1 - ${lim}`;
  }
  return "";
}
