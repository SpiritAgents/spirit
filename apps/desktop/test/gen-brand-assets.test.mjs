import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import {
  createAppIconRenderer,
  expectedBrandAssetOutputs,
  generateBrandAssets,
} from "../scripts/gen-brand-assets.mjs";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test("createAppIconRenderer memoizes concurrent and repeated rasterizations per size", async () => {
  const render = createAppIconRenderer();
  const [first, second, third] = await Promise.all([render(32), render(32), render(64)]);
  assert.equal(first, second, "same size must share the exact Buffer instance");
  assert.notEqual(first, third);
  assert.equal(first.subarray(0, 8).equals(PNG_MAGIC), true);
  assert.equal(third.subarray(0, 8).equals(PNG_MAGIC), true);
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
