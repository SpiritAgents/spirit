import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const indexCss = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
const cliPreviewSource = readFileSync(
  new URL("../src/components/download-cli-terminal-preview.tsx", import.meta.url),
  "utf8",
);

test("global site CSS does not force sans-serif onto pre elements", () => {
  assert.doesNotMatch(indexCss, /\bpre\s*\{[^}]*font-family\s*:\s*var\(--font-sans\)/u);
});

test("DownloadCliTerminalPreview uses Tailwind font-mono instead of inline fontFamily override", () => {
  assert.doesNotMatch(cliPreviewSource, /CLI_MONO_STYLE/u);
  assert.match(cliPreviewSource, /font-mono/u);
  assert.match(cliPreviewSource, /\[font-variant-ligatures:none\]/u);
});
