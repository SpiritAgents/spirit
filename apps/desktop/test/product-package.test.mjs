import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import { PRODUCT_BUILD_ID } from "@spiritagent/product";
import { verifyRendererProduct } from "../scripts/electron-builder-before-build.mjs";

test("packaging refuses missing or mixed renderer product identities", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "renderer-product-"));
  try {
    await mkdir(path.join(root, "dist"));
    const file = path.join(root, "dist/index.html");
    await writeFile(file, `<meta name="spirit-product-build" content="${PRODUCT_BUILD_ID}">`);
    await verifyRendererProduct(root);
    for (const html of [
      "<html></html>",
      '<meta name="spirit-product-build" content="different">',
    ]) {
      await writeFile(file, html);
      await assert.rejects(verifyRendererProduct(root), /product build is missing or different/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
