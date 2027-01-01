const DEFAULT_SUGGESTION_LIMIT = 128;

/** Trailing slash marks directory entries in suggestion lists. */
export const WORKSPACE_REFERENCE_DIRECTORY_SUFFIX = "/";

export interface ActiveWorkspaceFileReferenceQuery {
  start: number;
  end: number;
  raw: string;
}

export interface WorkspaceFileReferenceSuggestionsResult {
  query: ActiveWorkspaceFileReferenceQuery;
  suggestions: string[];
  indexReady?: boolean;
}

export function currentWorkspaceFileReferenceQuery(
  input: string,
  cursorChars: number,
): ActiveWorkspaceFileReferenceQuery | undefined {
  const cursor = charCountToCodeUnitIndex(input, cursorChars);
  const start = tokenStart(input, cursor);
  const end = tokenEnd(input, cursor);
  if (start >= end) {
    return undefined;
  }

  const token = input.slice(start, end);
  if (!token.startsWith("@") || token.includes("\n")) {
    return undefined;
  }

  return {
    start: codeUnitIndexToCharCount(input, start),
    end: codeUnitIndexToCharCount(input, end),
    raw: token,
  };
}

export function isWorkspaceReferenceDirectoryPath(path: string): boolean {
  return path.endsWith(WORKSPACE_REFERENCE_DIRECTORY_SUFFIX) && path.length > 1;
}

export function normalizeWorkspaceReferenceDirectoryPath(path: string): string {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === path.length ? path : path.slice(0, end);
}

export function deriveWorkspaceDirectoryPathsFromFiles(files: readonly string[]): string[] {
  const directories = new Set<string>();

  for (const file of files) {
    let slashIndex = file.lastIndexOf("/");
    if (slashIndex <= 0) {
      continue;
    }

    // Fast path for canonical relative paths without leading, trailing, or repeated slashes:
    // walk slashes right-to-left and stop once an ancestor is already present (set is prefix-closed).
    if (file.charCodeAt(0) !== 47 && slashIndex < file.length - 1 && !file.includes("//")) {
      while (slashIndex > 0) {
        const dir = file.slice(0, slashIndex + 1);
        if (directories.has(dir)) {
          break;
        }
        directories.add(dir);
        slashIndex = file.lastIndexOf("/", slashIndex - 1);
      }
      continue;
    }

    const segments = file.split("/").filter((segment) => segment.length > 0);
    for (let index = 1; index < segments.length; index += 1) {
      directories.add(
        `${segments.slice(0, index).join("/")}${WORKSPACE_REFERENCE_DIRECTORY_SUFFIX}`,
      );
    }
  }

  return Array.from(directories);
}

interface PreparedReferenceCandidate {
  path: string;
  isDirectory: boolean;
  asciiLetters: number | undefined;
  pathLower: string;
  basenameLower: string;
  basenameLength: number;
  pathLength: number;
}

interface PreparedReferenceIndex {
  files: PreparedReferenceCandidate[];
  directories: PreparedReferenceCandidate[];
  filesHasDirectoryEntries: boolean;
}

interface PreparedReferenceQuery {
  phrase: PreparedReferenceNeedle;
  /** Words of a query that has several; empty otherwise. */
  words: PreparedReferenceNeedle[];
}

interface PreparedReferenceNeedle {
  needle: string;
  asciiLetters: number | undefined;
  needleChars: string[];
  needleCodePoints: number[];
  maxBasenameSubsequenceScore: number;
  maxPathSubsequenceScore: number;
}

/**
 * Precompute candidates (lowercase, basename, directory derivation) cached per files-array reference,
 * avoiding repeated toLowerCase / code-point counting / directory derivation over all files on every keystroke.
 */
const preparedReferenceIndexCache = new WeakMap<readonly string[], PreparedReferenceIndex>();

// A missing letter rules out every substring and subsequence match. Count
// only ASCII letters so spaces between query words never become requirements.
function asciiLetterMask(value: string): number | undefined {
  let mask = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code > 0x7f) {
      return undefined;
    }
    // Fold A-Z into a-z before assigning one bit per letter.
    const letter = (code | 32) - 97;
    if (letter >= 0 && letter < 26) {
      mask |= 1 << letter;
    }
  }
  return mask;
}

function codePointLength(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length;) {
    const codePoint = value.codePointAt(index)!;
    index += codePoint > 0xffff ? 2 : 1;
    count += 1;
  }
  return count;
}

