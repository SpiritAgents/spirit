import assert from "node:assert/strict";
import { test } from "vitest";

import { SPIRIT_CONFIG_SCHEMA_VERSION, type SpiritConfigFile } from "../config.js";

import { normalizeAgentsAttribution, resolveAgentsWebFetchExposure } from "./agents-config.js";

function configWithAgents(agents: unknown): SpiritConfigFile {
  return {
    schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    providers: [],
    agents,
  };
}

test("resolveAgentsWebFetchExposure defaults to enabled", () => {
  assert.deepEqual(resolveAgentsWebFetchExposure(undefined), { webFetchEnabled: true });
  assert.deepEqual(resolveAgentsWebFetchExposure(configWithAgents(undefined)), {
    webFetchEnabled: true,
  });
  assert.deepEqual(resolveAgentsWebFetchExposure(configWithAgents({})), { webFetchEnabled: true });
  assert.deepEqual(resolveAgentsWebFetchExposure(configWithAgents({ webFetch: {} })), {
    webFetchEnabled: true,
  });
  assert.deepEqual(resolveAgentsWebFetchExposure(configWithAgents("broken")), {
    webFetchEnabled: true,
  });
});

test("normalizeAgentsAttribution uses the host default only for missing switches", () => {
  const agents = { attribution: { commit: { enabled: false } } };
  assert.deepEqual(normalizeAgentsAttribution(agents, true), {
    commit: { enabled: false },
    pr: { enabled: true },
  });
  assert.deepEqual(normalizeAgentsAttribution(undefined, false), {
    commit: { enabled: false },
    pr: { enabled: false },
  });
  assert.deepEqual(normalizeAgentsAttribution({ attribution: { pr: { enabled: true } } }, false), {
    commit: { enabled: false },
    pr: { enabled: true },
  });
});

test("resolveAgentsWebFetchExposure honors explicit false toggles", () => {
  assert.deepEqual(
    resolveAgentsWebFetchExposure(configWithAgents({ webFetch: { enabled: false } })),
    { webFetchEnabled: false },
  );
  assert.deepEqual(
    resolveAgentsWebFetchExposure(configWithAgents({ webFetch: { enabled: true } })),
    { webFetchEnabled: true },
  );
});
