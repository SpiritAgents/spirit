let katexStylesPromise: Promise<void> | null = null;
let katexStylesLoaded = false;

const FENCED_MATH_BLOCK_PATTERN = /(?:^|\n)[ \t]*(?:`{3,}|~{3,})[ \t]*math(?:\s|$)/i;

/**
 * Fast pre-check for LaTeX / KaTeX delimiters (`$`, `\(`, `\[`, or fenced ```math / ~~~math
 * blocks rendered by `rehype-katex`) so KaTeX CSS is only fetched on demand when markdown
 * actually contains potential math syntax.
 */
export function containsPotentialMathSyntax(content: string): boolean {
  return (
    content.includes("$") ||
    content.includes("\\(") ||
    content.includes("\\[") ||
    FENCED_MATH_BLOCK_PATTERN.test(content)
  );
}

export function ensureKatexStylesLoaded(): Promise<void> {
  if (katexStylesLoaded) {
    return Promise.resolve();
  }
  katexStylesPromise ??= import("katex/dist/katex.min.css")
    .then(() => {
      katexStylesLoaded = true;
    })
    .catch((error: unknown) => {
      katexStylesPromise = null;
      throw error;
    });
  return katexStylesPromise;
}
