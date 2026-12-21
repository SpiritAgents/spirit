import { useEffect, useMemo, useState } from "react";
import type { BundledLanguage, TokensResult } from "shiki";

import type { DiffDisplayLine } from "./diff-display-lines.js";
import { EMPTY_HIGHLIGHT_HTML_STYLE } from "./spirit-message-code-highlight.js";
import { peekCachedShikiTokens, spiritShikiCodePlugin } from "./spirit-shiki-code-plugin.js";
import { SPIRIT_SHIKI_PLUS_THEMES } from "./spirit-shiki-themes.js";
import { shikiLanguageForMonacoId } from "./shiki-language-for-monaco.js";

export type DiffLineHighlightTokens = TokensResult["tokens"][number];

const DIFF_HIGHLIGHT_THEMES = [...SPIRIT_SHIKI_PLUS_THEMES] as ["light-plus", "dark-plus"];

function plainTokensForLine(content: string): DiffLineHighlightTokens {
  return [
    {
      content,
      color: "inherit",
      htmlStyle: EMPTY_HIGHLIGHT_HTML_STYLE as Record<string, string>,
      offset: 0,
    },
  ];
}

export function plainDiffLineTokens(lines: readonly DiffDisplayLine[]): DiffLineHighlightTokens[] {
  const output = Array.from<DiffLineHighlightTokens>({ length: lines.length });
  for (let i = 0; i < lines.length; i += 1) {
    output[i] = plainTokensForLine(lines[i]!.content);
  }
  return output;
}

function buildBatchCode(batchLines: readonly DiffDisplayLine[]): string {
  const parts = Array.from<string>({ length: batchLines.length });
  for (let i = 0; i < batchLines.length; i += 1) {
    const content = batchLines[i]!.content;
    parts[i] = content.includes("\n") ? content.replace(/\r?\n/g, " ") : content;
  }
  return parts.join("\n");
}

function partitionDiffLines(lines: readonly DiffDisplayLine[]): {
  singleBatch: boolean;
  oldIndices: number[];
  oldLines: DiffDisplayLine[];
  newIndices: number[];
  newLines: DiffDisplayLine[];
} {
  let hasDelete = false;
  let hasInsert = false;
  for (const line of lines) {
    if (line.kind === "delete") {
      hasDelete = true;
    } else if (line.kind === "insert") {
      hasInsert = true;
    }
    if (hasDelete && hasInsert) {
      break;
    }
  }
  if (!hasDelete || !hasInsert) {
    return {
      singleBatch: true,
      oldIndices: [],
      oldLines: [],
      newIndices: [],
      newLines: [],
    };
  }
  const oldIndices: number[] = [];
  const oldLines: DiffDisplayLine[] = [];
  const newIndices: number[] = [];
  const newLines: DiffDisplayLine[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.kind === "delete" || line.kind === "normal") {
      oldIndices.push(index);
      oldLines.push(line);
    }
    if (line.kind === "insert" || line.kind === "normal") {
      newIndices.push(index);
      newLines.push(line);
    }
  }
  return { singleBatch: false, oldIndices, oldLines, newIndices, newLines };
}

function mapBatchTokens(
  batchLines: readonly DiffDisplayLine[],
  highlighted: TokensResult,
): DiffLineHighlightTokens[] {
  const output = Array.from<DiffLineHighlightTokens>({ length: batchLines.length });
  for (let index = 0; index < batchLines.length; index += 1) {
    output[index] = highlighted.tokens[index] ?? plainTokensForLine(batchLines[index]!.content);
  }
  return output;
}

function mergeDualBatchTokens(
  lineCount: number,
  oldIndices: readonly number[],
  oldLines: readonly DiffDisplayLine[],
  oldTokens: readonly DiffLineHighlightTokens[],
  newIndices: readonly number[],
  newLines: readonly DiffDisplayLine[],
  newTokens: readonly DiffLineHighlightTokens[],
): DiffLineHighlightTokens[] {
  const output = Array.from<DiffLineHighlightTokens>({ length: lineCount });
  for (let i = 0; i < oldIndices.length; i += 1) {
    output[oldIndices[i]!] = oldTokens[i] ?? plainTokensForLine(oldLines[i]!.content);
  }
  for (let i = 0; i < newIndices.length; i += 1) {
    output[newIndices[i]!] = newTokens[i] ?? plainTokensForLine(newLines[i]!.content);
  }
  return output;
}

