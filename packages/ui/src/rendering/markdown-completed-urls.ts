/**
 * Extracts HTTP(S) URLs from raw (pre-remend) streaming Markdown that are already
 * syntactically closed/terminated and therefore cannot grow further as more tokens arrive.
 *
 * Any URL still touching the streaming tail (e.g. an unclosed `[text](https://...`,
 * `<https://...`, or a bare `https://...` without a following hard terminator) is excluded
 * so link preview requests are never issued for partial URLs.
 */

const POSSIBLE_URL_RE = /https?:\/\/|www\./i;
const HARD_TERMINATOR_RE = /[\s<>"'`]/u;
const WHITESPACE_RE = /\s/u;
const TRAILING_GFM_PUNCT_RE = /[?!.,:*_~]+$/u;
const HTTP_URL_RE = /^https?:\/\/[^\s]+$/iu;

type FenceState = { char: string; count: number };

function isHttpUrl(value: string): boolean {
  return HTTP_URL_RE.test(value);
}

function isAsciiWhitespaceCode(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

function isWhitespaceAt(markdown: string, index: number): boolean {
  const code = markdown.charCodeAt(index);
  if (code < 128) {
    return isAsciiWhitespaceCode(code);
  }
  return WHITESPACE_RE.test(markdown[index]!);
}

function isHardTerminatorAt(markdown: string, index: number): boolean {
  const code = markdown.charCodeAt(index);
  if (code < 128) {
    return (
      isAsciiWhitespaceCode(code) ||
      code === 60 || // <
      code === 62 || // >
      code === 34 || // "
      code === 39 || // '
      code === 96 // `
    );
  }
  return HARD_TERMINATOR_RE.test(markdown[index]!);
}

function isPrecedingWordCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) // a-z
  );
}

function isPrecedingWwwCharCode(code: number): boolean {
  return isPrecedingWordCharCode(code) || code === 46 || code === 95 || code === 47; // . _ /
}

function recordUrl(target: Set<string>, raw: string): void {
  const trimmed = raw.trim();
  if (!isHttpUrl(trimmed)) return;
  target.add(trimmed);
  if (trimmed.includes("&amp;")) {
    const decoded = trimmed.replaceAll("&amp;", "&");
    target.add(decoded);
    try {
      const encodedDecoded = encodeURI(decoded);
      if (encodedDecoded !== decoded) target.add(encodedDecoded);
    } catch {
      // Keep raw URL only if encodeURI fails on malformed surrogates.
    }
  }
  try {
    const encoded = encodeURI(trimmed);
    if (encoded !== trimmed) target.add(encoded);
  } catch {
    // Keep raw URL only if encodeURI fails on malformed surrogates.
  }
}

/**
 * Strips GFM autolink trailing punctuation and unmatched closing delimiters
 * (`)`, `]`, `}`) to match remark-gfm's extracted `href`.
 */
