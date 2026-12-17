import assert from "node:assert/strict";
import { test } from "vitest";

import { assertMarketplaceIconPath } from "./icon.js";
import { assertRegistryRelativePath } from "./paths.js";

test("registry paths normalize leading ./ and reject paths outside the registry", () => {
  assert.equal(assertRegistryRelativePath("./extensions/a", "source"), "extensions/a");
  assert.equal(
    assertMarketplaceIconPath("./extensions/a/icon.SVG", "icon"),
    "extensions/a/icon.SVG",
  );
  assert.throws(() => assertMarketplaceIconPath("extensions/a/icon.png", "icon"), /SVG/);
  assert.throws(() => assertMarketplaceIconPath("../icon.svg", "icon"), /\.\./);
  for (const invalid of [
    "a/../../escape",
    "./..",
    "/abs/path",
    "//unc/share",
    "C:\\abs",
    "C:/abs",
    "a\\b",
    "",
    "a//b",
    "a/./b",
    ".",
    42,
  ]) {
    assert.throws(() => assertRegistryRelativePath(invalid, "source"), String(invalid));
  }
});
