import { Fragment, type CSSProperties } from "react";
import type { TokensResult } from "shiki";

type HighlightResult = TokensResult;
type HighlightToken = TokensResult["tokens"][number][number];

const HIGHLIGHT_TOKEN_CLASS =
  "text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))]";
const HIGHLIGHT_TOKEN_BG_CLASS =
  "text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))] bg-[var(--sdm-tbg)] dark:bg-[var(--shiki-dark-bg,var(--sdm-tbg))]";

/** Same as the Streamdown default CodeBlock: strips trailing newlines to avoid an extra blank token line */
export function trimTrailingNewlines(code: string): string {
  let end = code.length;
  while (end > 0 && code[end - 1] === "\n") {
    end -= 1;
  }
  return code.slice(0, end);
}

export function isEmptyTokenLine(line: HighlightResult["tokens"][number]): boolean {
  return line.length === 0 || (line.length === 1 && line[0]?.content === "");
}

function dropTrailingEmptyTokenLines(tokens: HighlightResult["tokens"]): HighlightResult["tokens"] {
  let end = tokens.length;
  while (end > 0 && isEmptyTokenLine(tokens[end - 1]!)) {
    end -= 1;
  }
  return tokens.slice(0, end);
}

export function plainHighlightResult(code: string): HighlightResult {
  const normalized = trimTrailingNewlines(code);
  return {
    tokens: normalized.split("\n").map((line) => [
      {
        content: line,
        color: "inherit",
        htmlStyle: {},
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
        htmlStyle: {},
        offset: 0,
      },
    ];
  }
  for (let i = 1; i < suffixLines.length; i += 1) {
    merged.push([
      {
        content: suffixLines[i]!,
        color: "inherit",
        htmlStyle: {},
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
  const style: Record<string, string> = {};
  let hasBg = Boolean(token.bgColor);

  if (token.color) {
    style["--sdm-c"] = token.color;
  }
  if (token.bgColor) {
    style["--sdm-tbg"] = token.bgColor;
  }
  if (token.htmlStyle) {
    for (const [key, value] of Object.entries(token.htmlStyle)) {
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

  return { style: style as CSSProperties, hasBg };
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

function parseRootStyle(rootStyle: HighlightResult["rootStyle"]): CSSProperties | undefined {
  if (typeof rootStyle !== "string") {
    return undefined;
  }
  return Object.fromEntries(
    rootStyle
      .split(";")
      .filter(Boolean)
      .map((rule) => {
        const colon = rule.indexOf(":");
        if (colon === -1) {
          return null;
        }
        return [rule.slice(0, colon).trim(), rule.slice(colon + 1).trim()] as const;
      })
      .filter((entry): entry is readonly [string, string] => entry !== null),
  ) as CSSProperties;
}

export function renderHighlightedCodeLines(result: HighlightResult) {
  const lines = dropTrailingEmptyTokenLines(result.tokens);

  return lines.map((line, lineIndex) => (
    <Fragment key={lineIndex}>
      {lineIndex > 0 ? "\n" : null}
      {isEmptyTokenLine(line) ? null : (
        <span>{line.map((token, tokenIndex) => renderHighlightToken(token, tokenIndex))}</span>
      )}
    </Fragment>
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
