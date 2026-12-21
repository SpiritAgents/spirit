import { existsSync, readFileSync, statSync, type BigIntStats } from "node:fs";
import path from "node:path";

import {
  DEFAULT_HOOK_TIMEOUT_SECONDS,
  emptyHooksConfigFile,
  HOOK_EVENT_NAMES,
  parseHooksConfigFile,
  resolveHookCommandPath,
  type HookDefinition,
  type HookEventName,
  type HookInput,
  type HooksConfigFile,
  type ResolvedHookDefinition,
  hookMatcherTarget,
} from "@spiritagent/agent-core";
import { hooksUserConfigPath, hooksWorkspaceConfigPath } from "@spiritagent/config/data-paths";

const CONFIG_CACHE_MAX_ENTRIES = 128;
const MATCHER_REGEX_CACHE_MAX_ENTRIES = 256;
// Guard against same-tick overwrites on coarse filesystem mtime clocks (e.g. ext4 ~4ms, Windows ~15.6ms).
const RACY_STAT_MARGIN_MS = 25;

interface CachedHooksConfigEntry {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  cachedAtMs: number;
  config: HooksConfigFile;
}

const hooksConfigFileCache = new Map<string, CachedHooksConfigEntry>();
const matcherRegexCache = new Map<string, RegExp | null>();
const deepFrozenHooksConfigs = new WeakSet<HooksConfigFile>();

function isStatCacheHit(cached: CachedHooksConfigEntry, st: BigIntStats): boolean {
  if (
    cached.dev !== st.dev ||
    cached.ino !== st.ino ||
    cached.size !== st.size ||
    cached.mtimeNs !== st.mtimeNs ||
    cached.ctimeNs !== st.ctimeNs
  ) {
    return false;
  }
  const mtimeMs = Number(st.mtimeNs / 1_000_000n);
  return cached.cachedAtMs - mtimeMs >= RACY_STAT_MARGIN_MS;
}

function deepFreezeHooksConfig(config: HooksConfigFile): HooksConfigFile {
  for (const entries of Object.values(config.hooks)) {
    if (!entries) continue;
    for (const entry of entries) {
      Object.freeze(entry);
    }
    Object.freeze(entries);
  }
  Object.freeze(config.hooks);
  const frozen = Object.freeze(config);
  deepFrozenHooksConfigs.add(frozen);
  return frozen;
}

/** Return true only for configs deep-frozen by loadHooksConfigFileAt. */
export function isDeepFrozenHooksConfig(config: HooksConfigFile): boolean {
  return deepFrozenHooksConfigs.has(config);
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
  map.set(key, value);
}

/** Return a cached compiled RegExp for a hook matcher pattern, or null if invalid. */
export function getCompiledHookMatcherRegex(pattern: string): RegExp | null {
  const cached = matcherRegexCache.get(pattern);
  if (cached !== undefined) {
    return cached;
  }
  let compiled: RegExp | null;
  try {
    compiled = new RegExp(pattern);
  } catch {
    compiled = null;
  }
  setBoundedMap(matcherRegexCache, pattern, compiled, MATCHER_REGEX_CACHE_MAX_ENTRIES);
  return compiled;
}

export interface LoadHooksConfigOptions {
  spiritDataDir: string;
  workspaceRoot: string | undefined;
}

export interface LoadedHooksConfig {
  user: HooksConfigFile;
  workspace: HooksConfigFile;
  userConfigDir: string;
  workspaceConfigDir: string | undefined;
}

export function loadHooksConfigFileAt(configPath: string): HooksConfigFile {
  const resolvedPath = path.resolve(configPath);
  const readStartedAtMs = Date.now();
  let st: BigIntStats | undefined;
  try {
    st = statSync(resolvedPath, { bigint: true, throwIfNoEntry: false });
  } catch {
    hooksConfigFileCache.delete(resolvedPath);
    return emptyHooksConfigFile();
  }
  if (!st) {
    hooksConfigFileCache.delete(resolvedPath);
    return emptyHooksConfigFile();
  }

  const cached = hooksConfigFileCache.get(resolvedPath);
  if (cached && isStatCacheHit(cached, st)) {
    return cached.config;
  }

  try {
    const content = readFileSync(resolvedPath, "utf8");
    const parsed = deepFreezeHooksConfig(parseHooksConfigFile(JSON.parse(content) as unknown));
    setBoundedMap(
      hooksConfigFileCache,
      resolvedPath,
      {
        dev: st.dev,
        ino: st.ino,
        size: st.size,
        mtimeNs: st.mtimeNs,
        ctimeNs: st.ctimeNs,
        cachedAtMs: readStartedAtMs,
        config: parsed,
      },
      CONFIG_CACHE_MAX_ENTRIES,
    );
    return parsed;
  } catch (error) {
    hooksConfigFileCache.delete(resolvedPath);
    const detail = error instanceof Error ? error.message : String(error);
    console.warn(`Ignoring invalid hooks config at ${configPath}: ${detail}`);
    return emptyHooksConfigFile();
  }
}

