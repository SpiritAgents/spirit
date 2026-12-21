import { Fragment, memo, type CSSProperties } from "react";
import type { TokensResult } from "shiki";

type HighlightResult = TokensResult;
type HighlightTokenLine = TokensResult["tokens"][number];
type HighlightToken = HighlightTokenLine[number];

const HIGHLIGHT_TOKEN_CLASS =
  "text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))]";
const HIGHLIGHT_TOKEN_BG_CLASS =
  "text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))] bg-[var(--sdm-tbg)] dark:bg-[var(--shiki-dark-bg,var(--sdm-tbg))]";

export const EMPTY_HIGHLIGHT_HTML_STYLE: Readonly<Record<string, string>> = Object.freeze({});
const PLAIN_TOKEN_STYLE_ENTRY: { style: CSSProperties; hasBg: boolean } = Object.freeze({
  style: Object.freeze({ "--sdm-c": "inherit" }) as CSSProperties,
  hasBg: false,
});

const tokenStyleCache = new WeakMap<HighlightToken, { style: CSSProperties; hasBg: boolean }>();
const MAX_ROOT_STYLE_CACHE_ENTRIES = 16;
const rootStyleCache = new Map<string, CSSProperties>();

/** Same as the Streamdown default CodeBlock: strips trailing newlines to avoid an extra blank token line */
export function trimTrailingNewlines(code: string): string {
  let end = code.length;
  while (end > 0 && code[end - 1] === "\n") {
    end -= 1;
  }
  return code.slice(0, end);
}

export function isEmptyTokenLine(line: HighlightTokenLine): boolean {
  return line.length === 0 || (line.length === 1 && line[0]?.content === "");
}

function dropTrailingEmptyTokenLines(tokens: HighlightResult["tokens"]): HighlightResult["tokens"] {
  let end = tokens.length;
  while (end > 0 && isEmptyTokenLine(tokens[end - 1]!)) {
    end -= 1;
  }
  return end === tokens.length ? tokens : tokens.slice(0, end);
}

export function plainHighlightResult(code: string): HighlightResult {
  const normalized = trimTrailingNewlines(code);
  return {
    tokens: normalized.split("\n").map((line) => [
      {
        content: line,
        color: "inherit",
        htmlStyle: EMPTY_HIGHLIGHT_HTML_STYLE as Record<string, string>,
        offset: 0,
      },
    ]),
  };
}

/**
 * When streaming appends characters to already-highlighted code, keep the highlighted prefix
 * tokens intact and append the new tail as plain tokens so existing lines never flash unstyled
 * while the next async Shiki pass is throttled or in flight.
 */
export function mergeStreamingHighlightResult(
  previous: HighlightResult,
  previousCode: string,
  nextCode: string,
): HighlightResult | null {
  if (
    !previousCode ||
    nextCode.length <= previousCode.length ||
    !nextCode.startsWith(previousCode)
  ) {
    return null;
  }
  const prefixLines = dropTrailingEmptyTokenLines(previous.tokens);
  if (prefixLines.length === 0) {
    return null;
  }
  const suffixLines = nextCode.slice(previousCode.length).split("\n");
  const merged = prefixLines.slice();
  const firstSuffix = suffixLines[0] ?? "";
  if (firstSuffix.length > 0) {
    const lastPrefixLine = merged[merged.length - 1]!;
    merged[merged.length - 1] = [
      ...lastPrefixLine,
      {
        content: firstSuffix,
        color: "inherit",
        htmlStyle: EMPTY_HIGHLIGHT_HTML_STYLE as Record<string, string>,
        offset: 0,
      },
    ];
  }
  for (let i = 1; i < suffixLines.length; i += 1) {
    merged.push([
      {
        content: suffixLines[i]!,
        color: "inherit",
        htmlStyle: EMPTY_HIGHLIGHT_HTML_STYLE as Record<string, string>,
        offset: 0,
      },
    ]);
  }
  return {
    ...previous,
    tokens: merged,
  };
}

