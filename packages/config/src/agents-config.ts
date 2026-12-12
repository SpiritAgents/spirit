import type { SpiritConfigFile } from "./schema.js";

export interface AgentsWebFetchExposure {
  webFetchEnabled: boolean;
}

export interface AgentsAttributionConfig {
  commit: { enabled: boolean };
  pr: { enabled: boolean };
}

/** Normalize the two independent attribution switches in the raw agents section. */
export function normalizeAgentsAttribution(
  agents: unknown,
  defaultEnabled: boolean,
): AgentsAttributionConfig {
  const attribution = asRecord(asRecord(agents)?.["attribution"]);
  return {
    commit: { enabled: readToggleEnabled(attribution?.["commit"], defaultEnabled) },
    pr: { enabled: readToggleEnabled(attribution?.["pr"], defaultEnabled) },
  };
}

/**
 * Reads `agents.webFetch.enabled` from config.json. Opt-out switch for the built-in web_fetch
 * tool: only an explicit `false` disables.
 */
export function resolveAgentsWebFetchExposure(
  config: SpiritConfigFile | Record<string, unknown> | undefined,
): AgentsWebFetchExposure {
  return { webFetchEnabled: readToggleEnabled(asRecord(config?.["agents"])?.["webFetch"], true) };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readToggleEnabled(section: unknown, defaultEnabled: boolean): boolean {
  const enabled = asRecord(section)?.["enabled"];
  return typeof enabled === "boolean" ? enabled : defaultEnabled;
}
