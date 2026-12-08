import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { readMarketplaceSourceRegistry } from "./index.js";

test("corrupt registry files fail loudly", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-marketplace-store-"));
  try {
    await writeFile(path.join(dir, "marketplaces.json"), "{ nope", "utf8");
    await assert.rejects(readMarketplaceSourceRegistry(dir), /not valid JSON/);

    await writeFile(
      path.join(dir, "marketplaces.json"),
      '{"schemaVersion":2,"sources":[]}',
      "utf8",
    );
    await assert.rejects(readMarketplaceSourceRegistry(dir), /schemaVersion must be 1/);

    await writeFile(
      path.join(dir, "marketplaces.json"),
      '{"schemaVersion":1,"sources":[{"id":"x"}]}',
      "utf8",
    );
    await assert.rejects(readMarketplaceSourceRegistry(dir), /sources\[0\]\.name/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
