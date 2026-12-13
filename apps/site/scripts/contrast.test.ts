import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function relativeLuminance(r: number, g: number, b: number): number {
  const channel = (value: number) => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function blend(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number],
): [number, number, number] {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function contrastRatio(
  c1: readonly [number, number, number],
  c2: readonly [number, number, number],
): number {
  const l1 = relativeLuminance(c1[0], c1[1], c1[2]);
  const l2 = relativeLuminance(c2[0], c2[1], c2[2]);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractRgbAlpha(css: string, token: string, rgbPrefix: string): number {
  const pattern = new RegExp(`${token}:\\s*rgb\\(${rgbPrefix}\\s*/\\s*(\\d+)%\\)`);
  const match = css.match(pattern);
  assert.ok(match, `expected ${token} with rgb(${rgbPrefix} / <n>%) in index.css`);
  return Number(match[1]) / 100;
}

test("site muted tokens meet WCAG AA 4.5:1 contrast on light, muted, and dark surfaces", () => {
  const indexCss = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");

  const lightSiteMutedAlpha = extractRgbAlpha(indexCss, "--site-muted", "0 0 0");
  const lightMutedFgAlpha = extractRgbAlpha(indexCss, "--muted-foreground", "0 0 0");
  const darkSiteMutedAlpha = extractRgbAlpha(indexCss, "--site-muted", "255 255 255");

  assert.ok(
    contrastRatio(blend([0, 0, 0], lightSiteMutedAlpha, [255, 255, 255]), [255, 255, 255]) >= 4.5,
  );
  assert.ok(
    contrastRatio(blend([0, 0, 0], lightMutedFgAlpha, [245, 245, 245]), [245, 245, 245]) >= 4.5,
  );
  assert.ok(
    contrastRatio(blend([255, 255, 255], darkSiteMutedAlpha, [0, 0, 0]), [0, 0, 0]) >= 4.5,
  );
  assert.match(indexCss, /--color-fd-muted-foreground:\s*var\(--muted-foreground\);/);
});

test("footer, docs search, and trio placeholders use AA-compliant foreground opacities", () => {
  const footer = readFileSync(new URL("../src/components/site-footer.tsx", import.meta.url), "utf8");
  const docsSearch = readFileSync(
    new URL("../src/components/docs-search.tsx", import.meta.url),
    "utf8",
  );
  const landingTrio = readFileSync(
    new URL("../src/components/landing-trio-scaffold.tsx", import.meta.url),
    "utf8",
  );
  const downloadTrio = readFileSync(
    new URL("../src/components/download-trio-scaffold.tsx", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(footer, /text-foreground\/40/);
  assert.doesNotMatch(docsSearch, /sm:text-foreground\/50|text-foreground\/45/);
  assert.doesNotMatch(landingTrio, /text-foreground\/45/);
  assert.doesNotMatch(downloadTrio, /text-foreground\/45|disabled:opacity-60/);
  assert.match(downloadTrio, /disabled:opacity-100/);
});
