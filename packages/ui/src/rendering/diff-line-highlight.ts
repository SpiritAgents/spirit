import { useEffect, useMemo, useState } from "react";
import type { BundledLanguage, TokensResult } from "shiki";

import type { DiffDisplayLine } from "./diff-display-lines.js";
import { plainHighlightResult } from "./spirit-message-code-highlight.js";
import { spiritShikiCodePlugin } from "./spirit-shiki-code-plugin.js";
import { SPIRIT_SHIKI_PLUS_THEMES } from "./spirit-shiki-themes.js";
import { shikiLanguageForMonacoId } from "./shiki-language-for-monaco.js";

export type DiffLineHighlightTokens = TokensResult["tokens"][number];

const DIFF_HIGHLIGHT_THEMES = [...SPIRIT_SHIKI_PLUS_THEMES] as ["light-plus", "dark-plus"];

function plainTokensForLine(content: string): DiffLineHighlightTokens {
  return plainHighlightResult(content).tokens[0] ?? [];
}

export function plainDiffLineTokens(lines: DiffDisplayLine[]): DiffLineHighlightTokens[] {
  return lines.map((line) => plainTokensForLine(line.content));
}

function highlightCodeBatch(
  batchLines: readonly DiffDisplayLine[],
  language: BundledLanguage,
): Promise<DiffLineHighlightTokens[]> {
  if (batchLines.length === 0) {
    return Promise.resolve([]);
  }
  const code = batchLines
    .map((line) =>
      line.content.includes("\n") ? line.content.replace(/\r?\n/g, " ") : line.content,
    )
    .join("\n");

  return new Promise((resolve) => {
    let settled = false;
    const finish = (highlighted: TokensResult) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(
        batchLines.map(
          (line, index) => highlighted.tokens[index] ?? plainTokensForLine(line.content),
        ),
      );
    };

    const syncResult = spiritShikiCodePlugin.highlight(
      { code, language, themes: DIFF_HIGHLIGHT_THEMES },
      (highlighted) => {
        finish(highlighted as TokensResult);
      },
    );

    if (syncResult) {
      finish(syncResult as TokensResult);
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
    return highlightCodeBatch(lines, language);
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

  const [oldTokens, newTokens] = await Promise.all([
    highlightCodeBatch(oldLines, language),
    highlightCodeBatch(newLines, language),
  ]);

  const output = Array.from<DiffLineHighlightTokens>({ length: lines.length });
  for (let i = 0; i < oldIndices.length; i += 1) {
    output[oldIndices[i]!] = oldTokens[i] ?? plainTokensForLine(oldLines[i]!.content);
  }
  for (let i = 0; i < newIndices.length; i += 1) {
    output[newIndices[i]!] = newTokens[i] ?? plainTokensForLine(newLines[i]!.content);
  }
  return output;
}

export function useDiffLineHighlight(
  lines: DiffDisplayLine[],
  languageId: string,
): DiffLineHighlightTokens[] {
  const plainTokens = useMemo(() => plainDiffLineTokens(lines), [lines]);
  const [highlighted, setHighlighted] = useState<{
    input: DiffDisplayLine[];
    language: BundledLanguage;
    tokens: DiffLineHighlightTokens[];
  } | null>(null);
  const shikiLanguage = useMemo(() => shikiLanguageForMonacoId(languageId), [languageId]);

  useEffect(() => {
    if (!shikiLanguage || lines.length === 0) {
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
  }, [lines, shikiLanguage]);

  return highlighted?.input === lines && highlighted.language === shikiLanguage
    ? highlighted.tokens
    : plainTokens;
}
