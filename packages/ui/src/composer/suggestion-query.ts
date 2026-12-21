import { charCountToCodeUnitIndex, codeUnitIndexToCharCount } from "./path-utils.js";
import type {
  ActiveSkillSlashQuery,
  ActiveWorkspaceFileReferenceQuery,
} from "./composer-segment-model.js";
import { workspaceFilePlainToken, type RichSegment } from "./composer-segment-model.js";

function previousCodePointIndex(input: string, fromIndex: number): number {
  const previousIndex = fromIndex - 1;
  if (previousIndex <= 0) {
    return 0;
  }

  const codeUnit = input.charCodeAt(previousIndex);
  if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
    return previousIndex - 1;
  }
  return previousIndex;
}

function tokenStart(input: string, cursor: number): number {
  for (let index = cursor; index > 0;) {
    const previousIndex = previousCodePointIndex(input, index);
    const codePoint = input.codePointAt(previousIndex);
    if (codePoint === undefined) {
      break;
    }

    const char = String.fromCodePoint(codePoint);
    if (/\s/u.test(char)) {
      return index;
    }
    index = previousIndex;
  }

  return 0;
}

function tokenEnd(input: string, cursor: number): number {
  for (let index = cursor; index < input.length;) {
    const codePoint = input.codePointAt(index);
    if (codePoint === undefined) {
      break;
    }

    const char = String.fromCodePoint(codePoint);
    if (/\s/u.test(char)) {
      return index;
    }
    index += codePoint > 0xffff ? 2 : 1;
  }

  return input.length;
}

function queryAtCursor(
  trigger: "@" | "/",
  input: string,
  cursorChars: number,
): ActiveSkillSlashQuery | undefined {
  if (!input) {
    return undefined;
  }

  const cursor = charCountToCodeUnitIndex(input, cursorChars);
  const start = tokenStart(input, cursor);
  const end = tokenEnd(input, cursor);
  if (start >= end) {
    return undefined;
  }

  const token = input.slice(start, end);
  if (!token.startsWith(trigger)) {
    return undefined;
  }

  return {
    start: codeUnitIndexToCharCount(input, start),
    end: codeUnitIndexToCharCount(input, end),
    raw: token,
  };
}

export function currentSkillSlashQueryAtCursor(input: string, cursorChars: number) {
  return queryAtCursor("/", input, cursorChars);
}

function segmentPlainTextCharCount(seg: RichSegment): number {
  if (seg.kind === "text") {
    return Array.from(seg.value).length;
  }
  if (seg.kind === "workspaceFile") {
    return Array.from(workspaceFilePlainToken(seg.path)).length;
  }
  return 0;
}

/** Plain-text @ query, but not when the token is a finalized workspaceFile chip. */
export function currentWorkspaceFileReferenceQueryFromSegments(
  segments: RichSegment[],
  plainText: string,
  cursorChars: number,
): ActiveWorkspaceFileReferenceQuery | undefined {
  const query = queryAtCursor("@", plainText, cursorChars);
  if (!query) {
    return undefined;
  }

  let pos = 0;
  for (const seg of segments) {
    const len = segmentPlainTextCharCount(seg);
    const segStart = pos;
    const segEnd = pos + len;
    if (seg.kind === "workspaceFile" && query.start >= segStart && query.end <= segEnd) {
      return undefined;
    }
    pos = segEnd;
  }

  return query;
}