export function loadHooksConfigFileForMutation(configPath: string): HooksConfigFile {
  if (!existsSync(configPath)) {
    return emptyHooksConfigFile();
  }
  try {
    const content = readFileSync(configPath, "utf8");
    return parseHooksConfigFile(JSON.parse(content) as unknown);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot modify hooks config at ${configPath}: ${detail}`, { cause: error });
  }
}

export function loadHooksConfig(options: LoadHooksConfigOptions): LoadedHooksConfig {
  const userConfigPath = hooksUserConfigPath(options.spiritDataDir);
  const user = loadHooksConfigFileAt(userConfigPath);
  const userConfigDir = path.dirname(userConfigPath);

  let workspace = emptyHooksConfigFile();
  let workspaceConfigDir: string | undefined;
  if (options.workspaceRoot?.trim()) {
    const workspaceConfigPath = hooksWorkspaceConfigPath(options.workspaceRoot.trim());
    workspace = loadHooksConfigFileAt(workspaceConfigPath);
    workspaceConfigDir = path.dirname(workspaceConfigPath);
  }

  return {
    user,
    workspace,
    userConfigDir,
    workspaceConfigDir,
  };
}

export function listHookDefinitionsForInput(
  loaded: LoadedHooksConfig,
  input: HookInput,
): ResolvedHookDefinition[] {
  const event = input.hookEventName;
  const userEntries = loaded.user.hooks[event];
  const workspaceEntries = loaded.workspaceConfigDir ? loaded.workspace.hooks[event] : undefined;
  if (
    (!userEntries || userEntries.length === 0) &&
    (!workspaceEntries || workspaceEntries.length === 0)
  ) {
    return [];
  }

  const matcherTarget = hookMatcherTarget(input);
  const resolved: ResolvedHookDefinition[] = [];
  const append = (
    entries: readonly HookDefinition[] | undefined,
    scope: "user" | "workspace",
    configDir: string,
  ) => {
    if (!entries || entries.length === 0) return;
    for (const entry of entries) {
      if (entry.matcher && matcherTarget !== undefined) {
        const regex = getCompiledHookMatcherRegex(entry.matcher);
        if (!regex) {
          console.warn(
            `Ignoring invalid hook matcher for ${event} in ${scope} config: ${entry.matcher}`,
          );
          continue;
        }
        if (!regex.test(matcherTarget)) {
          continue;
        }
      }
      resolved.push({
        ...entry,
        scope,
        configDir,
        timeout:
          entry.timeout !== undefined && entry.timeout > 0
            ? entry.timeout
            : DEFAULT_HOOK_TIMEOUT_SECONDS,
      });
    }
  };

  append(userEntries, "user", loaded.userConfigDir);
  if (loaded.workspaceConfigDir) {
    append(workspaceEntries, "workspace", loaded.workspaceConfigDir);
  }
  return resolved;
}

export function summarizeHooksConfig(loaded: LoadedHooksConfig): Record<HookEventName, number> {
  const summary = {} as Record<HookEventName, number>;
  const events = [
    "sessionStart",
    "sessionEnd",
    "submitPrompt",
    "preToolUse",
    "postToolUse",
    "subagentStart",
    "subagentEnd",
  ] as const;
  for (const event of events) {
    const userCount = loaded.user.hooks[event]?.length ?? 0;
    const workspaceCount = loaded.workspace.hooks[event]?.length ?? 0;
    summary[event] = userCount + workspaceCount;
  }
  return summary;
}

export interface HookValidationEntry {
  scope: "user" | "workspace";
  event: HookEventName;
  index: number;
  command: string;
  resolvedPath: string;
  exists: boolean;
}

export function validateHooksConfig(options: LoadHooksConfigOptions): {
  userConfigPath: string;
  workspaceConfigPath: string | undefined;
  summary: Record<HookEventName, number>;
  entries: HookValidationEntry[];
} {
  const loaded = loadHooksConfig(options);
  const userConfigPath = hooksUserConfigPath(options.spiritDataDir);
  const workspaceConfigPath = options.workspaceRoot?.trim()
    ? hooksWorkspaceConfigPath(options.workspaceRoot.trim())
    : undefined;
  const entries: HookValidationEntry[] = [];

  for (const event of HOOK_EVENT_NAMES) {
    const appendScopeEntries = (
      scope: "user" | "workspace",
      hookEntries: HooksConfigFile["hooks"][typeof event] | undefined,
      configDir: string,
    ) => {
      for (const [index, entry] of (hookEntries ?? []).entries()) {
        let resolvedPath: string;
        try {
          resolvedPath = resolveHookCommandPath({
            ...entry,
            scope,
            configDir,
            ...(entry.timeout !== undefined ? { timeout: entry.timeout } : {}),
          });
        } catch {
          resolvedPath = entry.command;
        }
        entries.push({
          scope,
          event,
          index,
          command: entry.command,
          resolvedPath,
          exists: existsSync(resolvedPath),
        });
      }
    };

    appendScopeEntries("user", loaded.user.hooks[event], loaded.userConfigDir);
    if (loaded.workspaceConfigDir) {
      appendScopeEntries("workspace", loaded.workspace.hooks[event], loaded.workspaceConfigDir);
    }
  }

  return {
    userConfigPath,
    workspaceConfigPath,
    summary: summarizeHooksConfig(loaded),
    entries,
  };
}
