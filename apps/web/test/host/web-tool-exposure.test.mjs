import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";

import {
  defaultAgentsConfig,
  loadConfig,
  normalizeAgentsConfig,
  setSpiritDataDirOverride,
} from "../../../../packages/sessions/dist/host/storage.js";

test("defaultAgentsConfig exposes provider tools by default", () => {
  const agents = defaultAgentsConfig();
  assert.equal(agents.providerTools.enabled, true);
  assert.equal(agents.webFetch.enabled, true);
});

test("normalizeAgentsConfig treats missing or dirty web tool fields as enabled", () => {
  for (const raw of [
    {},
    { providerTools: {} },
    { webFetch: { enabled: "no" } },
    { providerTools: null, webFetch: 42 },
  ]) {
    const agents = normalizeAgentsConfig(raw);
    assert.equal(agents.providerTools.enabled, true, JSON.stringify(raw));
    assert.equal(agents.webFetch.enabled, true, JSON.stringify(raw));
  }
});

test("normalizeAgentsConfig honors explicit provider tool opt-out", () => {
  const agents = normalizeAgentsConfig({
    providerTools: { enabled: false },
    webFetch: { enabled: false },
  });
  assert.equal(agents.providerTools.enabled, false);
  assert.equal(agents.webFetch.enabled, false);
});

test("loadConfig round-trips web tool toggles from config.json", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-web-tool-exposure-"));
  setSpiritDataDirOverride(dir);
  try {
    await writeFile(
      path.join(dir, "config.json"),
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [],
          activeModel: { providerId: "", name: "" },
          agents: { webFetch: { enabled: false } },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const config = await loadConfig();
    assert.equal(config.agents.providerTools.enabled, true);
    assert.equal(config.agents.webFetch.enabled, false);
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});