function prepareReferenceCandidate(path: string): PreparedReferenceCandidate {
  const normalizedPath = normalizeWorkspaceReferenceDirectoryPath(path);
  const isDirectory = isWorkspaceReferenceDirectoryPath(path);
  const lastSlash = normalizedPath.lastIndexOf("/");
  const asciiLetters = asciiLetterMask(normalizedPath);

  if (asciiLetters !== undefined) {
    const pathLower = normalizedPath.toLowerCase();
    const basenameLower = lastSlash >= 0 ? pathLower.slice(lastSlash + 1) : pathLower;
    return {
      path,
      isDirectory,
      asciiLetters,
      pathLower,
      basenameLower,
      basenameLength: basenameLower.length,
      pathLength: pathLower.length,
    };
  }

  const basename = lastSlash >= 0 ? normalizedPath.slice(lastSlash + 1) : normalizedPath;
  return {
    path,
    isDirectory,
    asciiLetters,
    pathLower: normalizedPath.toLowerCase(),
    basenameLower: basename.toLowerCase(),
    basenameLength: codePointLength(basename),
    pathLength: codePointLength(normalizedPath),
  };
}

function preparedReferenceIndexForFiles(files: readonly string[]): PreparedReferenceIndex {
  const cached = preparedReferenceIndexCache.get(files);
  if (cached) {
    return cached;
  }

  const preparedFiles: PreparedReferenceCandidate[] = [];
  let filesHasDirectoryEntries = false;
  for (let index = 0; index < files.length; index += 1) {
    const candidate = prepareReferenceCandidate(files[index]!);
    if (candidate.isDirectory) {
      filesHasDirectoryEntries = true;
    }
    preparedFiles.push(candidate);
  }

  const derivedDirectories = deriveWorkspaceDirectoryPathsFromFiles(files);
  const preparedDirectories: PreparedReferenceCandidate[] = [];
  for (let index = 0; index < derivedDirectories.length; index += 1) {
    preparedDirectories.push(prepareReferenceCandidate(derivedDirectories[index]!));
  }

  const prepared: PreparedReferenceIndex = {
    files: preparedFiles,
    directories: preparedDirectories,
    filesHasDirectoryEntries,
  };
  preparedReferenceIndexCache.set(files, prepared);
  return prepared;
}

function prepareReferenceQuery(query: string): PreparedReferenceQuery {
  const withoutPrefix = query.startsWith("@") ? query.slice(1) : query;
  const needle = withoutPrefix.trim().toLowerCase();
  const words = needle.split(/\s+/u);
  return {
    phrase: prepareReferenceNeedle(needle),
    words: words.length > 1 ? words.map(prepareReferenceNeedle) : [],
  };
}

function prepareReferenceNeedle(needle: string): PreparedReferenceNeedle {
  const asciiLetters = asciiLetterMask(needle);
  const needleChars: string[] = [];
  const needleCodePoints: number[] = [];

  if (asciiLetters !== undefined) {
    for (let index = 0; index < needle.length; index += 1) {
      needleChars.push(needle[index]!);
      needleCodePoints.push(needle.charCodeAt(index));
    }
  } else {
    for (let index = 0; index < needle.length;) {
      const codePoint = needle.codePointAt(index)!;
      needleCodePoints.push(codePoint);
      index += codePoint > 0xffff ? 2 : 1;
    }
  }

  // Upper bound for subsequenceScore: 1_000 - span - firstMatch + consecutiveBonus
  // where span >= (L - 1), firstMatch >= 0, and consecutiveBonus <= 12 * (L - 1).
  const maxSubsequence = 1_000 + Math.max(0, needleCodePoints.length - 1) * 11;
  return {
    needle,
    asciiLetters,
    needleChars,
    needleCodePoints,
    maxBasenameSubsequenceScore: 7_000 + maxSubsequence,
    maxPathSubsequenceScore: 6_000 + maxSubsequence,
  };
}

interface ScoredReferenceCandidate {
  score: number;
  order: number;
  candidate: PreparedReferenceCandidate;
}

function compareCandidateOrder(
  leftScore: number,
  left: PreparedReferenceCandidate,
  leftOrder: number,
  rightScore: number,
  right: PreparedReferenceCandidate,
  rightOrder: number,
): number {
  if (leftScore !== rightScore) {
    return rightScore - leftScore;
  }
  if (left.isDirectory !== right.isDirectory) {
    return left.isDirectory ? -1 : 1;
  }
  if (left.basenameLength !== right.basenameLength) {
    return left.basenameLength - right.basenameLength;
  }
  if (left.pathLength !== right.pathLength) {
    return left.pathLength - right.pathLength;
  }
  return left.path.localeCompare(right.path) || leftOrder - rightOrder;
}

