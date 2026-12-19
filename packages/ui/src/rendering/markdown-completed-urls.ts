/**
 * Extracts HTTP(S) URLs from raw (pre-remend) streaming Markdown that are already
 * syntactically closed/terminated and therefore cannot grow further as more tokens arrive.
 *
 * Any URL still touching the streaming tail (e.g. an unclosed `[text](https://...`,
 * `<https://...`, or a bare `https://...` without a following hard terminator) is excluded
 * so link preview requests are never issued for partial URLs.
 */

const HARD_TERMINATOR_RE = /[\s<>"'`]/u;
const PRECEDING_WORD_CHAR_RE = /[A-Za-z0-9]/u;
const TRAILING_GFM_PUNCT_RE = /[?!.,:*_~]+$/u;

function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^\s]+$/iu.test(value);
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

function matchFenceAtLineStart(
  markdown: string,
  index: number,
): { char: string; count: number } | null {
  let cursor = index;
  let indent = 0;
  while (cursor < markdown.length && markdown[cursor] === " " && indent < 3) {
    cursor += 1;
    indent += 1;
  }
  const ch = markdown[cursor];
  if (ch !== "`" && ch !== "~") return null;
  let count = 0;
  while (cursor + count < markdown.length && markdown[cursor + count] === ch) {
    count += 1;
  }
  if (count < 3) return null;
  if (ch === "`") {
    const lineEnd = markdown.indexOf("\n", cursor + count);
    const info =
      lineEnd === -1 ? markdown.slice(cursor + count) : markdown.slice(cursor + count, lineEnd);
    if (info.includes("`")) return null;
  }
  return { char: ch, count };
}

function isClosingFenceAtLineStart(
  markdown: string,
  index: number,
  fence: { char: string; count: number },
): boolean {
  let cursor = index;
  let indent = 0;
  while (cursor < markdown.length && markdown[cursor] === " " && indent < 3) {
    cursor += 1;
    indent += 1;
  }
  let count = 0;
  while (cursor + count < markdown.length && markdown[cursor + count] === fence.char) {
    count += 1;
  }
  if (count < fence.count) return false;
  cursor += count;
  while (cursor < markdown.length && (markdown[cursor] === " " || markdown[cursor] === "\t")) {
    cursor += 1;
  }
  return cursor === markdown.length || markdown[cursor] === "\n" || markdown[cursor] === "\r";
}

function hasSchemeAt(markdown: string, index: number): number {
  const slice = markdown.slice(index, index + 8).toLowerCase();
  if (slice.startsWith("https://")) return 8;
  if (slice.startsWith("http://")) return 7;
  return 0;
}

/**
 * Scans raw streaming Markdown and returns the set of completed HTTP(S) link URLs.
 */
