import { describe, expect, it } from "vitest";

async function readCss(filename: string): Promise<string> {
  const fsModule = "node:fs";
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync(path: URL, encoding: "utf8"): string;
  };
  return readFileSync(new URL(`./${filename}`, import.meta.url), "utf8");
}

function pointerCursorSelectors(css: string): string[] {
  const selectors: string[] = [];
  const blockPattern = /([^{}]+)\{([^{}]+)\}/g;
  for (const match of css.matchAll(blockPattern)) {
    const selector = match[1]?.trim() ?? "";
    const declarations = match[2] ?? "";
    if (/cursor\s*:\s*pointer\b/.test(declarations)) {
      selectors.push(selector);
    }
  }
  return selectors;
}

describe("floating controls CSS accessibility and theme parity", () => {
  it.each(["floating-action-button.css", "markdown-mermaid.css"])(
    "%s supports [data-spirit-appearance='dark'], prefers-reduced-transparency, and spirit-clickable-pointer",
    async (filename) => {
      const css = await readCss(filename);

      // Every dark selector must support both `.dark` and `[data-spirit-appearance="dark"]`.
      expect(css).not.toMatch(/:is\(\.dark\)/);
      expect(css).toContain(':is(.dark, [data-spirit-appearance="dark"])');

      // Translucent blurred surfaces must include a prefers-reduced-transparency opaque fallback.
      expect(css).toMatch(/@media\s*\(prefers-reduced-transparency:\s*reduce\)/);
      expect(css).toMatch(/backdrop-filter:\s*none/);

      // Pointer cursors must be gated behind html.spirit-clickable-pointer so native cursor mode works.
      const pointerSelectors = pointerCursorSelectors(css);
      expect(pointerSelectors.length).toBeGreaterThan(0);
      for (const selector of pointerSelectors) {
        expect(selector).toContain("html.spirit-clickable-pointer");
      }
    },
  );
});
