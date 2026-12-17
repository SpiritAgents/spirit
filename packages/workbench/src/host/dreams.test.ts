import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { createHostDreamStore } from "@spiritagent/automations";
import { runWithSpiritDataDir } from "@spiritagent/sessions/host/storage";

import { buildDreamContextText } from "./dreams.js";

test("dream context contains branch summaries without their full details", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-dreams-"));
  try {
    const scope = { workspaceRoot: dir, gitBranch: "main" };
    const store = createHostDreamStore({ spiritDataDir: dir, scope });
    const dream = {
      title: "Route selection",
      summary: "Use the shared router.",
      details: "The entry point calls the router after startup.",
    };
    await store.record(dream);
    await runWithSpiritDataDir(dir, async () => {
      const context = await buildDreamContextText(scope);
      assert.ok(context.includes(dream.title));
      assert.ok(context.includes(dream.summary));
      assert.ok(!context.includes(dream.details));
      assert.equal(await buildDreamContextText({ ...scope, gitBranch: "other" }), "");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
