import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const siteRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(siteRoot, "..", "..");

test("site stylesheet inherits @spiritagent/ui/theme.css and aligns translucent blend exclusions", () => {
  const indexCss = fs.readFileSync(path.join(siteRoot, "src", "index.css"), "utf8");
  const themeCss = fs.readFileSync(
    path.join(repoRoot, "packages", "ui", "src", "theme.css"),
    "utf8",
  );

  assert.match(indexCss, /@import\s+"@spiritagent\/ui\/theme\.css";/u);
  assert.match(
    indexCss,
    /\.text-site-muted[\s\S]*mix-blend-mode:\s*var\(--spirit-translucent-text-blend\);/u,
  );
  assert.match(themeCss, /--spirit-translucent-text-blend:\s*normal;/u);
  assert.match(themeCss, /--spirit-translucent-text-blend:\s*plus-lighter;/u);

  // @utility text-translucent-blend stays zero-specificity and honors data-spirit-no-plus-lighter
  assert.match(
    themeCss,
    /@utility\s+text-translucent-blend\s*\{\s*:where\(&\):where\(:not\(\[data-spirit-no-plus-lighter\]\)\)\s*\{\s*mix-blend-mode:\s*var\(--spirit-translucent-text-blend\);/u,
  );

  // Both theme.css and site index.css exclude bare and opacity variants of chrome-background & composer-surface
  for (const css of [themeCss, indexCss]) {
    for (const token of ["bg-chrome-background", "bg-composer-surface"]) {
      assert.match(css, new RegExp(`\\[class~="${token}"\\]`, "u"));
      assert.match(css, new RegExp(`\\[class\\^="${token}/"\\]`, "u"));
      assert.match(css, new RegExp(`\\[class\\*=" ${token}/"\\]`, "u"));
    }
  }
});