function compareScoredReferenceCandidates(
  left: ScoredReferenceCandidate,
  right: ScoredReferenceCandidate,
): number {
  return compareCandidateOrder(
    left.score,
    left.candidate,
    left.order,
    right.score,
    right.candidate,
    right.order,
  );
}

function isCandidateWorse(
  left: ScoredReferenceCandidate,
  right: ScoredReferenceCandidate,
): boolean {
  return (
    compareCandidateOrder(
      left.score,
      left.candidate,
      left.order,
      right.score,
      right.candidate,
      right.order,
    ) > 0
  );
}

function siftUpWorst(heap: ScoredReferenceCandidate[], startIndex: number): void {
  let index = startIndex;
  const item = heap[index]!;
  while (index > 0) {
    const parentIndex = (index - 1) >> 1;
    const parent = heap[parentIndex]!;
    if (!isCandidateWorse(item, parent)) {
      break;
    }
    heap[index] = parent;
    index = parentIndex;
  }
  heap[index] = item;
}

function siftDownWorst(heap: ScoredReferenceCandidate[], startIndex: number): void {
  const length = heap.length;
  let index = startIndex;
  const item = heap[index]!;
  const half = length >> 1;

  while (index < half) {
    let worstChildIndex = (index << 1) + 1;
    const rightChildIndex = worstChildIndex + 1;
    if (
      rightChildIndex < length &&
      isCandidateWorse(heap[rightChildIndex]!, heap[worstChildIndex]!)
    ) {
      worstChildIndex = rightChildIndex;
    }
    const worstChild = heap[worstChildIndex]!;
    if (!isCandidateWorse(worstChild, item)) {
      break;
    }
    heap[index] = worstChild;
    index = worstChildIndex;
  }
  heap[index] = item;
}

function pushTopCandidate(
  heap: ScoredReferenceCandidate[],
  limit: number,
  score: number,
  order: number,
  candidate: PreparedReferenceCandidate,
): void {
  if (heap.length < limit) {
    heap.push({ score, order, candidate });
    siftUpWorst(heap, heap.length - 1);
    return;
  }

  const worst = heap[0]!;
  if (score < worst.score) {
    return;
  }
  if (
    compareCandidateOrder(score, candidate, order, worst.score, worst.candidate, worst.order) >= 0
  ) {
    return;
  }

  worst.score = score;
  worst.order = order;
  worst.candidate = candidate;
  siftDownWorst(heap, 0);
}

function collectTopCandidates(
  candidates: readonly PreparedReferenceCandidate[],
  query: PreparedReferenceQuery,
  heap: ScoredReferenceCandidate[],
  limit: number,
  orderOffset: number,
): void {
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    const minScore = heap.length >= limit ? heap[0]!.score : Number.NEGATIVE_INFINITY;
    const score = scorePreparedReferenceCandidate(query, candidate, minScore);
    if (score === undefined) {
      continue;
    }
    pushTopCandidate(heap, limit, score, orderOffset + index, candidate);
  }
}

export function computeWorkspaceFileReferenceSuggestions(
  query: string,
  files: readonly string[],
  options?: { includeDirectories?: boolean },
): string[] {
  const preparedQuery = prepareReferenceQuery(query);
  const includeDirectories = options?.includeDirectories !== false;
  const index = preparedReferenceIndexForFiles(files);
  const heap: ScoredReferenceCandidate[] = [];

  if (includeDirectories) {
    collectTopCandidates(index.directories, preparedQuery, heap, DEFAULT_SUGGESTION_LIMIT, 0);
  }

  // Empty query scores every non-directory file at 0 and every directory at 1; once directories
  // fill the bounded heap and no file entry is itself a directory path, no file can beat score 1.
  if (
    preparedQuery.phrase.needle ||
    heap.length < DEFAULT_SUGGESTION_LIMIT ||
    heap[0]!.score <= 0 ||
    index.filesHasDirectoryEntries
  ) {
    collectTopCandidates(
      index.files,
      preparedQuery,
      heap,
      DEFAULT_SUGGESTION_LIMIT,
      includeDirectories ? index.directories.length : 0,
    );
  }

  heap.sort(compareScoredReferenceCandidates);
  return heap.map((item) => item.candidate.path);
}

/**
 * Case-insensitive identity for merging: slash-normalized path without the trailing
 * directory marker, so a pooled `ui/` and an index-derived `ui/` collapse into one row.
 */
function referenceSuggestionDedupeKey(path: string): string {
  const normalizedSlashes = path.includes("\\") ? path.replace(/\\/gu, "/") : path;
  return normalizeWorkspaceReferenceDirectoryPath(normalizedSlashes).toLowerCase();
}