function tryHighlightDiffLinesFromCache(
  lines: readonly DiffDisplayLine[],
  language: BundledLanguage,
): DiffLineHighlightTokens[] | null {
  if (lines.length === 0) {
    return [];
  }
  const partitioned = partitionDiffLines(lines);
  if (partitioned.singleBatch) {
    const cached = peekCachedShikiTokens({
      code: buildBatchCode(lines),
      language,
      themes: DIFF_HIGHLIGHT_THEMES,
    });
    return cached ? mapBatchTokens(lines, cached) : null;
  }
  const oldCached = peekCachedShikiTokens({
    code: buildBatchCode(partitioned.oldLines),
    language,
    themes: DIFF_HIGHLIGHT_THEMES,
  });
  if (!oldCached) {
    return null;
  }
  const newCached = peekCachedShikiTokens({
    code: buildBatchCode(partitioned.newLines),
    language,
    themes: DIFF_HIGHLIGHT_THEMES,
  });
  if (!newCached) {
    return null;
  }
  return mergeDualBatchTokens(
    lines.length,
    partitioned.oldIndices,
    partitioned.oldLines,
    mapBatchTokens(partitioned.oldLines, oldCached),
    partitioned.newIndices,
    partitioned.newLines,
    mapBatchTokens(partitioned.newLines, newCached),
  );
}

function highlightCodeBatch(
  batchLines: readonly DiffDisplayLine[],
  language: BundledLanguage,
): Promise<DiffLineHighlightTokens[]> {
  if (batchLines.length === 0) {
    return Promise.resolve([]);
  }
  const code = buildBatchCode(batchLines);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (highlighted: TokensResult) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(mapBatchTokens(batchLines, highlighted));
    };

    try {
      const syncResult = spiritShikiCodePlugin.highlight(
        { code, language, themes: DIFF_HIGHLIGHT_THEMES },
        (highlighted) => {
          finish(highlighted as TokensResult);
        },
      );

      if (syncResult) {
        finish(syncResult as TokensResult);
      }
    } catch {
      if (!settled) {
        settled = true;
        resolve(plainDiffLineTokens(batchLines));
      }
    }
  });
}

/**
 * Highlights all lines in a diff using at most 2 batched Shiki calls:
 * - 1 call when the diff contains only context+insertions or only context+deletions.
 * - 2 parallel calls (old side: delete+normal, new side: insert+normal) when both exist,
 *   preserving multiline grammar state on each side without invoking Shiki per line.
 */
export async function highlightDiffLines(
  lines: readonly DiffDisplayLine[],
  language: BundledLanguage,
): Promise<DiffLineHighlightTokens[]> {
  if (lines.length === 0) {
    return [];
  }

  const partitioned = partitionDiffLines(lines);
  if (partitioned.singleBatch) {
    return highlightCodeBatch(lines, language);
  }

  const [oldTokens, newTokens] = await Promise.all([
    highlightCodeBatch(partitioned.oldLines, language),
    highlightCodeBatch(partitioned.newLines, language),
  ]);

  return mergeDualBatchTokens(
    lines.length,
    partitioned.oldIndices,
    partitioned.oldLines,
    oldTokens,
    partitioned.newIndices,
    partitioned.newLines,
    newTokens,
  );
}

export function useDiffLineHighlight(
  lines: DiffDisplayLine[],
  languageId: string,
): DiffLineHighlightTokens[] {
  const [highlighted, setHighlighted] = useState<{
    input: DiffDisplayLine[];
    language: BundledLanguage;
    tokens: DiffLineHighlightTokens[];
  } | null>(null);
  const shikiLanguage = useMemo(() => shikiLanguageForMonacoId(languageId), [languageId]);

  const cachedTokens = useMemo(
    () => (shikiLanguage ? tryHighlightDiffLinesFromCache(lines, shikiLanguage) : null),
    [lines, shikiLanguage],
  );

  useEffect(() => {
    if (!shikiLanguage || lines.length === 0 || cachedTokens !== null) {
      return undefined;
    }

    let cancelled = false;

    void (async () => {
      const results = await highlightDiffLines(lines, shikiLanguage);
      if (!cancelled) {
        setHighlighted({ input: lines, language: shikiLanguage, tokens: results });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [cachedTokens, lines, shikiLanguage]);

  const resolvedTokens =
    cachedTokens ??
    (highlighted?.input === lines && highlighted.language === shikiLanguage
      ? highlighted.tokens
      : null);

  return useMemo(() => resolvedTokens ?? plainDiffLineTokens(lines), [lines, resolvedTokens]);
}
