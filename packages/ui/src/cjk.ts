const ENDS_WITH_CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u;
const STARTS_WITH_CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const ENDS_WITH_LATIN_OR_DIGIT = /[\p{Script=Latin}\p{Number}]$/u;
/** Path-like runs (`/usr`, `~/x`, `.env`, `\\server`, `@scope/pkg`) read as words next to CJK too. */
const STARTS_WITH_LATIN_OR_DIGIT = /^[\p{Script=Latin}\p{Number}/\\~.@]/u;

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

/** Join UI text runs, adding one ASCII space only at unspaced CJK/Latin-or-digit(-or-path) boundaries. */
export function joinWithCjkSpacing(...parts: string[]): string {
  return parts.reduce((joined, part) => {
    const needsSpace =
      (ENDS_WITH_CJK.test(joined) && STARTS_WITH_LATIN_OR_DIGIT.test(part)) ||
      (ENDS_WITH_LATIN_OR_DIGIT.test(joined) && STARTS_WITH_CJK.test(part));
    return `${joined}${needsSpace ? " " : ""}${part}`;
  }, "");
}

const PLACEHOLDER_MARK = "\u0000";

/**
 * Translates `key` and splices `values` (and the product name, as `{{product.name}}`) in with
 * CJK-aware spacing, so "是否允许{{product.name}}使用{{subject}}？" reads
 * "是否允许 Spirit 使用 https://example.com？" while Latin templates keep their own spaces.
 * Values never pass through the translator, so URLs and paths stay verbatim.
 */
export function translateWithCjkSpacing(
  t: (key: string, options?: Record<string, unknown>) => string,
  key: string,
  values: Record<string, string>,
  product: { name: string },
): string {
  const productNameValue = "product.name";
  const marker = (name: string) => `${PLACEHOLDER_MARK}${name}${PLACEHOLDER_MARK}`;
  const spliced: Record<string, string> = { ...values, [productNameValue]: product.name };
  const parts = t(key, {
    ...Object.fromEntries(Object.keys(values).map((name) => [name, marker(name)])),
    product: { ...product, name: marker(productNameValue) },
  })
    .split(PLACEHOLDER_MARK)
    .map((part, index) => (index % 2 === 1 ? (spliced[part] ?? part) : part))
    .filter((part) => part.length > 0);
  return joinWithCjkSpacing(...parts);
}