/**
 * Merge recent-pool display paths into workspace index suggestions, VS Code Quick Open style:
 * the union is scored with the same fuzzy matcher, recent-pool hits stay on top in MRU order
 * (the order of `recentPaths`), and the remaining hits follow the regular match-quality order.
 * Recent paths may be workspace-relative or absolute; both score on basename and full path.
 */
export function mergeRecentIntoSuggestions(
  query: string,
  indexSuggestions: readonly string[],
  recentPaths: readonly string[],
  options?: { limit?: number },
): string[] {
  const rawLimit = options?.limit ?? DEFAULT_SUGGESTION_LIMIT;
  // Match Array.prototype.slice(0, limit) ToIntegerOrInfinity truncation for fractions, NaN, and +/-Infinity.
  const limit = Number.isNaN(rawLimit) ? 0 : Math.trunc(rawLimit);
  if (limit === 0 || limit === Number.NEGATIVE_INFINITY) {
    return [];
  }

  const preparedQuery = prepareReferenceQuery(query);

  const seen = new Set<string>();
  const recentHits: string[] = [];

  for (const path of recentPaths) {
    const key = referenceSuggestionDedupeKey(path);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const candidate = prepareReferenceCandidate(path);
    if (scorePreparedReferenceCandidate(preparedQuery, candidate) === undefined) {
      continue;
    }
    recentHits.push(candidate.path);
  }

  if (limit >= 0 && recentHits.length >= limit) {
    return recentHits.slice(0, limit);
  }

  const remainingLimit = limit >= 0 ? limit - recentHits.length : Number.POSITIVE_INFINITY;
  const scored: ScoredReferenceCandidate[] = [];

  for (let index = 0; index < indexSuggestions.length; index += 1) {
    const path = indexSuggestions[index]!;
    const key = referenceSuggestionDedupeKey(path);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const candidate = prepareReferenceCandidate(path);
    const minScore = scored.length >= remainingLimit ? scored[0]!.score : Number.NEGATIVE_INFINITY;
    const score = scorePreparedReferenceCandidate(preparedQuery, candidate, minScore);
    if (score === undefined) {
      continue;
    }
    if (remainingLimit === Number.POSITIVE_INFINITY) {
      scored.push({ score, order: index, candidate });
    } else {
      pushTopCandidate(scored, remainingLimit, score, index, candidate);
    }
  }

  scored.sort(compareScoredReferenceCandidates);
  const results = [...recentHits, ...scored.map((item) => item.candidate.path)];
  return limit >= 0 ? results : results.slice(0, limit);
}

export function charCountToCodeUnitIndex(input: string, cursorChars: number): number {
  if (cursorChars <= 0) {
    return 0;
  }

  let chars = 0;
  for (let index = 0; index < input.length;) {
    if (chars === cursorChars) {
      return index;
    }
    const codePoint = input.codePointAt(index);
    if (codePoint === undefined) {
      break;
    }
    index += codePoint > 0xffff ? 2 : 1;
    chars += 1;
  }

  return input.length;
}

