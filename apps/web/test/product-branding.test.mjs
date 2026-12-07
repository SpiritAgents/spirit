import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import glyphBlackUrl from "@spiritagent/brand/assets/glyph-black.svg?url";
import glyphWhiteUrl from "@spiritagent/brand/assets/glyph-white.svg?url";
import logoDarkUrl from "@spiritagent/brand/assets/logo-dark.svg?url";
import { createOpticalLogoSvg } from "@spiritagent/brand";
import sharp from "sharp";
import { test } from "vitest";
import { parseHTML } from "linkedom";
import { product, PRODUCT_BUILD_ID } from "@spiritagent/product";

import { spiritAgentBrandIconSrc, spiritAgentTitleBarIconSrc } from "../src/lib/brand-icon.ts";
import { renderProductHtml } from "../vite.config.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webRoot = join(__dirname, "..");
const desktopRoot = join(__dirname, "../../../apps/desktop");

test("index.html resolves its title from the baked product", async () => {
  const html = await readFile(join(webRoot, "index.html"), "utf8");
  const { document } = parseHTML(renderProductHtml(html));
  assert.equal(document.title, product.name);
  assert.equal(
    document.querySelector('meta[name="spirit-product-build"]').getAttribute("content"),
    PRODUCT_BUILD_ID,
  );
  assert.doesNotMatch(document.title, /\{\{product\./);
});

test("glass title-bar branding stays dark while monochrome glyphs follow the UI theme", () => {
  assert.equal(spiritAgentTitleBarIconSrc(false, true), spiritAgentTitleBarIconSrc(true, true));
  assert.equal(spiritAgentTitleBarIconSrc(false, true), logoDarkUrl);
  assert.equal(spiritAgentBrandIconSrc(false), glyphBlackUrl);
  assert.equal(spiritAgentBrandIconSrc(true), glyphWhiteUrl);
});

test("optical brand renders retain opaque canvases and visible details at small sizes", async () => {
  const brandAssets = join(desktopRoot, "../../packages/brand/assets");
  const logoFiles = (await readdir(brandAssets)).filter((filename) =>
    ["logo-light.svg", "logo-dark.svg"].includes(filename),
  );
  for (const filename of logoFiles) {
    const source = join(brandAssets, filename);
    const sourceSvg = await readFile(source, "utf8");
    const background = filename === "logo-light.svg" ? 255 : 0;
    for (const size of [16, 24, 32, 64, 512]) {
      const opticalSvg = createOpticalLogoSvg(sourceSvg, size);
      const { data, info } = await sharp(Buffer.from(opticalSvg))
        .resize(size, size)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      assert.equal(info.width, size);
      assert.equal(info.height, size);
      assert.deepEqual([...data.subarray(0, 4)], [background, background, background, 255]);
      let maxContrast = 0;
      for (let offset = 0; offset < data.length; offset += info.channels) {
        assert.equal(data[offset + 3], 255);
        maxContrast = Math.max(maxContrast, Math.abs(data[offset] - background));
      }
      assert.ok(maxContrast >= 40, `${filename} at ${size}px lost its glass outline`);
    }
  }
});
