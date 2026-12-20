/**
 * Applies headerless V4A diffs (OpenAI apply_patch format).
 * Ported from openai-agents-js applyDiff.ts.
 */

export type ApplyDiffMode = "default" | "create";

type Chunk = { origIndex: number; delLines: string[]; insLines: string[] };

type ParserState = { lines: string[]; index: number; fuzz: number };

type SourceLineCache = {
  readonly lines: readonly string[];
  trimmedEnd?: Array<string | undefined>;
  trimmed?: Array<string | undefined>;
};

const END_PATCH = "*** End Patch";
const END_FILE = "*** End of File";
const END_SECTION_MARKERS = [
  END_PATCH,
  "*** Update File:",
  "*** Delete File:",
  "*** Add File:",
  END_FILE,
];
const SECTION_TERMINATORS = [END_PATCH, "*** Update File:", "*** Delete File:", "*** Add File:"];

export function applyDiff(input: string, diff: string, mode: ApplyDiffMode = "default"): string {
  const newline = detectNewline(input, diff, mode);
  const diffLines = normalizeDiffLines(diff);
  if (mode === "create") {
    return parseCreateDiff(diffLines, newline);
  }

  const inputLines = splitInputLines(input);
  const { chunks } = parseUpdateDiff(diffLines, inputLines);
  return applyChunks(inputLines, chunks, newline);
}

function normalizeDiffLines(diff: string): string[] {
  const lines = diff.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.endsWith("\r")) {
      lines[i] = line.slice(0, -1);
    }
  }
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function splitInputLines(input: string): string[] {
  const lines = input.split("\n");
  if (!input.includes("\r")) {
    return lines;
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.endsWith("\r")) {
      lines[i] = line.slice(0, -1);
    }
  }
  return lines;
}

