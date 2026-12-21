import { CJK_TEXT_DELIMITER } from "../cjk.js";
import { plainTextLength, type RichSegment } from "./composer-segment-model.js";
import type { ComposerSuggestionMenuState } from "./suggestion-navigation.js";

// Periods and slashes can be part of a path. Line breaks and tabs always end a query.
const QUERY_BOUNDARY = /[\r\n\t\v\f\u2028\u2029,;:!?<>"`]/u;

/** Match only the text up to the caret. Both DOM offsets and segment edits use UTF-16. */
export function currentComposerSuggestionQuery(
  segments: readonly RichSegment[],
  text: string,
  cursor: number,
) {
  const end = Math.min(cursor, text.length);
  let runStart = 0;
  let offset = 0;
  for (const segment of segments) {
    if (offset >= end) break;
    offset += plainTextLength(segment);
    // File chips contribute an @ token, while other chips can have zero plain-text width.
    if (segment.kind !== "text") runStart = offset;
  }

  for (let start = end - 1; start >= runStart; start--) {
    const char = text[start]!;
    if (char !== "@" && char !== "/") continue;
    if (start > runStart && !/\s/u.test(text[start - 1]!)) continue;
    const raw = text.slice(start, end);
    if (/^[@/]\s/u.test(raw) || CJK_TEXT_DELIMITER.test(raw) || QUERY_BOUNDARY.test(raw)) return;
    return { start, end, raw };
  }
}

/** Navigation rows alone don't count as matches once the user moves on to prose. */
export function shouldShowSuggestionMenu(
  raw: string,
  items: ComposerSuggestionMenuState["items"],
): boolean {
  return (
    !/\s/u.test(raw) || items.some((item) => item.kind !== "back" && item.kind !== "sessions-entry")
  );
}
