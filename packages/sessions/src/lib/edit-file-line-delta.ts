export type EditFileLineDelta = {
  added: number;
  removed: number;
};

const TOOLS_WITH_LINE_DELTA = new Set(["edit_file", "create_file", "delete_file", "apply_patch"]);

export function isToolWithLineDelta(toolName: string): boolean {
  return TOOLS_WITH_LINE_DELTA.has(toolName);
}

function splitLines(text: string): string[] {
  if (!text) {
    return [];
  }
  return text.includes("\r") ? text.split(/\r?\n/u) : text.split("\n");
}

function countLines(text: string): number {
  if (!text) {
    return 0;
  }
  let count = 1;
  let pos = text.indexOf("\n");
  while (pos !== -1) {
    count += 1;
    pos = text.indexOf("\n", pos + 1);
  }
  return count;
}

/**
 * During the preview (streaming arguments) phase every incremental batch recomputes the LCS;
 * on large edits O(n·m) would stall the event loop.
 * Beyond this trimmed cell count (changed old lines × changed new lines) preview skips the stats;
 * the tool-completed event computes them in full.
 */
const PREVIEW_MAX_LCS_CELLS = 40_000;
const COMMON_LINE_FILTER_THRESHOLD = 16_384;
const MAX_FULL_LCS_CELLS = 4_000_000;