function detectNewlineFromText(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function detectNewline(input: string, diff: string, mode: ApplyDiffMode): string {
  if (mode !== "create" && input.includes("\n")) {
    return detectNewlineFromText(input);
  }
  return detectNewlineFromText(diff);
}

function isDone(state: ParserState, prefixes: readonly string[]): boolean {
  if (state.index >= state.lines.length) {
    return true;
  }
  return prefixes.some((prefix) => state.lines[state.index]?.startsWith(prefix));
}

function readStr(state: ParserState, prefix: string): string {
  const current = state.lines[state.index];
  if (typeof current === "string" && current.startsWith(prefix)) {
    state.index += 1;
    return current.slice(prefix.length);
  }
  return "";
}

function parseCreateDiff(lines: string[], newline: string): string {
  const parser: ParserState = {
    lines: [...lines, END_PATCH],
    index: 0,
    fuzz: 0,
  };
  const output: string[] = [];

  while (!isDone(parser, SECTION_TERMINATORS)) {
    const line = parser.lines[parser.index] ?? "";
    parser.index += 1;
    // Models often put a bare @@ anchor on the first line of a create_file diff (same as update); upstream parseCreateDiff does not skip it
    if (line === "@@" || line.startsWith("@@ ")) {
      continue;
    }
    if (!line.startsWith("+")) {
      throw new Error(`Invalid Add File Line: ${line}`);
    }
    output.push(line.slice(1));
  }

  return output.join(newline);
}

function parseUpdateDiff(
  lines: string[],
  inputLines: readonly string[],
): { chunks: Chunk[]; fuzz: number } {
  const parser: ParserState = {
    lines: [...lines, END_PATCH],
    index: 0,
    fuzz: 0,
  };
  const sourceCache: SourceLineCache = { lines: inputLines };
  const chunks: Chunk[] = [];
  let cursor = 0;

  while (!isDone(parser, END_SECTION_MARKERS)) {
    const anchor = readStr(parser, "@@ ");
    const hasBareAnchor = !anchor && parser.lines[parser.index] === "@@";
    if (hasBareAnchor) {
      parser.index += 1;
    }

    if (!(anchor || hasBareAnchor || cursor === 0)) {
      throw new Error(`Invalid Line:\n${parser.lines[parser.index]}`);
    }

    if (anchor.trim()) {
      cursor = advanceCursorToAnchor(anchor, sourceCache, cursor, parser);
    }

    const section = readSection(parser.lines, parser.index);
    const findResult = findContext(sourceCache, section.nextContext, cursor, section.eof);
    if (findResult.newIndex === -1) {
      const ctxText = section.nextContext.join("\n");
      if (section.eof) {
        throw new Error(`Invalid EOF Context ${cursor}:\n${ctxText}`);
      }
      throw new Error(`Invalid Context ${cursor}:\n${ctxText}`);
    }

    cursor = findResult.newIndex + section.nextContext.length;
    parser.fuzz += findResult.fuzz;
    parser.index = section.endIndex;

    for (const ch of section.sectionChunks) {
      chunks.push({ ...ch, origIndex: ch.origIndex + findResult.newIndex });
    }
  }

  return { chunks, fuzz: parser.fuzz };
}

function getTrimmedEnd(cache: SourceLineCache, index: number): string {
  let trimmedEnd = cache.trimmedEnd;
  if (!trimmedEnd) {
    trimmedEnd = [];
    trimmedEnd.length = cache.lines.length;
    cache.trimmedEnd = trimmedEnd;
  }
  let value = trimmedEnd[index];
  if (value === undefined) {
    value = (cache.lines[index] ?? "").trimEnd();
    trimmedEnd[index] = value;
  }
  return value;
}

function getTrimmed(cache: SourceLineCache, index: number): string {
  let trimmed = cache.trimmed;
  if (!trimmed) {
    trimmed = [];
    trimmed.length = cache.lines.length;
    cache.trimmed = trimmed;
  }
  let value = trimmed[index];
  if (value === undefined) {
    value = (cache.lines[index] ?? "").trim();
    trimmed[index] = value;
  }
  return value;
}

function advanceCursorToAnchor(
  anchor: string,
  cache: SourceLineCache,
  cursor: number,
  parser: ParserState,
): number {
  const inputLines = cache.lines;
  const boundedCursor = Math.min(cursor, inputLines.length);
  let found = false;

  let seenBeforeCursor = false;
  for (let i = 0; i < boundedCursor; i += 1) {
    if (inputLines[i] === anchor) {
      seenBeforeCursor = true;
      break;
    }
  }

  if (!seenBeforeCursor) {
    for (let i = cursor; i < inputLines.length; i += 1) {
      if (inputLines[i] === anchor) {
        cursor = i + 1;
        found = true;
        break;
      }
    }
  }

  if (!found) {
    const trimmedAnchor = anchor.trim();
    let trimmedSeenBeforeCursor = false;
    for (let i = 0; i < boundedCursor; i += 1) {
      if (getTrimmed(cache, i) === trimmedAnchor) {
        trimmedSeenBeforeCursor = true;
        break;
      }
    }
    if (!trimmedSeenBeforeCursor) {
      for (let i = cursor; i < inputLines.length; i += 1) {
        if (getTrimmed(cache, i) === trimmedAnchor) {
          cursor = i + 1;
          parser.fuzz += 1;
          found = true;
          break;
        }
      }
    }
  }

  return cursor;
}

function readSection(
  lines: string[],
  startIndex: number,
): {
  nextContext: string[];
  sectionChunks: Chunk[];
  endIndex: number;
  eof: boolean;
} {
  const context: string[] = [];
  let delLines: string[] = [];
  let insLines: string[] = [];
  const sectionChunks: Chunk[] = [];
  let mode: "keep" | "add" | "delete" = "keep";
  let index = startIndex;
  const origIndex = index;

  while (index < lines.length) {
    const raw = lines[index] ?? "";
    if (
      raw.startsWith("@@") ||
      raw.startsWith(END_PATCH) ||
      raw.startsWith("*** Update File:") ||
      raw.startsWith("*** Delete File:") ||
      raw.startsWith("*** Add File:") ||
      raw.startsWith(END_FILE)
    ) {
      break;
    }
    if (raw === "***") {
      break;
    }
    if (raw.startsWith("***")) {
      throw new Error(`Invalid Line: ${raw}`);
    }

    index += 1;
    const lastMode = mode;
    let line: string = raw;
    if (line === "") {
      line = " ";
    }

    if (line[0] === "+") {
      mode = "add";
    } else if (line[0] === "-") {
      mode = "delete";
    } else if (line[0] === " ") {
      mode = "keep";
    } else {
      throw new Error(`Invalid Line: ${line}`);
    }

    line = line.slice(1);

    const switchingToContext = mode === "keep" && lastMode !== mode;
    if (switchingToContext && (insLines.length > 0 || delLines.length > 0)) {
      sectionChunks.push({
        origIndex: context.length - delLines.length,
        delLines,
        insLines,
      });
      delLines = [];
      insLines = [];
    }

    if (mode === "delete") {
      delLines.push(line);
      context.push(line);
    } else if (mode === "add") {
      insLines.push(line);
    } else {
      context.push(line);
    }
  }

  if (insLines.length > 0 || delLines.length > 0) {
    sectionChunks.push({
      origIndex: context.length - delLines.length,
      delLines,
      insLines,
    });
  }

  if (index < lines.length && lines[index] === END_FILE) {
    return { nextContext: context, sectionChunks, endIndex: index + 1, eof: true };
  }

  if (index === origIndex) {
    throw new Error(`Nothing in this section - index=${index} ${lines[index]}`);
  }

  return { nextContext: context, sectionChunks, endIndex: index, eof: false };
}

function findContext(
  cache: SourceLineCache,
  context: string[],
  start: number,
  eof: boolean,
): { newIndex: number; fuzz: number } {
  if (eof) {
    const endStart = Math.max(0, cache.lines.length - context.length);
    const endMatch = findContextCore(cache, context, endStart);
    if (endMatch.newIndex !== -1) {
      return endMatch;
    }
    const fallback = findContextCore(cache, context, start);
    return { newIndex: fallback.newIndex, fuzz: fallback.fuzz + 10000 };
  }
  return findContextCore(cache, context, start);
}

function findContextCore(
  cache: SourceLineCache,
  context: string[],
  start: number,
): { newIndex: number; fuzz: number } {
  const ctxLen = context.length;
  if (ctxLen === 0) {
    return { newIndex: start, fuzz: 0 };
  }

  const lines = cache.lines;
  const maxStart = lines.length - ctxLen;
  if (start > maxStart) {
    return { newIndex: -1, fuzz: 0 };
  }

  const firstExact = context[0]!;
  for (let i = start; i <= maxStart; i += 1) {
    if (lines[i] !== firstExact) {
      continue;
    }
    let matched = true;
    for (let j = 1; j < ctxLen; j += 1) {
      if (lines[i + j] !== context[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return { newIndex: i, fuzz: 0 };
    }
  }

  const trimmedEndCtx = context.map((value) => value.trimEnd());
  const firstTrimmedEnd = trimmedEndCtx[0]!;
  for (let i = start; i <= maxStart; i += 1) {
    if (getTrimmedEnd(cache, i) !== firstTrimmedEnd) {
      continue;
    }
    let matched = true;
    for (let j = 1; j < ctxLen; j += 1) {
      if (getTrimmedEnd(cache, i + j) !== trimmedEndCtx[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return { newIndex: i, fuzz: 1 };
    }
  }

  const trimmedCtx = context.map((value) => value.trim());
  const firstTrimmed = trimmedCtx[0]!;
  for (let i = start; i <= maxStart; i += 1) {
    if (getTrimmed(cache, i) !== firstTrimmed) {
      continue;
    }
    let matched = true;
    for (let j = 1; j < ctxLen; j += 1) {
      if (getTrimmed(cache, i + j) !== trimmedCtx[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return { newIndex: i, fuzz: 100 };
    }
  }

  return { newIndex: -1, fuzz: 0 };
}

function applyChunks(origLines: readonly string[], chunks: Chunk[], newline: string): string {
  const destLines: string[] = [];
  let origIndex = 0;

  for (const chunk of chunks) {
    if (chunk.origIndex > origLines.length) {
      throw new Error(
        `applyDiff: chunk.origIndex ${chunk.origIndex} > input length ${origLines.length}`,
      );
    }
    if (origIndex > chunk.origIndex) {
      throw new Error(`applyDiff: overlapping chunk at ${chunk.origIndex} (cursor ${origIndex})`);
    }

    for (let i = origIndex; i < chunk.origIndex; i += 1) {
      destLines.push(origLines[i]!);
    }
    origIndex = chunk.origIndex;

    for (let i = 0; i < chunk.insLines.length; i += 1) {
      destLines.push(chunk.insLines[i]!);
    }

    origIndex += chunk.delLines.length;
  }

  for (let i = origIndex; i < origLines.length; i += 1) {
    destLines.push(origLines[i]!);
  }
  return destLines.join(newline);
}
