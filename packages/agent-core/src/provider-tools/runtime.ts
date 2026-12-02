import type { JsonObject } from "../ports.js";
import { openAiFunctionToolName, resolveProviderToolNamesAgainstLocal } from "./resolve.js";
import {
  isOpenAiFunctionToolEntry,
  isPlainJsonObject,
  type OpenAiFunctionToolEntry,
  type ProviderToolEntry,
  type ProviderToolExecuteDeclaration,
} from "./types.js";

/**
 * Minimal structural read of a transport config for providerTools resolution; every transport
 * config carrying `providerTools` satisfies it. `providerToolsEnabled === false` is the global
 * opt-out gate (`agents.providerTools.enabled: false`): nothing is injected, recognized, or merged.
 */
export interface DeclaredProviderToolsConfig {
  providerTools?: ProviderToolEntry[];
  providerToolsEnabled?: boolean;
}

export interface ResolvedProviderToolExecution {
  entry: ProviderToolEntry;
  execute: ProviderToolExecuteDeclaration;
  /** Declared JSON schema for fail-fast argument validation; absent = permissive. */
  parameters?: JsonObject;
}

export interface ResolvedProviderToolDisplay {
  label?: string;
  /** Entry `ui.expand === false`: the UI must not expand the call's details (e.g. ciphertext output). */
  suppressExpand: boolean;
}

export interface ResolvedProviderTools {
  /**
   * OpenAI-function-shaped literal `tools`, after the per-name collision filter (local
   * host/MCP/extension tools win). Merged into the request `tools[]`.
   */
  functionTools: OpenAiFunctionToolEntry[];
  /**
   * Literal entries not in OpenAI function shape (transport-native passthrough such as server
   * tools), after the collision filter. Merged verbatim into the request `tools[]`.
   */
  literalEntries: JsonObject[];
  /** Entry-level `body` patches in declaration order (merged only while provider tools are enabled). */
  bodyPatches: JsonObject[];
  /** Host-executed calls by tool name (entries carrying `execute`). */
  executions: Map<string, ResolvedProviderToolExecution>;
  /** Every recognized provider tool name (host-executed and in-band/upstream-executed). */
  recognizedNames: Set<string>;
  /** Display bridge per recognized name (entry `label` + `ui.expand`). */
  display: Map<string, ResolvedProviderToolDisplay>;
}

export const EMPTY_RESOLVED_PROVIDER_TOOLS: ResolvedProviderTools = {
  functionTools: [],
  literalEntries: [],
  bodyPatches: [],
  executions: new Map(),
  recognizedNames: new Set(),
  display: new Map(),
};

/**
 * The model-facing name of a literal (non-function-shaped) tool entry. Entries without a name are
 * passthrough-only and contribute nothing to recognition or collision filtering.
 */
export function literalProviderToolEntryName(tool: unknown): string | undefined {
  if (!isPlainJsonObject(tool)) {
    return undefined;
  }
  const name = tool.name;
  return typeof name === "string" && name.trim().length > 0 ? name : undefined;
}

function collectEntryNames(entry: ProviderToolEntry): string[] {
  const names: string[] = [];
  for (const tool of entry.tools ?? []) {
    const name = openAiFunctionToolName(tool) ?? literalProviderToolEntryName(tool);
    if (name !== undefined) {
      names.push(name);
    }
  }
  return names;
}