function tokenStyle(token: HighlightToken): { style: CSSProperties; hasBg: boolean } {
  if (
    token.color === "inherit" &&
    !token.bgColor &&
    (token.htmlStyle === EMPTY_HIGHLIGHT_HTML_STYLE || !token.htmlStyle)
  ) {
    return PLAIN_TOKEN_STYLE_ENTRY;
  }
  const cached = tokenStyleCache.get(token);
  if (cached) {
    return cached;
  }
  const style: Record<string, string> = {};
  let hasBg = Boolean(token.bgColor);

  if (token.color) {
    style["--sdm-c"] = token.color;
  }
  if (token.bgColor) {
    style["--sdm-tbg"] = token.bgColor;
  }
  const htmlStyle = token.htmlStyle;
  if (htmlStyle) {
    for (const key in htmlStyle) {
      if (!Object.hasOwn(htmlStyle, key)) {
        continue;
      }
      const value = htmlStyle[key];
      if (typeof value !== "string") {
        continue;
      }
      if (key === "color") {
        style["--sdm-c"] = value;
      } else if (key === "background-color") {
        style["--sdm-tbg"] = value;
        hasBg = true;
      } else {
        style[key] = value;
      }
    }
  }

  const resolved = { style: style as CSSProperties, hasBg };
  tokenStyleCache.set(token, resolved);
  return resolved;
}

export function renderHighlightToken(token: HighlightToken, key: string | number) {
  const { style, hasBg } = tokenStyle(token);

  return (
    <span
      key={key}
      className={hasBg ? HIGHLIGHT_TOKEN_BG_CLASS : HIGHLIGHT_TOKEN_CLASS}
      style={style}
      {...token.htmlAttrs}
    >
      {token.content}
    </span>
  );
}

/** Renders a single line of Shiki tokens without allocating a wrapper TokensResult. */
export function renderHighlightedCodeLine(line: HighlightTokenLine) {
  if (isEmptyTokenLine(line)) {
    return null;
  }
  return <span>{line.map((token, tokenIndex) => renderHighlightToken(token, tokenIndex))}</span>;
}

const HighlightedCodeLine = memo(function HighlightedCodeLine({
  line,
  hasPrecedingNewline,
}: {
  line: HighlightTokenLine;
  hasPrecedingNewline: boolean;
}) {
  return (
    <Fragment>
      {hasPrecedingNewline ? "\n" : null}
      {renderHighlightedCodeLine(line)}
    </Fragment>
  );
});

function parseRootStyle(rootStyle: HighlightResult["rootStyle"]): CSSProperties | undefined {
  if (typeof rootStyle !== "string") {
    return undefined;
  }
  const cached = rootStyleCache.get(rootStyle);
  if (cached) {
    return cached;
  }
  const parsed: Record<string, string> = {};
  for (const rule of rootStyle.split(";")) {
    if (!rule) {
      continue;
    }
    const colon = rule.indexOf(":");
    if (colon === -1) {
      continue;
    }
    parsed[rule.slice(0, colon).trim()] = rule.slice(colon + 1).trim();
  }
  const style = parsed as CSSProperties;
  if (rootStyleCache.size >= MAX_ROOT_STYLE_CACHE_ENTRIES) {
    const oldest = rootStyleCache.keys().next().value;
    if (oldest !== undefined) {
      rootStyleCache.delete(oldest);
    }
  }
  rootStyleCache.set(rootStyle, style);
  return style;
}

export function renderHighlightedCodeLines(result: HighlightResult) {
  const lines = dropTrailingEmptyTokenLines(result.tokens);

  return lines.map((line, lineIndex) => (
    <HighlightedCodeLine key={lineIndex} line={line} hasPrecedingNewline={lineIndex > 0} />
  ));
}

export function renderHighlightedCodeBody(result: HighlightResult) {
  const preStyle = parseRootStyle(result.rootStyle);

  return (
    <div data-language="" data-streamdown="code-block-body">
      <pre
        className="bg-[var(--sdm-bg,inherit)] dark:bg-[var(--shiki-dark-bg,var(--sdm-bg,inherit))]"
        style={preStyle}
      >
        <code>{renderHighlightedCodeLines(result)}</code>
      </pre>
    </div>
  );
}
