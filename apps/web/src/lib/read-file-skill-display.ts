import {
  isSkillMarkdownPath,
  readFileToolDisplayBase,
} from "@spiritagent/instructions/skill-paths";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { parseToolArgsExcerpt } from "./tool-args-excerpt.js";

export { isSkillMarkdownPath } from "@spiritagent/instructions/skill-paths";

export function parseReadFilePathFromToolSnapshot(
  tool: Pick<ToolBlockSnapshot, "argsExcerpt" | "headline" | "detailLines">,
): string {
  const parsed = parseToolArgsExcerpt(tool.argsExcerpt);
  if (parsed) {
    if (typeof parsed.path === "string") {
      return parsed.path;
    }
    if (typeof parsed.filePath === "string") {
      return parsed.filePath;
    }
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

export function parseReadFileRequestRecordFromArgsExcerpt(
  argsExcerpt: string | undefined,
): Record<string, unknown> | undefined {
  return parseToolArgsExcerpt(argsExcerpt);
}

const STORED_READ_FILE_USE_HEADLINES = new Set([
  "使用",
  "使用中",
  "已使用",
  "Use",
  "Using",
  "Used",
]);

export function storedReadFileHeadlineUsesSkillVerb(headline: string): boolean {
  return STORED_READ_FILE_USE_HEADLINES.has(headline.trim());
}