export function extractCompletedMarkdownUrls(markdown: string): Set<string> {
  const urls = new Set<string>();
  const len = markdown.length;
  let i = 0;
  let atLineStart = true;
  let activeFence: { char: string; count: number } | null = null;

  while (i < len) {
    if (atLineStart) {
      if (activeFence) {
        if (isClosingFenceAtLineStart(markdown, i, activeFence)) {
          activeFence = null;
        }
        const nextNewline = markdown.indexOf("\n", i);
        if (nextNewline === -1) break;
        i = nextNewline + 1;
        continue;
      }
      const fence = matchFenceAtLineStart(markdown, i);
      if (fence) {
        activeFence = fence;
        const nextNewline = markdown.indexOf("\n", i);
        if (nextNewline === -1) break;
        i = nextNewline + 1;
        continue;
      }
    }

    const ch = markdown[i]!;
    if (ch === "\n") {
      atLineStart = true;
      i += 1;
      continue;
    }
    atLineStart = false;

    // Skip backslash-escaped characters.
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }

    // Skip inline code spans (`...`).
    if (ch === "`") {
      let tickCount = 1;
      while (i + tickCount < len && markdown[i + tickCount] === "`") {
        tickCount += 1;
      }
      const closer = "`".repeat(tickCount);
      let searchFrom = i + tickCount;
      let closedAt = -1;
      while (searchFrom < len) {
        const candidate = markdown.indexOf(closer, searchFrom);
        if (candidate === -1) break;
        const beforeOk = candidate === 0 || markdown[candidate - 1] !== "`";
        const afterOk = candidate + tickCount >= len || markdown[candidate + tickCount] !== "`";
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
      // Unclosed backtick run: advance past the opening ticks.
      i += tickCount;
      continue;
    }

    // Markdown inline link destination: ](...)
    if (ch === "]" && i + 1 < len && markdown[i + 1] === "(") {
      let cursor = i + 2;
      while (cursor < len && (markdown[cursor] === " " || markdown[cursor] === "\t")) {
        cursor += 1;
      }
      if (cursor < len && markdown[cursor] === "<") {
        const start = cursor + 1;
        let end = start;
        while (
          end < len &&
          markdown[end] !== ">" &&
          markdown[end] !== "\n" &&
          markdown[end] !== "<"
        ) {
          end += 1;
        }
        if (end < len && markdown[end] === ">") {
          recordUrl(urls, markdown.slice(start, end));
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
        const current = markdown[cursor]!;
        if (current === "\\" && cursor + 1 < len) {
          cursor += 2;
          continue;
        }
        if (current === "(") {
          parenDepth += 1;
          cursor += 1;
          continue;
        }
        if (current === ")") {
          if (parenDepth === 0) {
            terminated = true;
            break;
          }
          parenDepth -= 1;
          cursor += 1;
          continue;
        }
        if (/\s/u.test(current)) {
          terminated = true;
          break;
        }
        cursor += 1;
      }
      if (terminated && cursor > start) {
        recordUrl(urls, markdown.slice(start, cursor));
      }
      i = terminated ? cursor + 1 : cursor;
      continue;
    }

    // Angle-bracket autolink: <https://...>
    if (ch === "<" && hasSchemeAt(markdown, i + 1) > 0) {
      const start = i + 1;
      let cursor = start;
      while (cursor < len && !HARD_TERMINATOR_RE.test(markdown[cursor]!)) {
        cursor += 1;
      }
      if (cursor < len && markdown[cursor] === ">") {
        recordUrl(urls, markdown.slice(start, cursor));
        i = cursor + 1;
        continue;
      }
      i = cursor;
      continue;
    }

    // Bare GFM autolink: https://... or http://...
    const schemeLen = hasSchemeAt(markdown, i);
    if (schemeLen > 0 && (i === 0 || !PRECEDING_WORD_CHAR_RE.test(markdown[i - 1]!))) {
      const start = i;
      let cursor = i + schemeLen;
      while (cursor < len && !HARD_TERMINATOR_RE.test(markdown[cursor]!)) {
        cursor += 1;
      }
      // Only complete once a hard terminator has appeared after the URL.
      if (cursor < len) {
        const candidate = trimGfmBareUrl(markdown.slice(start, cursor));
        recordUrl(urls, candidate);
      }
      i = cursor;
      continue;
    }

    // Bare GFM www. autolink: www.example.com/... (remark-gfm prepends http://)
    if (
      (ch === "w" || ch === "W") &&
      markdown.slice(i, i + 4).toLowerCase() === "www." &&
      (i === 0 || !/[A-Za-z0-9._/]/u.test(markdown[i - 1]!))
    ) {
      const start = i;
      let cursor = i + 4;
      while (cursor < len && !HARD_TERMINATOR_RE.test(markdown[cursor]!)) {
        cursor += 1;
      }
      if (cursor < len) {
        const candidate = trimGfmBareUrl(markdown.slice(start, cursor));
        if (candidate.indexOf(".", 4) !== -1) {
          recordUrl(urls, `http://${candidate}`);
        }
      }
      i = cursor;
      continue;
    }

    i += 1;
  }

  return urls;
}

/**
 * Stable primitive cache key for a completed-URL set so streaming text deltas
 * that do not finish a new URL keep the same React context reference.
 */
export function extractCompletedMarkdownUrlsKey(markdown: string): string {
  const urls = extractCompletedMarkdownUrls(markdown);
  if (urls.size === 0) return "";
  return [...urls].join("\u0000");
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
