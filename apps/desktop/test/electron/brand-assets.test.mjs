import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { test } from "vitest";
import { logoSvg } from "@spiritagent/brand/src/mark.js";
import { menuBarTemplateSvg } from "../../scripts/gen-brand-assets.mjs";

const assets = new URL("../../../../packages/brand/assets/", import.meta.url);

test("the small raster icon keeps a hollow center and a visible stroke in both themes", async () => {
  for (const theme of ["light", "dark"]) {
    const pixels = await sharp(Buffer.from(logoSvg({ size: 16, theme })))
      .greyscale()
      .raw()
      .toBuffer();
    const ink = (x, y) => Math.abs(pixels[y * 16 + x] - pixels[0]);
    assert.equal(ink(7, 6), 0);
    // Sample the long left edge away from the rounded tips.
    for (let y = 5; y <= 11; y++) {
      assert.ok(ink(4, y) + ink(5, y) > 200);
    }
  }
});

test("both standalone marks keep the same transparent negative space", async () => {
  const alpha = (file) =>
    sharp(readFileSync(new URL(file, assets)))
      .resize(128)
      .extractChannel("alpha")
      .raw()
      .toBuffer();
  const black = await alpha("mark-black.svg");
  assert.deepEqual(black, await alpha("mark-white.svg"));
  assert.equal(black[48 * 128 + 48], 0);
  assert.ok(black.includes(255));
});

test("the Apple layer shares the standard logo's silhouette before system lighting", async () => {
  const mask = await sharp(readFileSync(new URL("Spirit.icon/Assets/Arrow.svg", assets)))
    .extractChannel("alpha")
    .raw()
    .toBuffer();
  const flat = await sharp(readFileSync(new URL("logo-dark.svg", assets)))
    .greyscale()
    .raw()
    .toBuffer();
  assert.ok(mask.equals(flat));
});

test("menu bar templates keep the arrow inside the safe area at both display scales", async () => {
  for (const scale of [1, 2]) {
    const { data, info } = await sharp(Buffer.from(menuBarTemplateSvg(scale)))
      .extractChannel("alpha")
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 22 * scale);
    assert.equal(info.height, 22 * scale);
    const row = (y) => data.subarray(y * info.width, (y + 1) * info.width);
    assert.ok(data.subarray(0, 3 * scale * info.width).every((a) => a === 0));
    assert.ok(data.subarray(20 * scale * info.width).every((a) => a === 0));
    // A cross-section above the bend intersects the left and upper strokes.
    // Together they should cover at least four points, counting antialiased pixels.
    const coverage = row(8 * scale).reduce((sum, alpha) => sum + alpha, 0) / (255 * scale);
    assert.ok(coverage >= 4);
    assert.equal(row(8 * scale)[9 * scale], 0);
  }
});
