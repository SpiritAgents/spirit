import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("SiteFooter aligns directly to SITE_FRAME_CLASS without stacking horizontal padding", () => {
  const footerSource = readFileSync(
    new URL("../src/components/site-footer.tsx", import.meta.url),
    "utf8",
  );

  assert.match(footerSource, /<div className=\{`\$\{SITE_FRAME_CLASS\} mx-auto`\}>/);
  assert.doesNotMatch(footerSource, /\bpx-5\b|\bsm:px-10\b|\bmd:px-12\b/);
});
