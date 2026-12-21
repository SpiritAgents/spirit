import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { test } from "vitest";
import { logoSvg } from "@spiritagent/brand/src/mark.js";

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