function resolveToolsAgainstLocal(
  config: DeclaredProviderToolsConfig,
  localToolNames: ReadonlySet<string>,
): ResolvedProviderTools {
  const entries = config.providerTools ?? [];

  const declaredNames: string[] = [];
  const nameSource = new Map<string, { entry: ProviderToolEntry; tool: unknown }>();
  for (const entry of entries) {
    for (const tool of entry.tools ?? []) {
      const name = openAiFunctionToolName(tool) ?? literalProviderToolEntryName(tool);
      if (name === undefined || nameSource.has(name)) {
        continue;
      }
      nameSource.set(name, { entry, tool });
      declaredNames.push(name);
    }
  }

  const { names } = resolveProviderToolNamesAgainstLocal(declaredNames, localToolNames);

  const resolved: ResolvedProviderTools = {
    functionTools: [],
    literalEntries: [],
    bodyPatches: [],
    executions: new Map(),
    recognizedNames: names,
    display: new Map(),
  };

  for (const entry of entries) {
    const entryNames = new Set(collectEntryNames(entry));
    const survivingNames = new Set([...entryNames].filter((name) => names.has(name)));

    for (const tool of entry.tools ?? []) {
      const name = openAiFunctionToolName(tool) ?? literalProviderToolEntryName(tool);
      if (name !== undefined && !survivingNames.has(name)) {
        continue;
      }
      if (isOpenAiFunctionToolEntry(tool)) {
        resolved.functionTools.push(tool);
      } else {
        resolved.literalEntries.push(tool);
      }
    }

    // An entry whose tools all lost collisions still merges its `body` when it is a pure
    // body-switch entry (no tools declared); entries with tools merge their body only while at
    // least one of their tools survives.
    if (entry.body !== undefined && (entry.tools === undefined || survivingNames.size > 0)) {
      resolved.bodyPatches.push(entry.body);
    }

    for (const name of survivingNames) {
      if (!resolved.display.has(name)) {
        resolved.display.set(name, {
          ...(entry.label !== undefined ? { label: entry.label } : {}),
          suppressExpand: entry.ui?.expand === false,
        });
      }
    }

    if (entry.execute !== undefined) {
      const parametersByName = new Map<string, JsonObject>();
      for (const tool of entry.tools ?? []) {
        if (isOpenAiFunctionToolEntry(tool) && tool.function.parameters !== undefined) {
          if (!parametersByName.has(tool.function.name)) {
            parametersByName.set(tool.function.name, tool.function.parameters);
          }
        }
      }
      for (const name of survivingNames) {
        if (!resolved.executions.has(name)) {
          const parameters = parametersByName.get(name);
          resolved.executions.set(name, {
            entry,
            execute: entry.execute,
            ...(parameters !== undefined ? { parameters } : {}),
          });
        }
      }
    }
  }

  return resolved;
}

/**
 * Resolution cache: one resolved value per (config object, local-tool-name set), pinning the
 * resolved view across calls on the same transport config.
 */
const resolvedValueCache = new WeakMap<object, Map<string, ResolvedProviderTools>>();

function localToolNamesKey(localToolNames: ReadonlySet<string>): string {
  return [...localToolNames].sort().join("\0");
}

/**
 * Synchronously resolves the config's literal `providerTools` declarations against local tool
 * names (local wins, one console warning per skipped name). `providerToolsEnabled === false`
 * yields the empty resolution without touching the cache, so live exposure toggles never go stale.
 */
export function resolveDeclaredProviderToolsSync(
  config: DeclaredProviderToolsConfig | undefined,
  localToolNames: ReadonlySet<string>,
): ResolvedProviderTools {
  if (!config || config.providerToolsEnabled === false || !config.providerTools?.length) {
    return EMPTY_RESOLVED_PROVIDER_TOOLS;
  }

  const cacheKey = localToolNamesKey(localToolNames);
  let values = resolvedValueCache.get(config as object);
  const cached = values?.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  if (values === undefined) {
    values = new Map();
    resolvedValueCache.set(config as object, values);
  }

  const resolved = resolveToolsAgainstLocal(config, localToolNames);
  values.set(cacheKey, resolved);
  return resolved;
}

/**
 * Async wrapper around {@link resolveDeclaredProviderToolsSync} for transport call sites.
 */
export function resolveDeclaredProviderTools(
  config: DeclaredProviderToolsConfig | undefined,
  localToolNames: ReadonlySet<string>,
): Promise<ResolvedProviderTools> {
  return Promise.resolve(resolveDeclaredProviderToolsSync(config, localToolNames));
}