function lcsDp(
  a: readonly string[],
  aStart: number,
  aLen: number,
  b: readonly string[],
  bStart: number,
  bLen: number,
): number {
  let prev = new Uint32Array(bLen + 1);
  let curr = new Uint32Array(bLen + 1);

  for (let i = 0; i < aLen; i += 1) {
    const aLine = a[aStart + i]!;
    for (let j = 1; j <= bLen; j += 1) {
      if (aLine === b[bStart + j - 1]) {
        curr[j] = prev[j - 1]! + 1;
      } else {
        const up = prev[j]!;
        const left = curr[j - 1]!;
        curr[j] = up >= left ? up : left;
      }
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  return prev[bLen]!;
}

function multisetIntersectionCount(
  a: readonly string[],
  aStart: number,
  aLen: number,
  b: readonly string[],
  bStart: number,
  bLen: number,
): number {
  const counts = new Map<string, number>();
  for (let i = 0; i < bLen; i += 1) {
    const line = b[bStart + i]!;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  let matched = 0;
  for (let i = 0; i < aLen; i += 1) {
    const line = a[aStart + i]!;
    const remaining = counts.get(line);
    if (remaining !== undefined && remaining > 0) {
      matched += 1;
      if (remaining === 1) {
        counts.delete(line);
      } else {
        counts.set(line, remaining - 1);
      }
    }
  }
  return matched;
}

/**
 * Bounded Hunt-Szymanski LCS (`O(totalMatches log bLen)`). Returns `undefined` when the number of
 * cross-side line match pairs exceeds `maxMatches` (pathological repeated-line inputs).
 */
function boundedHuntSzymanskiLcs(
  a: readonly string[],
  aStart: number,
  aLen: number,
  b: readonly string[],
  bStart: number,
  bLen: number,
  maxMatches: number,
): number | undefined {
  const positionsByLine = new Map<string, number[]>();
  // Store indices in descending order so each line in `a` extends LIS tails right-to-left.
  for (let j = bLen - 1; j >= 0; j -= 1) {
    const line = b[bStart + j]!;
    const list = positionsByLine.get(line);
    if (list) {
      list.push(j);
    } else {
      positionsByLine.set(line, [j]);
    }
  }

  let totalMatches = 0;
  for (let i = 0; i < aLen; i += 1) {
    const list = positionsByLine.get(a[aStart + i]!);
    if (list) {
      totalMatches += list.length;
      if (totalMatches > maxMatches) {
        return undefined;
      }
    }
  }

  const tails: number[] = [];
  for (let i = 0; i < aLen; i += 1) {
    const list = positionsByLine.get(a[aStart + i]!);
    if (!list) {
      continue;
    }
    for (let k = 0; k < list.length; k += 1) {
      const pos = list[k]!;
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (tails[mid]! < pos) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      if (lo === tails.length) {
        tails.push(pos);
      } else {
        tails[lo] = pos;
      }
    }
  }

  return tails.length;
}

function longestCommonSubsequenceLength(
  a: readonly string[],
  aStart: number,
  aLen: number,
  b: readonly string[],
  bStart: number,
  bLen: number,
): number {
  if (aLen === 0 || bLen === 0) {
    return 0;
  }

  // Ensure the DP row buffer uses the shorter sequence.
  if (bLen > aLen) {
    return longestCommonSubsequenceLength(b, bStart, bLen, a, aStart, aLen);
  }

  if (aLen * bLen <= COMMON_LINE_FILTER_THRESHOLD) {
    return lcsDp(a, aStart, aLen, b, bStart, bLen);
  }

  // Lines absent from the other side can never participate in an LCS; filtering them
  // preserves the exact LCS length while turning large disjoint replacements into O(N + M).
  const bSet = new Set<string>();
  for (let i = 0; i < bLen; i += 1) {
    bSet.add(b[bStart + i]!);
  }
  const filteredA: string[] = [];
  const commonSet = new Set<string>();
  for (let i = 0; i < aLen; i += 1) {
    const line = a[aStart + i]!;
    if (bSet.has(line)) {
      filteredA.push(line);
      commonSet.add(line);
    }
  }
  if (filteredA.length === 0) {
    return 0;
  }

  const filteredB: string[] = [];
  for (let i = 0; i < bLen; i += 1) {
    const line = b[bStart + i]!;
    if (commonSet.has(line)) {
      filteredB.push(line);
    }
  }
  if (filteredB.length === 0) {
    return 0;
  }

  let fStart = 0;
  const fMin = Math.min(filteredA.length, filteredB.length);
  while (fStart < fMin && filteredA[fStart] === filteredB[fStart]) {
    fStart += 1;
  }
  let faEnd = filteredA.length;
  let fbEnd = filteredB.length;
  while (faEnd > fStart && fbEnd > fStart && filteredA[faEnd - 1] === filteredB[fbEnd - 1]) {
    faEnd -= 1;
    fbEnd -= 1;
  }
  const matchedEdges = fStart + (filteredA.length - faEnd);
  const remALen = faEnd - fStart;
  const remBLen = fbEnd - fStart;
  if (remALen === 0 || remBLen === 0) {
    return matchedEdges;
  }

  if (remALen * remBLen > MAX_FULL_LCS_CELLS) {
    // First attempt exact Hunt-Szymanski LCS for sparse/realistic large diffs (e.g. block moves).
    const sparseLcs = boundedHuntSzymanskiLcs(
      filteredA,
      fStart,
      remALen,
      filteredB,
      fStart,
      remBLen,
      MAX_FULL_LCS_CELLS,
    );
    if (sparseLcs !== undefined) {
      return matchedEdges + sparseLcs;
    }
    // Bound truly pathological repeated-line inputs so the event loop never stalls. Because prefix
    // trimming guarantees `filteredA[fStart] !== filteredB[fStart]`, clamp equal-length reorders
    // strictly below `remALen` so non-identical edits never collapse to zero delta.
    const approx = multisetIntersectionCount(
      filteredA,
      fStart,
      remALen,
      filteredB,
      fStart,
      remBLen,
    );
    const maxPossible = remALen === remBLen ? remALen - 1 : Math.min(remALen, remBLen);
    return matchedEdges + Math.min(approx, maxPossible);
  }

  if (remBLen > remALen) {
    return matchedEdges + lcsDp(filteredB, fStart, remBLen, filteredA, fStart, remALen);
  }
  return matchedEdges + lcsDp(filteredA, fStart, remALen, filteredB, fStart, remBLen);
}

function lineChangeCountsFromLines(
  oldLines: readonly string[],
  newLines: readonly string[],
  preview: boolean,
): EditFileLineDelta | undefined {
  let start = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (start < minLen && oldLines[start] === newLines[start]) {
    start += 1;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const aLen = oldEnd - start;
  const bLen = newEnd - start;
  if (aLen === 0 || bLen === 0) {
    return { removed: aLen, added: bLen };
  }

  if (preview && aLen * bLen > PREVIEW_MAX_LCS_CELLS) {
    return undefined;
  }

  const lcs = longestCommonSubsequenceLength(oldLines, start, aLen, newLines, start, bLen);
  return {
    removed: aLen - lcs,
    added: bLen - lcs,
  };
}

/** Line-level insert/delete counts via LCS length (git-style stat, not char diff). */
export function lineChangeCounts(oldText: string, newText: string): EditFileLineDelta {
  if (oldText === newText) {
    return { removed: 0, added: 0 };
  }
  return lineChangeCountsFromLines(splitLines(oldText), splitLines(newText), false)!;
}

function lineChangeCountsForPhase(
  oldText: string,
  newText: string,
  preview: boolean,
): EditFileLineDelta | undefined {
  if (oldText === newText) {
    return { removed: 0, added: 0 };
  }
  return lineChangeCountsFromLines(splitLines(oldText), splitLines(newText), preview);
}

function decodedEscapeChar(esc: string): string {
  switch (esc) {
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case '"':
      return '"';
    case "\\":
      return "\\";
    case "/":
      return "/";
    case "b":
      return "\b";
    case "f":
      return "\f";
    default:
      return esc;
  }
}

function isWhitespaceChar(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  if (code === 32 || code === 9 || code === 10 || code === 13) {
    return true;
  }
  if (code < 128) {
    return false;
  }
  return /\s/u.test(text[index]!);
}

function isHexDigitCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

/** Read a JSON string field from complete or in-flight tool argument JSON. */
export function tryExtractPartialJsonStringValue(
  argumentsJson: string,
  key: string,
): string | undefined {
  const marker = `"${key}"`;
  const keyIdx = argumentsJson.indexOf(marker);
  if (keyIdx < 0) {
    return undefined;
  }

  const len = argumentsJson.length;
  let i = keyIdx + marker.length;
  while (i < len && isWhitespaceChar(argumentsJson, i)) {
    i += 1;
  }
  if (i >= len || argumentsJson.charCodeAt(i) !== 58 /* ':' */) {
    return undefined;
  }
  i += 1;
  while (i < len && isWhitespaceChar(argumentsJson, i)) {
    i += 1;
  }
  if (i >= len || argumentsJson.charCodeAt(i) !== 34 /* '"' */) {
    return undefined;
  }
  i += 1;

  let result = "";
  let chunkStart = i;
  while (i < len) {
    const code = argumentsJson.charCodeAt(i);
    if (code === 34 /* '"' */) {
      if (chunkStart < i) {
        result =
          result.length === 0
            ? argumentsJson.slice(chunkStart, i)
            : result + argumentsJson.slice(chunkStart, i);
      }
      return result;
    }
    if (code === 92 /* '\\' */) {
      if (chunkStart < i) {
        result += argumentsJson.slice(chunkStart, i);
      }
      i += 1;
      if (i >= len) {
        chunkStart = i;
        break;
      }
      const esc = argumentsJson[i]!;
      if (
        esc === "u" &&
        i + 4 < len &&
        isHexDigitCode(argumentsJson.charCodeAt(i + 1)) &&
        isHexDigitCode(argumentsJson.charCodeAt(i + 2)) &&
        isHexDigitCode(argumentsJson.charCodeAt(i + 3)) &&
        isHexDigitCode(argumentsJson.charCodeAt(i + 4))
      ) {
        result += String.fromCodePoint(Number.parseInt(argumentsJson.slice(i + 1, i + 5), 16));
        i += 5;
        chunkStart = i;
        continue;
      }
      result += decodedEscapeChar(esc);
      i += 1;
      chunkStart = i;
      continue;
    }
    i += 1;
  }

  if (chunkStart < i) {
    result =
      result.length === 0
        ? argumentsJson.slice(chunkStart, i)
        : result + argumentsJson.slice(chunkStart, i);
  }
  return result.length > 0 ? result : undefined;
}

function createContentLineDelta(content: string): EditFileLineDelta | undefined {
  const added = countLines(content);
  if (added === 0) {
    return undefined;
  }
  return { added, removed: 0 };
}

export function deleteFileLineDeltaFromContent(content: string): EditFileLineDelta | undefined {
  const removed = countLines(content);
  if (removed === 0) {
    return undefined;
  }
  return { added: 0, removed };
}

/** apply_patch: git-stat-style +/- counts from the patch's own marker lines (pre-execution). */
export function lineDeltaFromApplyPatchDiff(diff: string): EditFileLineDelta | undefined {
  let added = 0;
  let removed = 0;
  let pos = 0;
  const len = diff.length;
  while (pos < len) {
    const code = diff.charCodeAt(pos);
    if (code === 43 /* '+' */) {
      added += 1;
    } else if (code === 45 /* '-' */) {
      removed += 1;
    }
    // " " context lines, "@@" anchors, "***" markers, and empty lines carry no delta.
    const nextNewline = diff.indexOf("\n", pos);
    if (nextNewline === -1) {
      break;
    }
    pos = nextNewline + 1;
  }
  if (added === 0 && removed === 0) {
    return undefined;
  }
  return { added, removed };
}

function applyPatchDiffFromRecord(record: Record<string, unknown>): string | undefined {
  const operation = record.operation;
  if (!operation || typeof operation !== "object" || Array.isArray(operation)) {
    return undefined;
  }
  const diff = (operation as Record<string, unknown>).diff;
  return typeof diff === "string" && diff.trim().length > 0 ? diff : undefined;
}

export function toolLineDeltaFromRequest(
  toolName: string,
  request: unknown,
  options?: { preview?: boolean },
): EditFileLineDelta | undefined {
  if (!TOOLS_WITH_LINE_DELTA.has(toolName) || !request || typeof request !== "object") {
    return undefined;
  }

  const record = request as Record<string, unknown>;

  if (toolName === "create_file") {
    const content = typeof record.content === "string" ? record.content : "";
    return createContentLineDelta(content);
  }

  if (toolName === "delete_file") {
    return undefined;
  }

  if (toolName === "apply_patch") {
    const diff = applyPatchDiffFromRecord(record);
    return diff !== undefined ? lineDeltaFromApplyPatchDiff(diff) : undefined;
  }

  const oldText = typeof record.old_text === "string" ? record.old_text : "";
  const newText = typeof record.new_text === "string" ? record.new_text : "";
  if (!oldText && !newText) {
    return undefined;
  }

  const delta = lineChangeCountsForPhase(oldText, newText, options?.preview === true);
  if (!delta || (delta.added === 0 && delta.removed === 0)) {
    return undefined;
  }
  return delta;
}

function toolLineDeltaFromPartialArgumentsJson(
  toolName: string,
  trimmed: string,
  options?: { preview?: boolean },
): EditFileLineDelta | undefined {
  if (toolName === "create_file") {
    const content = tryExtractPartialJsonStringValue(trimmed, "content");
    return content !== undefined ? createContentLineDelta(content) : undefined;
  }

  if (toolName === "delete_file") {
    return undefined;
  }

  if (toolName === "apply_patch") {
    const diff = tryExtractPartialJsonStringValue(trimmed, "diff");
    return diff !== undefined ? lineDeltaFromApplyPatchDiff(diff) : undefined;
  }

  const oldText = tryExtractPartialJsonStringValue(trimmed, "old_text");
  const newText = tryExtractPartialJsonStringValue(trimmed, "new_text");
  if (oldText === undefined && newText === undefined) {
    return undefined;
  }
  const delta = lineChangeCountsForPhase(oldText ?? "", newText ?? "", options?.preview === true);
  if (!delta || (delta.added === 0 && delta.removed === 0)) {
    return undefined;
  }
  return delta;
}

export function toolLineDeltaFromArgumentsJson(
  toolName: string,
  argumentsJson: string,
  options?: { preview?: boolean },
): EditFileLineDelta | undefined {
  const trimmed = argumentsJson.trim();
  if (!trimmed || !TOOLS_WITH_LINE_DELTA.has(toolName)) {
    return undefined;
  }

  // An object payload missing its closing brace is guaranteed to throw SyntaxError in JSON.parse;
  // route straight to the partial extractor during streaming previews.
  if (
    trimmed.charCodeAt(0) === 123 /* '{' */ &&
    trimmed.charCodeAt(trimmed.length - 1) !== 125 /* '}' */
  ) {
    return toolLineDeltaFromPartialArgumentsJson(toolName, trimmed, options);
  }

  try {
    return toolLineDeltaFromRequest(toolName, JSON.parse(trimmed) as unknown, options);
  } catch {
    return toolLineDeltaFromPartialArgumentsJson(toolName, trimmed, options);
  }
}
