/**
 * Unspaced CJK scripts (Han, Hiragana, Katakana) where Latin/digit/path runs take typographic
 * spacing. Korean Hangul uses explicit word spaces and attaches particles/counters directly
 * (e.g. "Spirit을", "29개"), so it is excluded.
 */
const ENDS_WITH_CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;
const STARTS_WITH_CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const ENDS_WITH_LATIN_OR_DIGIT = /[\p{Script=Latin}\p{Number}*]$/u;
/** Path- and glob-like runs (`/usr`, `~/x`, `.env`, `\\server`, `@scope/pkg`, `*.ts`) read as words next to CJK too. */
const STARTS_WITH_LATIN_OR_DIGIT = /^[\p{Script=Latin}\p{Number}/\\~.@*]/u;

/**
 * Full-width CJK punctuation (。！？… — U+3001–U+303F CJK Symbols and Punctuation, and
 * U+FF01–U+FF60 fullwidth forms) already carries trailing whitespace inside its glyph box.
 */
export function endsWithFullWidthCjkPunctuation(text: string): boolean {
  return /[\u3001-\u303F\uFF01-\uFF60]$/u.test(text.trimEnd());
}

/**
 * Whether an ASCII word space is needed between `text` and inline content appended after it
 * (a link, chip, button label, …). Latin typography wants the space; a sentence-final
 * full-width CJK punctuation mark already provides the visual gap, so an added space reads
 * as a double gap.
 */
export function needsSpaceBeforeInlineContent(text: string): boolean {
  return !endsWithFullWidthCjkPunctuation(text);
}

/**
 * Whether one ASCII space belongs between two adjacent text runs at an unspaced
 * CJK/Latin-or-digit(-or-path) boundary.
 */
export function needsCjkSpaceBetween(left: string, right: string): boolean {
  return (
    (ENDS_WITH_CJK.test(left) && STARTS_WITH_LATIN_OR_DIGIT.test(right)) ||
    (ENDS_WITH_LATIN_OR_DIGIT.test(left) && STARTS_WITH_CJK.test(right))
  );
}

/** Join UI text runs, adding one ASCII space only at unspaced CJK/Latin-or-digit(-or-path) boundaries. */
export function joinWithCjkSpacing(...parts: string[]): string {
  return parts.reduce((joined, part) => {
    if (part.length === 0) return joined;
    return `${joined}${needsCjkSpaceBetween(joined, part) ? " " : ""}${part}`;
  }, "");
}

const DEFAULT_PLACEHOLDER_PATTERN = /\{\{([^{}]+)\}\}/gu;

/**
 * Interpolates placeholders in `template` and joins the surrounding static runs and resolved
 * values with CJK-aware spacing. Resolved values are never re-scanned, so paths, URLs, and
 * literal placeholder text stay verbatim. When `resolve` returns `undefined`, the original
 * placeholder token is preserved verbatim without adding boundary spaces.
 */
export function interpolateWithCjkSpacing(
  template: string,
  resolve: (expression: string, rawToken: string) => string | undefined,
  pattern: RegExp = DEFAULT_PLACEHOLDER_PATTERN,
): string {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const matcher = new RegExp(pattern.source, flags);
  const parts: string[] = [];
  let lastIndex = 0;
  let matchedAny = false;

  for (const match of template.matchAll(matcher)) {
    const index = match.index;
    if (index === undefined) continue;
    matchedAny = true;
    if (index > lastIndex) {
      parts.push(template.slice(lastIndex, index));
    }
    const rawToken = match[0];
    const expression = (match.slice(1).find((group) => group !== undefined) ?? "").trim();
    const resolved = resolve(expression, rawToken);
    if (resolved === undefined) {
      parts.push(rawToken);
    } else if (resolved.length > 0) {
      parts.push(resolved);
    }
    lastIndex = index + rawToken.length;
  }

  if (!matchedAny) {
    return template;
  }
  if (lastIndex < template.length) {
    parts.push(template.slice(lastIndex));
  }
  return joinWithCjkSpacing(...parts);
}