export function codeUnitIndexToCharCount(input: string, codeUnitIndex: number): number {
  let chars = 0;
  for (let index = 0; index < codeUnitIndex;) {
    const codePoint = input.codePointAt(index);
    if (codePoint === undefined) {
      break;
    }
    index += codePoint > 0xffff ? 2 : 1;
    chars += 1;
  }
  return chars;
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

/** Scores the query as one phrase or as words in any order, whichever fits the candidate better. */
function scorePreparedReferenceCandidate(
  { phrase, words }: PreparedReferenceQuery,
  candidate: PreparedReferenceCandidate,
  minScore = Number.NEGATIVE_INFINITY,
): number | undefined {
  const required = phrase.asciiLetters;
  const available = candidate.asciiLetters;
  if (required !== undefined && available !== undefined && (available & required) !== required) {
    return undefined;
  }

  const phraseScore = scoreReferenceNeedle(phrase, candidate, minScore);
  if (words.length === 0) {
    return phraseScore;
  }

  let total = 0;
  for (const word of words) {
    const score = scoreReferenceNeedle(word, candidate);
    if (score === undefined) {
      return phraseScore;
    }
    total += score;
  }
  // The average keeps word matches on the same scale as phrase matches.
  return Math.max(phraseScore ?? 0, total / words.length);
}

function scoreReferenceNeedle(
  query: PreparedReferenceNeedle,
  candidate: PreparedReferenceCandidate,
  minScore = Number.NEGATIVE_INFINITY,
): number | undefined {
  const { needle } = query;
  const { isDirectory, pathLower, basenameLower, basenameLength, pathLength } = candidate;

  if (!needle) {
    const score = isDirectory ? 1 : 0;
    return score < minScore ? undefined : score;
  }

  // The words may fit an ASCII path even if the phrase contains Unicode whitespace.
  if (candidate.asciiLetters !== undefined && query.asciiLetters === undefined) {
    return undefined;
  }

  if (basenameLower === needle) {
    return isDirectory ? 10_100 : 10_000;
  }
  if (pathLower === needle) {
    return 9_700;
  }
  if (basenameLower.startsWith(needle)) {
    return 9_400 - basenameLength;
  }
  if (pathLower.endsWith(needle)) {
    return 9_100 - pathLength;
  }

  // Tail score-band pruning: only skip remaining lower-priority tiers when the current top-K
  // threshold strictly exceeds every remaining tier's mathematical upper bound.
  const maxSubseqTail = query.maxBasenameSubsequenceScore;
  if (minScore > 8_600 && minScore > maxSubseqTail) {
    return undefined;
  }

  const basenamePosition = basenameLower.indexOf(needle);
  if (basenamePosition >= 0) {
    return 8_600 - basenamePosition * 10;
  }

  if (minScore > 8_100 && minScore > maxSubseqTail) {
    return undefined;
  }

  const pathPosition = pathLower.indexOf(needle);
  if (pathPosition >= 0) {
    return 8_100 - pathPosition;
  }

  if (minScore > maxSubseqTail) {
    return undefined;
  }

  const isAscii = candidate.asciiLetters !== undefined;
  const basenameSubsequenceScore = isAscii
    ? subsequenceScoreAscii(query.needleChars, basenameLower)
    : subsequenceScoreUnicode(query.needleCodePoints, basenameLower);
  if (basenameSubsequenceScore !== undefined) {
    return 7_000 + basenameSubsequenceScore;
  }

  if (minScore > query.maxPathSubsequenceScore) {
    return undefined;
  }

  const pathSubsequenceScore = isAscii
    ? subsequenceScoreAscii(query.needleChars, pathLower)
    : subsequenceScoreUnicode(query.needleCodePoints, pathLower);
  if (pathSubsequenceScore !== undefined) {
    return 6_000 + pathSubsequenceScore;
  }

  return undefined;
}

/** ASCII fast path using native indexOf over pre-split 1-char needle strings (1 code unit == 1 code point). */
function subsequenceScoreAscii(
  needleChars: readonly string[],
  haystack: string,
): number | undefined {
  const needleLength = needleChars.length;
  if (needleLength === 0 || needleLength > haystack.length) {
    return undefined;
  }

  const firstMatch = haystack.indexOf(needleChars[0]!);
  if (firstMatch < 0) {
    return undefined;
  }

  let previousMatch = firstMatch;
  let consecutiveBonus = 0;
  for (let needleIndex = 1; needleIndex < needleLength; needleIndex += 1) {
    const nextPos = haystack.indexOf(needleChars[needleIndex]!, previousMatch + 1);
    if (nextPos < 0) {
      return undefined;
    }
    if (nextPos === previousMatch + 1) {
      consecutiveBonus += 12;
    }
    previousMatch = nextPos;
  }

  const span = previousMatch - firstMatch;
  return 1_000 - span - firstMatch + consecutiveBonus;
}

/** Unicode code-point scan without StringIterator or per-character string allocations. */
function subsequenceScoreUnicode(
  needleCodePoints: readonly number[],
  haystack: string,
): number | undefined {
  const needleLength = needleCodePoints.length;
  if (needleLength === 0 || needleLength > haystack.length) {
    return undefined;
  }

  let needleIndex = 0;
  let targetCodePoint = needleCodePoints[0]!;
  let haystackIndex = 0;
  let firstMatch = -1;
  let lastMatch = 0;
  let consecutiveBonus = 0;
  let previousMatch = -2;

  for (let codeUnitIndex = 0; codeUnitIndex < haystack.length;) {
    const codePoint = haystack.codePointAt(codeUnitIndex)!;
    if (codePoint === targetCodePoint) {
      if (firstMatch < 0) {
        firstMatch = haystackIndex;
      }
      if (haystackIndex === previousMatch + 1) {
        consecutiveBonus += 12;
      }
      previousMatch = haystackIndex;
      lastMatch = haystackIndex;
      needleIndex += 1;
      if (needleIndex >= needleLength) {
        const span = lastMatch - firstMatch;
        return 1_000 - span - firstMatch + consecutiveBonus;
      }
      targetCodePoint = needleCodePoints[needleIndex]!;
    }
    codeUnitIndex += codePoint > 0xffff ? 2 : 1;
    haystackIndex += 1;
  }

  return undefined;
}
