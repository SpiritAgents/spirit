import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { test } from "vitest";
import { expectedBrandAssetOutputs, generateBrandAssets } from "../scripts/gen-brand-assets.mjs";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test("switching quality refreshes window and launcher icons in the shared build directory", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "spirit-icon-quality-"));
  const options = { rootDir, platform: "win32" };
  const output = (file) => readFile(path.join(rootDir, "build", file));
  try {
    await generateBrandAssets({ ...options, quality: "stable" });
    const stableIco = await output("icon.ico");
    const stablePng = await output("icon.png");

    await generateBrandAssets({ ...options, quality: "dev" });
    assert.ok(!(await output("icon.ico")).equals(stableIco));
    for (const [theme, file] of [
      ["light", "icon-light.png"],
      ["dark", "icon.png"],
    ]) {
      const source = new URL(
        `../../../packages/brand/assets/dev/app-icon-${theme}.png`,
        import.meta.url,
      );
      const expected = await sharp(await readFile(source))
        .resize(512)
        .png()
        .toBuffer();
      assert.ok((await output(file)).equals(expected), file);
    }

    await generateBrandAssets({ ...options, quality: "stable" });
    assert.ok((await output("icon.ico")).equals(stableIco));
    assert.ok((await output("icon.png")).equals(stablePng));
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("generateBrandAssets writes all expected assets in parallel and skips when stamp is up to date", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "spirit-brand-assets-"));
  try {
    const first = await generateBrandAssets({ rootDir });
    assert.equal(first.skipped, false);

    const outputs = expectedBrandAssetOutputs(rootDir);
    for (const filePath of outputs) {
      assert.equal(existsSync(filePath), true, `missing output ${filePath}`);
      const content = await readFile(filePath);
      assert.ok(content.length > 0, `empty output ${filePath}`);
      if (filePath.endsWith(".png")) {
        assert.equal(content.subarray(0, 8).equals(PNG_MAGIC), true, `invalid PNG ${filePath}`);
      }
    }

    const second = await generateBrandAssets({ rootDir });
    assert.equal(second.skipped, true);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