function trimGfmBareUrl(raw: string): string {
  let value = raw;
  while (value.length > 0) {
    const stripped = value.replace(TRAILING_GFM_PUNCT_RE, "");
    if (stripped !== value) {
      value = stripped;
      continue;
    }
    const last = value[value.length - 1];
    if (last === ")" || last === "]" || last === "}") {
      const open = last === ")" ? "(" : last === "]" ? "[" : "{";
      let openCount = 0;
      let closeCount = 0;
      for (let i = 0; i < value.length; i += 1) {
        if (value[i] === open) openCount += 1;
        else if (value[i] === last) closeCount += 1;
      }
      if (closeCount > openCount) {
        value = value.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return value;
}

function matchFenceAtLineStart(markdown: string, index: number): FenceState | null {
  const len = markdown.length;
  let cursor = index;
  let indent = 0;
  while (cursor < len && markdown.charCodeAt(cursor) === 32 && indent < 3) {
    cursor += 1;
    indent += 1;
  }
  const code = cursor < len ? markdown.charCodeAt(cursor) : -1;
  if (code !== 96 && code !== 126) return null; // ` or ~
  let count = 0;
  while (cursor + count < len && markdown.charCodeAt(cursor + count) === code) {
    count += 1;
  }
  if (count < 3) return null;
  if (code === 96) {
    const lineEnd = markdown.indexOf("\n", cursor + count);
    const infoEnd = lineEnd === -1 ? len : lineEnd;
    const backtickPos = markdown.indexOf("`", cursor + count);
    if (backtickPos !== -1 && backtickPos < infoEnd) return null;
  }
  return { char: code === 96 ? "`" : "~", count };
}

function isClosingFenceAtLineStart(markdown: string, index: number, fence: FenceState): boolean {
  const len = markdown.length;
  const fenceCode = fence.char.charCodeAt(0);
  let cursor = index;
  let indent = 0;
  while (cursor < len && markdown.charCodeAt(cursor) === 32 && indent < 3) {
    cursor += 1;
    indent += 1;
  }
  let count = 0;
  while (cursor + count < len && markdown.charCodeAt(cursor + count) === fenceCode) {
    count += 1;
  }
  if (count < fence.count) return false;
  cursor += count;
  while (cursor < len) {
    const c = markdown.charCodeAt(cursor);
    if (c !== 32 && c !== 9) break;
    cursor += 1;
  }
  if (cursor === len) return true;
  const endCode = markdown.charCodeAt(cursor);
  return endCode === 10 || endCode === 13;
}

function hasSchemeAt(markdown: string, index: number): number {
  const len = markdown.length;
  if (index + 7 > len) return 0;
  if (
    (markdown.charCodeAt(index) | 32) !== 104 || // h
    (markdown.charCodeAt(index + 1) | 32) !== 116 || // t
    (markdown.charCodeAt(index + 2) | 32) !== 116 || // t
    (markdown.charCodeAt(index + 3) | 32) !== 112 // p
  ) {
    return 0;
  }
  const c4 = markdown.charCodeAt(index + 4);
  if (c4 === 58) {
    return markdown.charCodeAt(index + 5) === 47 && markdown.charCodeAt(index + 6) === 47 ? 7 : 0;
  }
  if ((c4 | 32) === 115 && index + 8 <= len) {
    return markdown.charCodeAt(index + 5) === 58 &&
      markdown.charCodeAt(index + 6) === 47 &&
      markdown.charCodeAt(index + 7) === 47
      ? 8
      : 0;
  }
  return 0;
}

function hasWwwAt(markdown: string, index: number): boolean {
  return (
    index + 4 <= markdown.length &&
    (markdown.charCodeAt(index) | 32) === 119 && // w
    (markdown.charCodeAt(index + 1) | 32) === 119 && // w
    (markdown.charCodeAt(index + 2) | 32) === 119 && // w
    markdown.charCodeAt(index + 3) === 46 // .
  );
}

type ScanCheckpoint = {
  safeOffset: number;
  safeFence: FenceState | null;
  safeUrls: Set<string>;
  safeKey: string;
};

type ScanResult = {
  urls: ReadonlySet<string>;
  key: string | null;
  checkpoint: ScanCheckpoint | null;
};

const EMPTY_URL_SET: ReadonlySet<string> = new Set();

function scanCompletedMarkdownUrls(
  markdown: string,
  baseUrls: ReadonlySet<string> | null = null,
  baseKey: string | null = null,
  startIndex = 0,
  initialFence: FenceState | null = null,
  trackCheckpoint = false,
): ScanResult {
  const len = markdown.length;
  let i = startIndex;
  let atLineStart = true;
  let activeFence: FenceState | null = initialFence;
  let sawUnclosedBacktick = false;
  let urls: Set<string> | null = null;
  let dirtyKey = false;
  let safeOffset = startIndex;
  let safeFence: FenceState | null = initialFence;
  let safeUrlCount = baseUrls?.size ?? 0;

  const record = (raw: string) => {
    const trimmed = raw.trim();
    if (!isHttpUrl(trimmed)) return;
    if (!urls) {
      if (baseUrls && baseUrls.has(trimmed) && !trimmed.includes("&amp;")) {
        try {
          if (encodeURI(trimmed) === trimmed) {
            return;
          }
        } catch {
          return;
        }
      }
      urls = baseUrls ? new Set(baseUrls) : new Set<string>();
    }
    const prevSize = urls.size;
    recordUrl(urls, trimmed);
    if (urls.size !== prevSize) {
      dirtyKey = true;
    }
  };

  const markSafeLineBoundary = (nextIndex: number) => {
    if (!trackCheckpoint || sawUnclosedBacktick) {
      return;
    }
    safeOffset = nextIndex;
    safeFence = activeFence;
    safeUrlCount = urls ? urls.size : (baseUrls?.size ?? 0);
  };

  while (i < len) {
    if (atLineStart) {
      if (activeFence) {
        if (isClosingFenceAtLineStart(markdown, i, activeFence)) {
          activeFence = null;
        }
        const nextNewline = markdown.indexOf("\n", i);
        if (nextNewline === -1) break;
        i = nextNewline + 1;
        markSafeLineBoundary(i);
        continue;
      }
      const fence = matchFenceAtLineStart(markdown, i);
      if (fence) {
        activeFence = fence;
        const nextNewline = markdown.indexOf("\n", i);
        if (nextNewline === -1) break;
        i = nextNewline + 1;
        markSafeLineBoundary(i);
        continue;
      }
    }

    const code = markdown.charCodeAt(i);
    if (code === 10) {
      // \n
      atLineStart = true;
      i += 1;
      markSafeLineBoundary(i);
      continue;
    }
    atLineStart = false;

    // Skip backslash-escaped characters.
    if (code === 92 && i + 1 < len) {
      i += 2;
      continue;
    }

    // Skip inline code spans (`...`).
    if (code === 96) {
      let tickCount = 1;
      while (i + tickCount < len && markdown.charCodeAt(i + tickCount) === 96) {
        tickCount += 1;
      }
      const closer = tickCount === 1 ? "`" : "`".repeat(tickCount);
      let searchFrom = i + tickCount;
      let closedAt = -1;
      while (searchFrom < len) {
        const candidate = markdown.indexOf(closer, searchFrom);
        if (candidate === -1) break;
        const beforeOk = candidate === 0 || markdown.charCodeAt(candidate - 1) !== 96;
        const afterOk =
          candidate + tickCount >= len || markdown.charCodeAt(candidate + tickCount) !== 96;
        if (beforeOk && afterOk) {
          closedAt = candidate + tickCount;
          break;
        }
        searchFrom = candidate + 1;
      }
      if (closedAt !== -1) {
        i = closedAt;
        continue;
      }
      // Unclosed backtick run: freeze checkpointing until a closing backtick arrives.
      sawUnclosedBacktick = true;
      i += tickCount;
      continue;
    }

    // Markdown inline link destination: ](...)
    if (code === 93 && i + 1 < len && markdown.charCodeAt(i + 1) === 40) {
      let cursor = i + 2;
      while (cursor < len) {
        const c = markdown.charCodeAt(cursor);
        if (c !== 32 && c !== 9) break;
        cursor += 1;
      }
      if (cursor < len && markdown.charCodeAt(cursor) === 60) {
        const start = cursor + 1;
        let end = start;
        while (end < len) {
          const c = markdown.charCodeAt(end);
          if (c === 62 || c === 10 || c === 60) break;
          end += 1;
        }
        if (end < len && markdown.charCodeAt(end) === 62) {
          record(markdown.slice(start, end));
          i = end + 1;
          continue;
        }
        // Unclosed angle-bracket destination at tail.
        i = end;
        continue;
      }

      const start = cursor;
      let parenDepth = 0;
      let terminated = false;
      while (cursor < len) {
        const current = markdown.charCodeAt(cursor);
        if (current === 92 && cursor + 1 < len) {
          cursor += 2;
          continue;
        }
        if (current === 40) {
          parenDepth += 1;
          cursor += 1;
          continue;
        }
        if (current === 41) {
          if (parenDepth === 0) {
            terminated = true;
            break;
          }
          parenDepth -= 1;
          cursor += 1;
          continue;
        }
        if (isWhitespaceAt(markdown, cursor)) {
          terminated = true;
          break;
        }
        cursor += 1;
      }
      if (terminated && cursor > start) {
        record(markdown.slice(start, cursor));
      }
      i = terminated ? cursor + 1 : cursor;
      continue;
    }

    // Angle-bracket autolink: <https://...>
    if (code === 60 && hasSchemeAt(markdown, i + 1) > 0) {
      const start = i + 1;
      let cursor = start;
      while (cursor < len && !isHardTerminatorAt(markdown, cursor)) {
        cursor += 1;
      }
      if (cursor < len && markdown.charCodeAt(cursor) === 62) {
        record(markdown.slice(start, cursor));
        i = cursor + 1;
        continue;
      }
      i = cursor;
      continue;
    }

    // Bare GFM autolink: https://... or http://...
    if ((code | 32) === 104) {
      const schemeLen = hasSchemeAt(markdown, i);
      if (schemeLen > 0 && (i === 0 || !isPrecedingWordCharCode(markdown.charCodeAt(i - 1)))) {
        const start = i;
        let cursor = i + schemeLen;
        while (cursor < len && !isHardTerminatorAt(markdown, cursor)) {
          cursor += 1;
        }
        // Only complete once a hard terminator has appeared after the URL.
        if (cursor < len) {
          const candidate = trimGfmBareUrl(markdown.slice(start, cursor));
          record(candidate);
        }
        i = cursor;
        continue;
      }
    }

    // Bare GFM www. autolink: www.example.com/... (remark-gfm prepends http://)
    if (
      (code | 32) === 119 &&
      hasWwwAt(markdown, i) &&
      (i === 0 || !isPrecedingWwwCharCode(markdown.charCodeAt(i - 1)))
    ) {
      const start = i;
      let cursor = i + 4;
      while (cursor < len && !isHardTerminatorAt(markdown, cursor)) {
        cursor += 1;
      }
      if (cursor < len) {
        const candidate = trimGfmBareUrl(markdown.slice(start, cursor));
        if (candidate.indexOf(".", 4) !== -1) {
          record(`http://${candidate}`);
        }
      }
      i = cursor;
      continue;
    }

    i += 1;
  }

  const mutatedUrls = urls as Set<string> | null;
  const finalUrls = mutatedUrls ?? baseUrls ?? EMPTY_URL_SET;
  const finalKey = dirtyKey ? serializeCompletedUrlsKey(finalUrls) : baseKey;

  let nextCheckpoint: ScanCheckpoint | null = null;
  if (trackCheckpoint) {
    const baseSize = baseUrls?.size ?? 0;
    let nextSafeUrls: Set<string>;
    let nextSafeKey: string;
    if (!mutatedUrls || safeUrlCount === baseSize) {
      nextSafeUrls = baseUrls instanceof Set ? baseUrls : new Set(baseUrls ?? undefined);
      nextSafeKey = baseKey ?? "";
    } else if (safeUrlCount === mutatedUrls.size) {
      // All newly discovered URLs lie before the final safe newline; hand off `mutatedUrls` directly.
      nextSafeUrls = mutatedUrls;
      nextSafeKey = finalKey ?? serializeCompletedUrlsKey(mutatedUrls);
    } else {
      // Materialize only the prefix of URLs committed before the last safe newline once at end.
      nextSafeUrls = new Set<string>();
      for (const entry of mutatedUrls) {
        if (nextSafeUrls.size >= safeUrlCount) {
          break;
        }
        nextSafeUrls.add(entry);
      }
      nextSafeKey = serializeCompletedUrlsKey(nextSafeUrls);
    }
    nextCheckpoint = {
      safeOffset,
      safeFence,
      safeUrls: nextSafeUrls,
      safeKey: nextSafeKey,
    };
  }

  return {
    urls: finalUrls,
    key: finalKey,
    checkpoint: nextCheckpoint,
  };
}

/**
 * Scans raw streaming Markdown and returns the set of completed HTTP(S) link URLs.
 */
export function extractCompletedMarkdownUrls(markdown: string): Set<string> {
  if (!markdown || !POSSIBLE_URL_RE.test(markdown)) {
    return new Set<string>();
  }
  const result = scanCompletedMarkdownUrls(markdown);
  return result.urls === EMPTY_URL_SET ? new Set<string>() : new Set(result.urls);
}

function serializeCompletedUrlsKey(urls: ReadonlySet<string>): string {
  if (urls.size === 0) return "";
  return [...urls].join("\u0000");
}

/**
 * Stable primitive cache key for a completed-URL set so streaming text deltas
 * that do not finish a new URL keep the same React context reference.
 */
export function extractCompletedMarkdownUrlsKey(markdown: string): string {
  if (!markdown || !POSSIBLE_URL_RE.test(markdown)) {
    return "";
  }
  const result = scanCompletedMarkdownUrls(markdown);
  return result.key ?? serializeCompletedUrlsKey(result.urls);
}

export type CompletedMarkdownUrlsScanner = {
  getKey(markdown: string): string;
};

/**
 * Creates a stateful per-stream scanner that resumes from the last safe line boundary
 * on append-only streaming deltas, reducing O(D * L) rescanning to O(D + L) while
 * staying strictly identical to full-string scanning.
 */
export function createCompletedMarkdownUrlsScanner(): CompletedMarkdownUrlsScanner {
  let lastMarkdown = "";
  let lastKey = "";
  let checkpoint: ScanCheckpoint | null = null;

  return {
    getKey(markdown: string): string {
      if (markdown === lastMarkdown) {
        return lastKey;
      }
      if (!markdown) {
        lastMarkdown = "";
        lastKey = "";
        checkpoint = null;
        return "";
      }

      if (
        checkpoint !== null &&
        markdown.length >= lastMarkdown.length &&
        markdown.startsWith(lastMarkdown)
      ) {
        const result = scanCompletedMarkdownUrls(
          markdown,
          checkpoint.safeUrls,
          checkpoint.safeKey,
          checkpoint.safeOffset,
          checkpoint.safeFence,
          true,
        );
        checkpoint = result.checkpoint;
        lastMarkdown = markdown;
        lastKey = result.key ?? serializeCompletedUrlsKey(result.urls);
        return lastKey;
      }

      if (!POSSIBLE_URL_RE.test(markdown)) {
        lastMarkdown = markdown;
        lastKey = "";
        checkpoint = null;
        return "";
      }

      const result = scanCompletedMarkdownUrls(markdown, null, "", 0, null, true);
      checkpoint = result.checkpoint;
      lastMarkdown = markdown;
      lastKey = result.key ?? serializeCompletedUrlsKey(result.urls);
      return lastKey;
    },
  };
}

export function isCompletedMarkdownUrl(
  completedUrls: ReadonlySet<string> | null | undefined,
  href: string,
): boolean {
  if (!completedUrls || completedUrls.size === 0 || !href) return false;
  if (completedUrls.has(href)) return true;
  try {
    const decoded = decodeURI(href);
    if (decoded !== href && completedUrls.has(decoded)) return true;
  } catch {
    // Ignore malformed percent-encoding.
  }
  return false;
}
